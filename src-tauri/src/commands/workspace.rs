use crate::error::{AppError, AppResult};
use crate::fs::drafts::{delete_draft, delete_project_drafts};
use crate::fs::io::{write_file_abs, WriteResult};
use crate::gitenv::{detect_git_env, GitEnv};
use crate::project::kind::detect_project_kind;
use crate::project::ui_state::{delete_loose_ui, delete_project_ui, load_loose_ui, save_loose_ui};
use crate::settings::save_settings;
use crate::state::AppState;
use crate::workspace::loader::{
    ensure_project_loaded, recheck_all_projects_for_git_env, unload_project,
};
use crate::workspace::registry::{EntryRef, LooseFileEntry, Scope, WorkspaceState};
use crate::workspace::route::{open_external_path, open_paths, OpenResult};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTempFileResult {
    pub entry: LooseFileEntry,
    pub write_result: WriteResult,
}

pub async fn run_git_env_detection(app: &AppHandle, state: &AppState) -> GitEnv {
    let configured = state.settings.read().git_path.clone();
    let next_env = detect_git_env(configured.as_deref()).await;
    let prev_env = state.git_env.read().clone();
    *state.git_env.write() = next_env.clone();

    if prev_env != next_env {
        let _ = app.emit_to("main", "gitenv://changed", &next_env);
        recheck_all_projects_for_git_env(app, state).await;
    }
    next_env
}

#[tauri::command]
pub fn workspace_get(state: State<'_, AppState>) -> WorkspaceState {
    state.workspace_snapshot()
}

#[tauri::command]
pub fn workspace_take_pending_results(state: State<'_, AppState>) -> Vec<OpenResult> {
    std::mem::take(&mut *state.pending_open_results.lock())
}

#[tauri::command]
pub async fn workspace_open_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> AppResult<Vec<OpenResult>> {
    open_paths(Some(&app), &state, paths).await
}

