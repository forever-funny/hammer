pub mod commands;
pub mod diff;
pub mod error;
pub mod format;
pub mod fs;
pub mod git;
pub mod gitenv;
pub mod logging;
pub mod platform;
pub mod project;
pub mod search;
pub mod settings;
pub mod state;
pub mod window;
pub mod workspace;

use crate::commands::workspace::run_git_env_detection;
use crate::logging::init_logging;
use crate::state::AppState;
use crate::window::state::restore_main_window_geometry;
use crate::window::{activation_from_results, extract_cli_paths, handle_single_instance_args};
use crate::workspace::route::{open_paths, OpenResult};
use std::path::PathBuf;
use tauri::{Emitter, Manager};

pub fn maybe_run_git_editor_mode() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    // Format 1: hammer.exe --git-editor-noop <target_file_from_git>
    if args.len() >= 2 && args[1] == "--git-editor-noop" {
        return Some(0);
    }
    // Format 2: hammer.exe --git-editor <source_file> <target_file_from_git>
    if args.len() >= 4 && args[1] == "--git-editor" {
        let source = &args[2];
        let target = &args[3];
        match std::fs::read(source).and_then(|data| std::fs::write(target, data)) {
            Ok(_) => return Some(0),
            Err(e) => {
                eprintln!("hammer --git-editor failed: {e}");
                return Some(1);
            }
        }
    }
    // Format 3: hammer.exe --git-editor-queue <queue_dir> <target_file_from_git>
    if args.len() >= 4 && args[1] == "--git-editor-queue" {
        let queue_dir = PathBuf::from(&args[2]);
        let target = &args[3];
        if let Ok(read_dir) = std::fs::read_dir(&queue_dir) {
            let mut files: Vec<PathBuf> = read_dir
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.is_file())
                .collect();
            files.sort();
            if let Some(next_file) = files.first() {
                let res = std::fs::read(next_file).and_then(|data| std::fs::write(target, data));
                let _ = std::fs::remove_file(next_file);
                return Some(if res.is_ok() { 0 } else { 1 });
            }
        }
        return Some(0);
    }
    None
}

