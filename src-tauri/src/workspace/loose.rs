use crate::error::{AppError, AppResult};
use crate::project::context::resolve_path_within;
use crate::state::AppState;
use crate::workspace::registry::WorkspaceRegistry;
use notify::RecursiveMode;
use notify_debouncer_full::{new_debouncer, Debouncer, RecommendedCache};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LooseFileChangedEvent {
    pub file_id: String,
    pub kind: String, // "modified" | "removed"
}

/// Resolves a registered loose file's canonical absolute path from the whitelist (Spec 7.10 #8).
pub fn resolve_loose_file(registry: &WorkspaceRegistry, file_id: &str) -> AppResult<PathBuf> {
    let Some(entry) = registry.get_file(file_id) else {
        return Err(AppError::forbidden(format!(
            "文件未在独立文件白名单中: {file_id}"
        )));
    };
    if entry.temporary {
        return Err(AppError::invalid_path("临时文件尚未保存到磁盘"));
    }
    Ok(PathBuf::from(entry.path))
}

/// Resolves an asset path relative to a registered loose file's parent directory (Spec 6.6 & 7.10 #8).
/// When `rel_subpath` is empty, returns the loose file itself.
/// Otherwise resolves strictly inside the loose file's parent directory (never allowing `..` escape).
pub fn resolve_loose_asset(
    registry: &WorkspaceRegistry,
    file_id: &str,
    rel_subpath: &str,
) -> AppResult<PathBuf> {
    let file_path = resolve_loose_file(registry, file_id)?;
    let trimmed = rel_subpath.trim();
    if trimmed.is_empty() {
        return Ok(file_path);
    }
    let parent = file_path
        .parent()
        .ok_or_else(|| AppError::invalid_path("无法确定独立文件所在目录"))?;
    resolve_path_within(parent, trimmed)
}

/// Non-recursive directory watcher shared across all registered loose files (Spec 7.6).
pub struct LooseWatcherManager {
    sync_tx: Mutex<Option<tokio::sync::mpsc::UnboundedSender<Vec<PathBuf>>>>,
    stop_tx: Mutex<Option<oneshot::Sender<()>>>,
}

impl Default for LooseWatcherManager {
    fn default() -> Self {
        Self::new()
    }
}

impl LooseWatcherManager {
    pub fn new() -> Self {
        Self {
            sync_tx: Mutex::new(None),
            stop_tx: Mutex::new(None),
        }
    }

    pub fn start(&self, app: AppHandle) {
        let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
        let (sync_tx, mut sync_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();

        *self.sync_tx.lock() = Some(sync_tx);
        *self.stop_tx.lock() = Some(stop_tx);

        std::thread::spawn(move || {
            let (ev_tx, mut ev_rx) = tokio::sync::mpsc::unbounded_channel();
            let debouncer_res = new_debouncer(
                Duration::from_millis(300),
                None,
                move |res: notify_debouncer_full::DebounceEventResult| {
                    let _ = ev_tx.send(res);
                },
            );
            let Ok(mut debouncer) = debouncer_res else {
                tracing::warn!("Failed to initialize loose file watcher");
                return;
            };

            let app_clone = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut watched_dirs: HashSet<PathBuf> = HashSet::new();
                loop {
                    tokio::select! {
                        _ = &mut stop_rx => break,
                        Some(desired_dirs) = sync_rx.recv() => {
                            let scope = app_clone.asset_protocol_scope();
                            for dir in &desired_dirs {
                                if dir.is_dir() {
                                    let _ = scope.allow_directory(dir, true);
                                }
                            }
                            reconcile_watched_dirs(&mut debouncer, &mut watched_dirs, desired_dirs);
                        }
                        Some(res) = ev_rx.recv() => {
                            if let Ok(events) = res {
                                handle_loose_events(&app_clone, events);
                            }
                        }
                    }
                }
                drop(debouncer);
            });
        });
    }

    pub fn sync_from_registry(&self, registry: &WorkspaceRegistry) {
        let dirs: Vec<PathBuf> = registry
            .list_files()
            .into_iter()
            .filter(|f| !f.temporary)
            .filter_map(|f| PathBuf::from(f.path).parent().map(|p| p.to_path_buf()))
            .filter(|d| d.is_dir())
            .collect();
        if let Some(tx) = self.sync_tx.lock().as_ref() {
            let _ = tx.send(dirs);
        }
    }

    pub fn stop(&self) {
        if let Some(tx) = self.stop_tx.lock().take() {
            let _ = tx.send(());
        }
        *self.sync_tx.lock() = None;
    }
}

