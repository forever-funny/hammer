use crate::fs::tree::{is_module_marker_file, scan_modules};
use crate::git::status::refresh_status_and_emit;
use crate::project::context::{path_to_rel, starts_with_path, ProjectContext};
use crate::state::AppState;
use crate::workspace::loader::recheck_project_kind;
use notify::RecursiveMode;
use notify_debouncer_full::new_debouncer;
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

const STATUS_MIN_INTERVAL: Duration = Duration::from_millis(500);

const NOISY_WATCH_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    ".turbo",
    ".cache",
];

fn is_noisy_watch_rel_path(rel: &str) -> bool {
    rel.split('/').any(|seg| {
        NOISY_WATCH_DIRS
            .iter()
            .any(|noisy| seg.eq_ignore_ascii_case(noisy))
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsChangedEvent {
    pub project_id: String,
    pub paths: Vec<String>,
    pub modules_changed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRefsChangedEvent {
    pub project_id: String,
}

pub fn start_watcher(app: AppHandle, ctx: Arc<ProjectContext>) -> oneshot::Sender<()> {
    let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
    let root = ctx.root.clone();
    let external_git_dir = ctx.git_dir().filter(|gd| !starts_with_path(gd, &root));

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
            tracing::warn!("Failed to initialize file watcher for {:?}", root);
            return;
        };

        if let Err(err) = debouncer.watch(&root, RecursiveMode::Recursive) {
            tracing::warn!("Failed to watch {:?}: {err}", root);
            return;
        }

        // For repo-subdir or worktree projects where git_dir lives outside `root`, watch git_dir too (Spec 7.6)
        if let Some(ref gd) = external_git_dir {
            let _ = debouncer.watch(gd, RecursiveMode::NonRecursive);
            let refs_dir = gd.join("refs");
            if refs_dir.is_dir() {
                let _ = debouncer.watch(&refs_dir, RecursiveMode::Recursive);
            }
        }

        let app_clone = app.clone();
        let ctx_clone = Arc::clone(&ctx);
        let watched_git_dir = external_git_dir.clone();

        tauri::async_runtime::spawn(async move {
            let mut last_status_at: Option<Instant> = None;
            loop {
                tokio::select! {
                    _ = &mut stop_rx => {
                        break;
                    }
                    Some(res) = ev_rx.recv() => {
                        if let Ok(events) = res {
                            handle_debounced_events(
                                &app_clone,
                                &ctx_clone,
                                watched_git_dir.as_deref(),
                                events,
                                &mut last_status_at,
                            )
                            .await;
                        }
                    }
                }
            }
            drop(debouncer);
        });
    });

    stop_tx
}

async fn handle_debounced_events(
    app: &AppHandle,
    ctx: &Arc<ProjectContext>,
    external_git_dir: Option<&Path>,
    events: Vec<notify_debouncer_full::DebouncedEvent>,
    last_status_at: &mut Option<Instant>,
) {
    let mut worktree_paths = BTreeSet::new();
    let mut refs_changed = false;
    let mut git_meta_changed = false;
    let mut dot_git_lifecycle = false;
    let mut modules_changed = false;

    let root_dot_git = ctx.root.join(".git");

    for ev in events {
        for path in &ev.event.paths {
            // Check external git_dir events (subdir repo or worktree)
            if let Some(ext_gd) = external_git_dir {
                if let Some(gd_rel) = path_to_rel(ext_gd, path) {
                    if gd_rel.starts_with("objects")
                        || gd_rel.starts_with("logs")
                        || gd_rel.ends_with(".lock")
                    {
                        continue;
                    }
                    if gd_rel == "HEAD" || gd_rel.starts_with("refs/") || gd_rel == "packed-refs" {
                        refs_changed = true;
                    }
                    if gd_rel.is_empty() || gd_rel == "HEAD" {
                        dot_git_lifecycle = true;
                    }
                    git_meta_changed = true;
                    continue;
                }
            }

            // Detect `.git` created or deleted at project root (Spec 7.6)
            if path == &root_dot_git || starts_with_path(path, &root_dot_git) {
                let rel_inside_dot_git = path_to_rel(&root_dot_git, path).unwrap_or_default();
                if rel_inside_dot_git.is_empty() || rel_inside_dot_git == "HEAD" {
                    dot_git_lifecycle = true;
                }
                if rel_inside_dot_git.starts_with("objects")
                    || rel_inside_dot_git.starts_with("logs")
                    || rel_inside_dot_git.ends_with(".lock")
                {
                    continue;
                }
                if rel_inside_dot_git == "HEAD"
                    || rel_inside_dot_git.starts_with("refs/")
                    || rel_inside_dot_git == "packed-refs"
                {
                    refs_changed = true;
                }
                git_meta_changed = true;
                continue;
            }

            let Some(rel) = ctx.to_rel_path(path) else {
                continue;
            };
            if rel.is_empty() {
                continue;
            }
            if rel == ".git" || rel.starts_with(".git/") {
                if rel == ".git" || rel == ".git/HEAD" {
                    dot_git_lifecycle = true;
                }
                if rel.starts_with(".git/objects")
                    || rel.starts_with(".git/logs")
                    || rel.ends_with(".lock")
                {
                    continue;
                }
                if rel == ".git/HEAD" || rel.starts_with(".git/refs/") || rel == ".git/packed-refs"
                {
                    refs_changed = true;
                }
                git_meta_changed = true;
                continue;
            }

            if is_noisy_watch_rel_path(&rel) {
                continue;
            }
            if let Some(name) = Path::new(&rel).file_name().and_then(|n| n.to_str()) {
                if is_module_marker_file(name) {
                    modules_changed = true;
                }
            }
            worktree_paths.insert(rel);
        }
    }

    // Re-evaluate project kind if `.git` appeared/disappeared (e.g. external `git init` or removing `.git`)
    if dot_git_lifecycle {
        let state = app.state::<AppState>();
        let kind_changed = recheck_project_kind(app, &state, ctx).await;
        if kind_changed {
            // `recheck_project_kind` already restarted the watcher and refreshed status
            return;
        }
    }

    if modules_changed {
        let scan_root: PathBuf = ctx.access_root();
        if let Ok(mods) = tokio::task::spawn_blocking(move || scan_modules(&scan_root)).await {
            *ctx.modules.write() = mods;
        }
    }

    if !worktree_paths.is_empty() || modules_changed {
        let payload = FsChangedEvent {
            project_id: ctx.id.clone(),
            paths: worktree_paths.iter().cloned().collect(),
            modules_changed,
        };
        let _ = app.emit_to("main", "fs://changed", payload);
    }

    if refs_changed && ctx.is_git_repo() {
        ctx.invalidate_log_cache();
        let _ = app.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
    }

    if (!worktree_paths.is_empty() || git_meta_changed || refs_changed) && ctx.is_git_repo() {
        let should_refresh = match *last_status_at {
            None => true,
            Some(prev) => refs_changed || prev.elapsed() >= STATUS_MIN_INTERVAL,
        };
        if should_refresh {
            *last_status_at = Some(Instant::now());
            let _ = refresh_status_and_emit(app, ctx).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_noisy_watch_rel_path;

    #[test]
    fn filters_high_churn_build_and_dependency_dirs() {
        assert!(is_noisy_watch_rel_path("node_modules/pkg/index.js"));
        assert!(is_noisy_watch_rel_path("src-tauri/target/debug/hammer.exe"));
        assert!(is_noisy_watch_rel_path("web/dist/assets/app.js"));
        assert!(is_noisy_watch_rel_path("app/__pycache__/main.pyc"));
        assert!(is_noisy_watch_rel_path(".venv/Lib/site.py"));
        assert!(!is_noisy_watch_rel_path("src/main.rs"));
        assert!(!is_noisy_watch_rel_path("docs/architecture.md"));
        assert!(!is_noisy_watch_rel_path("src/target_utils.rs"));
    }
}
