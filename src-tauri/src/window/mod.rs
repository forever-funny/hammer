pub mod state;

use crate::state::AppState;
use crate::workspace::registry::EntryRef;
use crate::workspace::route::{open_paths, OpenResult};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceActivateEvent {
    pub entry: EntryRef,
    pub rel_path: Option<String>,
}

pub fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn extract_cli_paths(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-') && !a.trim().is_empty())
        .cloned()
        .collect()
}

pub fn activation_from_results(results: &[OpenResult]) -> Option<WorkspaceActivateEvent> {
    for res in results.iter().rev() {
        match res {
            OpenResult::Project { id } => {
                return Some(WorkspaceActivateEvent {
                    entry: EntryRef::Project(id.clone()),
                    rel_path: None,
                });
            }
            OpenResult::ProjectFile { id, rel_path } => {
                return Some(WorkspaceActivateEvent {
                    entry: EntryRef::Project(id.clone()),
                    rel_path: Some(rel_path.clone()),
                });
            }
            OpenResult::LooseFile { id } => {
                return Some(WorkspaceActivateEvent {
                    entry: EntryRef::File(id.clone()),
                    rel_path: None,
                });
            }
            OpenResult::External { .. } => continue,
        }
    }
    None
}

pub fn handle_single_instance_args(app: &AppHandle, args: Vec<String>) {
    let paths = extract_cli_paths(&args);
    focus_main_window(app);

    if paths.is_empty() {
        return;
    }

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_clone.state::<AppState>();
        if let Ok(results) = open_paths(Some(&app_clone), &state, paths).await {
            if let Some(act) = activation_from_results(&results) {
                let _ = app_clone.emit_to("main", "workspace://activate", act);
            }
            let externals: Vec<OpenResult> = results
                .into_iter()
                .filter(|r| matches!(r, OpenResult::External { .. }))
                .collect();
            if !externals.is_empty() {
                let _ = app_clone.emit_to("main", "workspace://open-results", externals);
            }
        }
        focus_main_window(&app_clone);
    });
}
