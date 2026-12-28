use crate::error::{AppError, AppResult};
use crate::project::context::ProjectInfo;
use crate::project::ui_state::{load_project_ui, save_project_ui};
use crate::state::AppState;
use crate::workspace::loader::{ensure_project_loaded, evict_lru_if_needed, unload_project};
use crate::workspace::registry::ProjectEntry;
use serde_json::Value;
use tauri::{AppHandle, State};

#[tauri::command]
pub fn project_info(state: State<'_, AppState>, project_id: String) -> AppResult<ProjectInfo> {
    let ctx = state.get_project(&project_id)?;
    Ok(ctx.info())
}

#[tauri::command]
pub fn project_set_dirty(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    dirty: bool,
) -> AppResult<()> {
    if let Ok(ctx) = state.get_project(&project_id) {
        ctx.set_dirty(dirty);
        if !dirty {
            evict_lru_if_needed(Some(&app), &state);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn project_open_repo_root(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<ProjectEntry> {
    let ctx = state.get_project(&project_id)?;
    let Some(repo_root) = ctx.repo_root() else {
        return Err(AppError::new("NOT_A_REPO", "当前项目不是 Git 仓库"));
    };

    unload_project(Some(&app), &state, &project_id);
    let new_entry = state
        .workspace
        .replace_with_repo_root(&project_id, &repo_root)?;
    let _ = ensure_project_loaded(Some(&app), &state, &new_entry.id).await?;
    state.emit_workspace_changed(&app);
    Ok(new_entry)
}

#[tauri::command]
pub fn project_ui_load(state: State<'_, AppState>, project_id: String) -> Value {
    load_project_ui(&state.data_dir, &project_id)
}

#[tauri::command]
pub fn project_ui_save(state: State<'_, AppState>, project_id: String, ui: Value) -> AppResult<()> {
    save_project_ui(&state.data_dir, &project_id, &ui)
}