fn reconcile_watched_dirs(
    debouncer: &mut Debouncer<notify::RecommendedWatcher, RecommendedCache>,
    watched: &mut HashSet<PathBuf>,
    desired_list: Vec<PathBuf>,
) {
    let desired: HashSet<PathBuf> = desired_list.into_iter().collect();
    let to_remove: Vec<PathBuf> = watched.difference(&desired).cloned().collect();
    for dir in to_remove {
        let _ = debouncer.unwatch(&dir);
        watched.remove(&dir);
    }
    for dir in desired {
        if !watched.contains(&dir)
            && dir.is_dir()
            && debouncer.watch(&dir, RecursiveMode::NonRecursive).is_ok()
        {
            watched.insert(dir);
        }
    }
}

fn handle_loose_events(app: &AppHandle, events: Vec<notify_debouncer_full::DebouncedEvent>) {
    let state = app.state::<AppState>();
    let registered = state.workspace.list_files();
    if registered.is_empty() {
        return;
    }

    let mut changed_paths: Vec<PathBuf> = Vec::new();
    for ev in events {
        changed_paths.extend(ev.event.paths);
    }

    let mut workspace_dirty = false;
    let mut emitted_ids: HashSet<String> = HashSet::new();

    for entry in registered {
        if entry.temporary {
            continue;
        }
        let entry_path = PathBuf::from(&entry.path);
        let matched = changed_paths.iter().any(|cp| paths_match(cp, &entry_path));
        if !matched || !emitted_ids.insert(entry.id.clone()) {
            continue;
        }
        let exists = entry_path.is_file();
        let kind = if exists { "modified" } else { "removed" };
        if state.workspace.mark_file_missing(&entry.id, !exists) {
            workspace_dirty = true;
        }
        let _ = app.emit_to(
            "main",
            "loose://changed",
            LooseFileChangedEvent {
                file_id: entry.id,
                kind: kind.to_string(),
            },
        );
    }

    if workspace_dirty {
        state.emit_workspace_changed(app);
    }
}

fn paths_match(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        let sa = a.to_string_lossy().replace('\\', "/");
        let sb = b.to_string_lossy().replace('\\', "/");
        let sa = sa.strip_prefix("//?/").unwrap_or(&sa);
        let sb = sb.strip_prefix("//?/").unwrap_or(&sb);
        sa.eq_ignore_ascii_case(sb)
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

pub fn create_loose_watcher() -> Arc<LooseWatcherManager> {
    Arc::new(LooseWatcherManager::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn loose_file_whitelist_blocks_unregistered_and_traversal() {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        let sub = work.path().join("notes");
        let imgs = sub.join("img");
        std::fs::create_dir_all(&imgs).unwrap();
        let note = sub.join("readme.md");
        let pic = imgs.join("pic.png");
        let secret = work.path().join("secret.txt");
        std::fs::write(&note, "# hi").unwrap();
        std::fs::write(&pic, [0u8; 4]).unwrap();
        std::fs::write(&secret, "top secret").unwrap();

        let reg = WorkspaceRegistry::load(data.path().to_path_buf());
        let canon_note = dunce::canonicalize(&note).unwrap();
        let (entry, _) = reg.add_or_find_file(&canon_note).unwrap();

        // Unregistered ID rejected
        let err = resolve_loose_file(&reg, "deadbeef12345678").unwrap_err();
        assert_eq!(err.code, "FORBIDDEN");

        // Registered file and child asset allowed
        assert_eq!(resolve_loose_file(&reg, &entry.id).unwrap(), canon_note);
        assert!(resolve_loose_asset(&reg, &entry.id, "img/pic.png").is_ok());

        // Parent traversal blocked
        let err_trav = resolve_loose_asset(&reg, &entry.id, "../secret.txt").unwrap_err();
        assert_eq!(err_trav.code, "INVALID_PATH");
    }
}
