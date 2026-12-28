use crate::error::{AppError, AppResult};
use crate::fs::tree::scan_modules;
use crate::fs::watch::start_watcher;
use crate::git::status::refresh_status_and_emit;
use crate::project::context::{ProjectContext, ProjectInfo};
use crate::project::kind::detect_project_kind;
use crate::state::AppState;
use crate::workspace::registry::EntryRef;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectKindChangedEvent {
    pub project_id: String,
    pub kind: String,
    pub info: ProjectInfo,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUnloadedEvent {
    pub project_id: String,
}

/// Ensures a sidebar project is loaded in `AppState.projects`, starting its watcher and initial
/// status refresh, and evicting old clean projects according to LRU (`max_loaded_projects`).
pub async fn ensure_project_loaded(
    app: Option<&AppHandle>,
    state: &AppState,
    project_id: &str,
) -> AppResult<Arc<ProjectContext>> {
    if let Some(existing) = state.projects.get(project_id) {
        let ctx = Arc::clone(existing.value());
        state.touch_lru(project_id);
        return Ok(ctx);
    }

    let entry = state
        .workspace
        .get_project(project_id)
        .ok_or_else(|| AppError::not_found(format!("项目不存在: {project_id}")))?;

    let raw_root = PathBuf::from(&entry.path);
    if !raw_root.is_dir() {
        state.workspace.mark_project_missing(project_id, true);
        if let Some(app_handle) = app {
            state.emit_workspace_changed(app_handle);
        }
        return Err(AppError::not_found(format!(
            "项目路径不存在: {}",
            entry.path
        )));
    }
    state.workspace.mark_project_missing(project_id, false);

    let root = dunce::canonicalize(&raw_root).unwrap_or(raw_root);
    let git_env = state.git_env.read().clone();
    let detected = detect_project_kind(&root, &git_env);
    let git_lock = state.git_lock_for(detected.git_dir.as_deref());

    let ctx = Arc::new(ProjectContext::new(
        project_id.to_string(),
        root,
        detected.clone(),
        git_lock,
    ));

    state
        .workspace
        .update_project_kind(project_id, detected.kind.as_str());

    // Scan modules in background relative to `access_root`
    let scan_root = ctx.access_root();
    let ctx_for_mods = Arc::clone(&ctx);
    tokio::task::spawn_blocking(move || {
        let mods = scan_modules(&scan_root);
        *ctx_for_mods.modules.write() = mods;
    });

    // Start filesystem watcher and grant scoped asset access when running inside Tauri app
    if let Some(app_handle) = app {
        let _ = app_handle
            .asset_protocol_scope()
            .allow_directory(ctx.access_root(), true);
        let stop_tx = start_watcher(app_handle.clone(), Arc::clone(&ctx));
        *ctx.watcher_stop.lock() = Some(stop_tx);
    }

    state
        .projects
        .insert(project_id.to_string(), Arc::clone(&ctx));
    state.touch_lru(project_id);

    // Kick off async initial Git status refresh if Git project
    if let Some(app_handle) = app {
        if ctx.is_git_repo() {
            let app_clone = app_handle.clone();
            let ctx_clone = Arc::clone(&ctx);
            tauri::async_runtime::spawn(async move {
                let _ = refresh_status_and_emit(&app_clone, &ctx_clone).await;
            });
        }
        state.emit_workspace_changed(app_handle);
    }

    evict_lru_if_needed(app, state);
    Ok(ctx)
}

/// Evicts least-recently-used loaded projects when count exceeds `max_loaded_projects`.
/// Never evicts the active project, dirty projects (unsaved files), or projects with active git tasks (Spec 6.4).
pub fn evict_lru_if_needed(app: Option<&AppHandle>, state: &AppState) -> Vec<String> {
    let max_loaded = state.settings.read().max_loaded_projects.clamp(1, 20);
    let active_pid = match state.workspace.active() {
        Some(EntryRef::Project(id)) => Some(id),
        _ => None,
    };

    let mut evicted = Vec::new();
    loop {
        if state.projects.len() <= max_loaded {
            break;
        }
        let candidate = {
            let lru = state.lru_order.lock();
            lru.iter()
                .find(|pid| {
                    if active_pid.as_deref() == Some(pid.as_str()) {
                        return false;
                    }
                    if let Some(entry) = state.projects.get(pid.as_str()) {
                        let ctx = entry.value();
                        !ctx.is_dirty() && !ctx.has_active_tasks()
                    } else {
                        true
                    }
                })
                .cloned()
        };

        let Some(evict_id) = candidate else {
            break;
        };
        unload_project(app, state, &evict_id);
        evicted.push(evict_id);
    }
    evicted
}

pub fn unload_project(app: Option<&AppHandle>, state: &AppState, project_id: &str) {
    if let Some((_, ctx)) = state.projects.remove(project_id) {
        ctx.stop_background_work();
        state.remove_from_lru(project_id);
        if let Some(app_handle) = app {
            let _ = app_handle.emit_to(
                "main",
                "project://unloaded",
                ProjectUnloadedEvent {
                    project_id: project_id.to_string(),
                },
            );
            state.emit_workspace_changed(app_handle);
        }
    }
}

/// Re-evaluates project kind for a single loaded project (e.g., after `git init`, external `.git`
/// creation/deletion, or Git environment change) and restarts its watcher if kind/git_dir changed.
pub async fn recheck_project_kind(
    app: &AppHandle,
    state: &AppState,
    ctx: &Arc<ProjectContext>,
) -> bool {
    let git_env = state.git_env.read().clone();
    let new_detected = detect_project_kind(&ctx.root, &git_env);
    let prev = ctx.kind_state.read().clone();

    if prev == new_detected {
        return false;
    }

    let git_lock = state.git_lock_for(new_detected.git_dir.as_deref());
    ctx.set_kind_state(new_detected.clone(), git_lock);
    if !ctx.is_git_repo() {
        *ctx.status_cache.write() = None;
    }

    // Restart watcher and refresh scoped asset access so git_dir / access_root match new state
    let _ = app
        .asset_protocol_scope()
        .allow_directory(ctx.access_root(), true);
    if let Some(tx) = ctx.watcher_stop.lock().take() {
        let _ = tx.send(());
    }
    let stop_tx = start_watcher(app.clone(), Arc::clone(ctx));
    *ctx.watcher_stop.lock() = Some(stop_tx);

    // Rescan modules relative to new access_root
    let scan_root = ctx.access_root();
    let ctx_for_mods = Arc::clone(ctx);
    tokio::task::spawn_blocking(move || {
        let mods = scan_modules(&scan_root);
        *ctx_for_mods.modules.write() = mods;
    });

    state
        .workspace
        .update_project_kind(&ctx.id, new_detected.kind.as_str());

    let info = ctx.info();
    let _ = app.emit_to(
        "main",
        "project://kind-changed",
        ProjectKindChangedEvent {
            project_id: ctx.id.clone(),
            kind: info.kind.clone(),
            info,
        },
    );
    state.emit_workspace_changed(app);

    if ctx.is_git_repo() {
        let _ = refresh_status_and_emit(app, ctx).await;
    }
    true
}

/// Re-evaluates all loaded (and unloaded sidebar) projects after `GitEnv` changes (Spec 7.8 #4).
pub async fn recheck_all_projects_for_git_env(app: &AppHandle, state: &AppState) {
    let loaded: Vec<Arc<ProjectContext>> = state
        .projects
        .iter()
        .map(|entry| Arc::clone(entry.value()))
        .collect();
    for ctx in loaded {
        let _ = recheck_project_kind(app, state, &ctx).await;
    }

    // Also update unloaded sidebar project kinds so icons accurately reflect Git availability
    let git_env = state.git_env.read().clone();
    let mut ws_changed = false;
    for proj in state.workspace.list_projects() {
        if state.projects.contains_key(&proj.id) || proj.missing {
            continue;
        }
        let det = detect_project_kind(&PathBuf::from(&proj.path), &git_env);
        if state
            .workspace
            .update_project_kind(&proj.id, det.kind.as_str())
        {
            ws_changed = true;
        }
    }
    if ws_changed {
        state.emit_workspace_changed(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::GitEnv;
    use tempfile::TempDir;

    #[tokio::test]
    async fn lru_eviction_skips_active_and_dirty_projects() {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        let root = dunce::canonicalize(work.path()).unwrap();

        let state = AppState::new(data.path().to_path_buf());
        *state.git_env.write() = GitEnv::unavailable();
        state.settings.write().max_loaded_projects = 2;

        let mut ids = Vec::new();
        for name in ["p1", "p2", "p3"] {
            let d = root.join(name);
            std::fs::create_dir_all(&d).unwrap();
            let (entry, _) = state.workspace.add_or_find_project(&d, "folder").unwrap();
            ids.push(entry.id);
        }

        // Load p1 (mark dirty!), load p2 (clean), then activate & load p3
        let c1 = ensure_project_loaded(None, &state, &ids[0]).await.unwrap();
        c1.set_dirty(true);
        let _c2 = ensure_project_loaded(None, &state, &ids[1]).await.unwrap();
        state
            .workspace
            .set_active(Some(EntryRef::Project(ids[2].clone())))
            .unwrap();
        let _c3 = ensure_project_loaded(None, &state, &ids[2]).await.unwrap();

        // p1 must stay because it's dirty; p3 stays because it's active; p2 must be evicted!
        assert!(state.projects.contains_key(&ids[0]));
        assert!(!state.projects.contains_key(&ids[1]));
        assert!(state.projects.contains_key(&ids[2]));
    }
}