#[tauri::command]
pub fn workspace_open_external(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> AppResult<()> {
    open_external_path(&app, &state, &path)
}

#[tauri::command]
pub async fn workspace_pick_dir_path(app: AppHandle) -> Option<String> {
    let picked = tokio::task::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
        .await
        .ok()
        .flatten();
    picked
        .and_then(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn window_open_diff(
    app: AppHandle,
    project_id: String,
    rel_path: String,
    orig_path: Option<String>,
    left_rev: String,
    right_rev: Option<String>,
    title: String,
) -> AppResult<()> {
    let label = format!("diff-{}", uuid::Uuid::new_v4().simple());
    let mut query = vec![
        ("view", "diff".to_string()),
        ("projectId", project_id),
        ("relPath", rel_path),
        ("leftRev", left_rev),
        ("title", title.clone()),
    ];
    if let Some(op) = orig_path {
        query.push(("origPath", op));
    }
    if let Some(rr) = right_rev {
        query.push(("rightRev", rr));
    }
    let qs: String = query
        .into_iter()
        .map(|(k, v)| format!("{k}={}", encode_query_component(&v)))
        .collect::<Vec<_>>()
        .join("&");
    let url = format!("index.html?{qs}");

    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(&title)
        .inner_size(1120.0, 740.0)
        .min_inner_size(760.0, 480.0)
        .center()
        .build()
        .map_err(|e| AppError::new("WINDOW_OPEN_FAILED", format!("打开独立差异窗口失败: {e}")))?;
    Ok(())
}

fn encode_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[tauri::command]
pub async fn workspace_pick_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Vec<OpenResult>> {
    let picked = tokio::task::spawn_blocking({
        let app_clone = app.clone();
        move || app_clone.dialog().file().blocking_pick_folder()
    })
    .await
    .ok()
    .flatten();

    if let Some(folder) = picked {
        if let Ok(path) = folder.into_path() {
            return open_paths(Some(&app), &state, vec![path.to_string_lossy().to_string()]).await;
        }
    }
    Ok(Vec::new())
}

#[tauri::command]
pub async fn workspace_pick_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Vec<OpenResult>> {
    let picked = tokio::task::spawn_blocking({
        let app_clone = app.clone();
        move || app_clone.dialog().file().blocking_pick_files()
    })
    .await
    .ok()
    .flatten();

    if let Some(files) = picked {
        let paths: Vec<String> = files
            .into_iter()
            .filter_map(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        if !paths.is_empty() {
            return open_paths(Some(&app), &state, paths).await;
        }
    }
    Ok(Vec::new())
}

#[tauri::command]
pub fn workspace_create_temp_file(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<LooseFileEntry> {
    let entry = state.workspace.create_temp_file()?;
    state.emit_workspace_changed(&app);
    Ok(entry)
}

#[tauri::command]
pub fn workspace_rename_temp_file(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: String,
    new_name: String,
) -> AppResult<LooseFileEntry> {
    let entry = state.workspace.rename_temp_file(&file_id, &new_name)?;
    state.emit_workspace_changed(&app);
    Ok(entry)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn workspace_save_temp_file_as(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: String,
    text: String,
    encoding: String,
    has_bom: bool,
    eol: String,
    suggested_name: Option<String>,
) -> AppResult<Option<SaveTempFileResult>> {
    let Some(existing) = state.workspace.get_file(&file_id) else {
        return Err(AppError::not_found("临时文件不存在"));
    };
    let default_name = suggested_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if existing.name.contains('.') {
                existing.name.clone()
            } else {
                format!("{}.txt", existing.name)
            }
        });

    let picked = tokio::task::spawn_blocking({
        let app_clone = app.clone();
        move || {
            app_clone
                .dialog()
                .file()
                .set_file_name(&default_name)
                .blocking_save_file()
        }
    })
    .await
    .ok()
    .flatten();

    let Some(fp) = picked else {
        return Ok(None);
    };
    let target_path = fp
        .into_path()
        .map_err(|_| AppError::invalid_path("无法解析保存路径"))?;

    let write_result = write_file_abs(&target_path, &text, &encoding, has_bom, &eol, None)?;
    let canonical = dunce::canonicalize(&target_path).unwrap_or(target_path);

    let _ = delete_draft(&state.data_dir, &Scope::File(file_id.clone()), "");
    let entry = state.workspace.promote_temp_file(&file_id, &canonical)?;
    state.loose_watcher.sync_from_registry(&state.workspace);
    state.emit_workspace_changed(&app);

    Ok(Some(SaveTempFileResult {
        entry,
        write_result,
    }))
}

#[tauri::command]
pub async fn workspace_set_active(
    app: AppHandle,
    state: State<'_, AppState>,
    entry: Option<EntryRef>,
) -> AppResult<()> {
    state.set_active_ref(entry.clone())?;
    if let Some(EntryRef::Project(ref pid)) = entry {
        let _ = ensure_project_loaded(Some(&app), &state, pid).await?;
    }
    state.emit_workspace_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn workspace_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    entry: EntryRef,
) -> AppResult<()> {
    if let EntryRef::Project(ref pid) = entry {
        unload_project(Some(&app), &state, pid);
        delete_project_drafts(&state.data_dir, pid);
        delete_project_ui(&state.data_dir, pid);
    }
    if let EntryRef::File(ref fid) = entry {
        let _ = delete_draft(&state.data_dir, &Scope::File(fid.clone()), "");
        delete_loose_ui(&state.data_dir, fid);
    }
    state.workspace.remove(&entry)?;
    if matches!(entry, EntryRef::File(_)) {
        state.loose_watcher.sync_from_registry(&state.workspace);
    }
    if let Some(EntryRef::Project(ref next_pid)) = state.workspace.active() {
        let _ = ensure_project_loaded(Some(&app), &state, next_pid).await;
    }
    state.emit_workspace_changed(&app);
    Ok(())
}

#[tauri::command]
pub fn workspace_reorder(
    app: AppHandle,
    state: State<'_, AppState>,
    group: String,
    ids: Vec<String>,
) -> AppResult<()> {
    state.workspace.reorder(&group, &ids)?;
    state.emit_workspace_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn workspace_relocate(
    app: AppHandle,
    state: State<'_, AppState>,
    entry: EntryRef,
    new_path: Option<String>,
) -> AppResult<WorkspaceState> {
    let target_path = if let Some(p) = new_path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(p)
    } else {
        let is_project = matches!(entry, EntryRef::Project(_));
        let picked = tokio::task::spawn_blocking({
            let app_clone = app.clone();
            move || {
                if is_project {
                    app_clone.dialog().file().blocking_pick_folder()
                } else {
                    app_clone.dialog().file().blocking_pick_file()
                }
            }
        })
        .await
        .ok()
        .flatten();
        let Some(fp) = picked else {
            return Ok(state.workspace_snapshot());
        };
        fp.into_path()
            .map_err(|_| AppError::invalid_path("无法解析所选路径"))?
    };

    match &entry {
        EntryRef::Project(pid) => {
            if !target_path.is_dir() {
                return Err(AppError::invalid_path("请选择有效的文件夹"));
            }
            let canon = dunce::canonicalize(&target_path).unwrap_or(target_path);
            let git_env = state.git_env.read().clone();
            let det = detect_project_kind(&canon, &git_env);
            unload_project(Some(&app), &state, pid);
            state
                .workspace
                .relocate(&entry, &canon, Some(det.kind.as_str()))?;
            if state.workspace.active().as_ref() == Some(&entry) {
                let _ = ensure_project_loaded(Some(&app), &state, pid).await;
            }
        }
        EntryRef::File(_) => {
            if !target_path.is_file() {
                return Err(AppError::invalid_path("请选择有效的文件"));
            }
            let canon = dunce::canonicalize(&target_path).unwrap_or(target_path);
            state.workspace.relocate(&entry, &canon, None)?;
            state.loose_watcher.sync_from_registry(&state.workspace);
        }
    }

    state.emit_workspace_changed(&app);
    Ok(state.workspace_snapshot())
}

#[tauri::command]
pub fn workspace_set_sidebar_ui(
    state: State<'_, AppState>,
    sidebar_width: Option<u32>,
    projects_collapsed: Option<bool>,
    files_collapsed: Option<bool>,
    files_first: Option<bool>,
) -> AppResult<()> {
    state.workspace.set_sidebar_ui(
        sidebar_width,
        projects_collapsed,
        files_collapsed,
        files_first,
    )
}

#[tauri::command]
pub fn loose_ui_load(state: State<'_, AppState>, file_id: String) -> Value {
    load_loose_ui(&state.data_dir, &file_id)
}

#[tauri::command]
pub fn loose_ui_save(state: State<'_, AppState>, file_id: String, ui: Value) -> AppResult<()> {
    save_loose_ui(&state.data_dir, &file_id, &ui)
}

#[tauri::command]
pub fn gitenv_get(state: State<'_, AppState>) -> GitEnv {
    state.git_env.read().clone()
}

#[tauri::command]
pub async fn gitenv_redetect(app: AppHandle, state: State<'_, AppState>) -> AppResult<GitEnv> {
    Ok(run_git_env_detection(&app, &state).await)
}

#[tauri::command]
pub async fn gitenv_set_path(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> AppResult<GitEnv> {
    let cleaned = path.and_then(|s| {
        let t = s.trim().to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    });
    let updated_settings = {
        let mut guard = state.settings.write();
        guard.git_path = cleaned;
        guard.clone()
    };
    save_settings(&state.data_dir, &updated_settings)?;
    let _ = app.emit_to("main", "settings://changed", &updated_settings);
    Ok(run_git_env_detection(&app, &state).await)
}

#[tauri::command]
pub async fn gitenv_pick_path(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<GitEnv>> {
    let picked = tokio::task::spawn_blocking({
        let app_clone = app.clone();
        move || {
            let mut builder = app_clone.dialog().file();
            #[cfg(windows)]
            {
                builder = builder.add_filter("Git 可执行文件", &["exe", "cmd"]);
            }
            builder.blocking_pick_file()
        }
    })
    .await
    .ok()
    .flatten();

    if let Some(fp) = picked {
        if let Ok(path) = fp.into_path() {
            let env = gitenv_set_path(app, state, Some(path.to_string_lossy().to_string())).await?;
            return Ok(Some(env));
        }
    }
    Ok(None)
}
