use crate::commands::workspace::run_git_env_detection;
use crate::error::AppResult;
use crate::settings::{save_settings, AppSettings};
use crate::state::AppState;
use crate::workspace::loader::evict_lru_if_needed;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> AppSettings {
    state.settings.read().clone()
}

#[tauri::command]
pub async fn settings_update(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> AppResult<AppSettings> {
    settings.max_loaded_projects = settings.max_loaded_projects.clamp(1, 20);
    settings.ui_font_size = settings.ui_font_size.clamp(11, 18);
    let prev_git_path = state.settings.read().git_path.clone();
    save_settings(&state.data_dir, &settings)?;
    *state.settings.write() = settings.clone();
    let _ = app.emit_to("main", "settings://changed", &settings);

    if prev_git_path != settings.git_path {
        let _ = run_git_env_detection(&app, &state).await;
    }
    evict_lru_if_needed(Some(&app), &state);
    Ok(settings)
}