/// 解析应用数据与配置目录：
/// 1. 优先使用环境变量 `HAMMER_DATA_DIR`；
/// 2. 若可执行文件同级目录下存在 `data` 文件夹，则启用便携模式存入该目录；
/// 3. 否则回退到系统默认配置目录（Windows 为 `%APPDATA%\com.hammer.app`）。
fn resolve_data_dir() -> PathBuf {
    if let Ok(env_dir) = std::env::var("HAMMER_DATA_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let portable_dir = exe_dir.join("data");
            if portable_dir.is_dir() {
                return portable_dir;
            }
        }
    }

    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("com.hammer.app")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = resolve_data_dir();
    init_logging(&data_dir);
    let app_state = AppState::new(data_dir);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            handle_single_instance_args(app, args);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(app_state)
        .setup(|app| {
            let handle = app.handle().clone();

            // Restore main window size & position (F-PRJ-10)
            if let Some(main_win) = app.get_webview_window("main") {
                let state = handle.state::<AppState>();
                restore_main_window_geometry(&main_win, &state.data_dir);
            }

            // Start non-recursive loose-file watcher
            {
                let state = handle.state::<AppState>();
                state.loose_watcher.start(handle.clone());
                state.loose_watcher.sync_from_registry(&state.workspace);
            }

            // Async startup: detect Git (non-blocking for fast cold start, Spec 7.8 #5) & route CLI paths
            let cli_paths = extract_cli_paths(&std::env::args().collect::<Vec<_>>());
            tauri::async_runtime::spawn(async move {
                let state = handle.state::<AppState>();
                let _ = run_git_env_detection(&handle, &state).await;

                if !cli_paths.is_empty() {
                    if let Ok(results) = open_paths(Some(&handle), &state, cli_paths).await {
                        if let Some(act) = activation_from_results(&results) {
                            let _ = handle.emit_to("main", "workspace://activate", act);
                        }
                        let externals: Vec<OpenResult> = results
                            .iter()
                            .filter(|r| matches!(r, OpenResult::External { .. }))
                            .cloned()
                            .collect();
                        if !externals.is_empty() {
                            state.pending_open_results.lock().extend(externals.clone());
                            let _ = handle.emit_to("main", "workspace://open-results", externals);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            let state = window.state::<AppState>();
                            state.window_state.capture_debounced(&wv);
                        }
                    }
                    tauri::WindowEvent::Destroyed => {
                        let state = window.state::<AppState>();
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            state.window_state.capture_debounced(&wv);
                        }
                        state.shutdown();
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::workspace::workspace_get,
            commands::workspace::workspace_take_pending_results,
            commands::workspace::workspace_open_paths,
            commands::workspace::workspace_open_external,
            commands::workspace::workspace_pick_folder,
            commands::workspace::workspace_pick_dir_path,
            commands::workspace::window_open_diff,
            commands::workspace::workspace_pick_files,
            commands::workspace::workspace_create_temp_file,
            commands::workspace::workspace_rename_temp_file,
            commands::workspace::workspace_save_temp_file_as,
            commands::workspace::workspace_set_active,
            commands::workspace::workspace_remove,
            commands::workspace::workspace_reorder,
            commands::workspace::workspace_relocate,
            commands::workspace::workspace_set_sidebar_ui,
            commands::workspace::loose_ui_load,
            commands::workspace::loose_ui_save,
            commands::workspace::gitenv_get,
            commands::workspace::gitenv_redetect,
            commands::workspace::gitenv_set_path,
            commands::workspace::gitenv_pick_path,
            commands::project::project_info,
            commands::project::project_set_dirty,
            commands::project::project_open_repo_root,
            commands::project::project_ui_load,
            commands::project::project_ui_save,
            commands::fs::fs_list_dir,
            commands::fs::fs_read_file,
            commands::fs::fs_read_bytes,
            commands::fs::fs_write_file,
            commands::fs::fs_draft_save,
            commands::fs::fs_draft_load,
            commands::fs::fs_draft_delete,
            commands::fs::fs_create,
            commands::fs::fs_rename,
            commands::fs::fs_delete,
            commands::fs::fs_reveal,
            commands::fs::fs_open_default,
            commands::fs::fs_open_terminal,
            commands::fs::fs_abs_path,
            commands::format::format_toml,
            commands::format::format_resolve_indent,
            commands::search::search_project_files,
            commands::search::search_text,
            commands::search::search_cancel,
            commands::settings::settings_get,
            commands::settings::settings_update,
            commands::git::git_default_branch,
            commands::git::git_init,
            commands::git::git_status,
            commands::git::git_file_content,
            commands::git::git_diff_texts,
            commands::git::git_line_markers,
            commands::git::git_amend_info,
            commands::git::git_commit,
            commands::git::git_commit_messages,
            commands::git::git_rollback,
            commands::git::git_add,
            commands::git::git_ignore_add,
            commands::git::git_push_preview,
            commands::git::git_fetch,
            commands::git::git_push,
            commands::git::git_update_project,
            commands::git::git_task_cancel,
            commands::git::git_branches,
            commands::git::git_check_branch_name,
            commands::git::git_checkout,
            commands::git::git_checkout_start,
            commands::git::git_branch_create,
            commands::git::git_branch_rename,
            commands::git::git_branch_delete,
            commands::git::git_branch_restore,
            commands::git::git_merge,
            commands::git::git_rebase,
            commands::git::git_checkout_and_rebase,
            commands::git::git_compare_refs,
            commands::git::git_tag_create,
            commands::git::git_tag_delete,
            commands::git::git_tag_push,
            commands::git::git_remote_add,
            commands::git::git_remote_set_url,
            commands::git::git_remote_remove,
            commands::git::git_log,
            commands::git::git_log_locate,
            commands::git::git_commit_details,
            commands::git::git_cherry_pick,
            commands::git::git_revert_commit,
            commands::git::git_reset,
            commands::git::git_undo_commit,
            commands::git::git_edit_commit_message,
            commands::git::git_drop_commit,
            commands::git::git_fixup_commit,
            commands::git::git_op_action,
            commands::git::git_conflicts,
            commands::git::git_merge_versions,
            commands::git::git_accept_conflict,
            commands::git::git_resolve_conflict,
            commands::git::git_rebase_plan,
            commands::git::git_rebase_interactive,
            commands::git::git_stash_list,
            commands::git::git_stash_files,
            commands::git::git_stash_push,
            commands::git::git_stash_apply,
            commands::git::git_stash_drop,
            commands::git::git_stash_branch,
            commands::git::git_blame,
            commands::git::git_file_history,
            commands::git::git_path_history,
            commands::git::git_checkout_path_from_rev,
            commands::git::git_pull,
            commands::git::git_clone,
            commands::git::git_clone_cancel,
            commands::git::git_file_base64,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hammer application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn default_capability_allows_close_and_destroy_for_on_close_requested() {
        let cap: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let perms = cap["permissions"]
            .as_array()
            .expect("permissions must be an array");
        assert!(
            perms.iter().any(|p| p == "core:window:allow-close"),
            "default capability must grant core:window:allow-close"
        );
        assert!(
            perms.iter().any(|p| p == "core:window:allow-destroy"),
            "default capability must grant core:window:allow-destroy (required by Window.onCloseRequested)"
        );
    }
}
