use crate::error::AppResult;
use crate::search::{search_files, start_text_search, FileMatch, TextSearchOptions};
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn search_project_files(
    state: State<'_, AppState>,
    project_id: String,
    query: String,
    include_ignored: bool,
    limit: Option<usize>,
) -> AppResult<Vec<FileMatch>> {
    let ctx = state.get_project(&project_id)?;
    let lim = limit.unwrap_or(100).min(500);
    let results =
        tokio::task::spawn_blocking(move || search_files(&ctx, &query, include_ignored, lim))
            .await
            .unwrap_or_default();
    Ok(results)
}

#[tauri::command]
pub fn search_text(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    query: String,
    options: TextSearchOptions,
) -> AppResult<String> {
    let ctx = state.get_project(&project_id)?;
    start_text_search(app, ctx, query, options)
}

#[tauri::command]
pub fn search_cancel(
    state: State<'_, AppState>,
    project_id: String,
    search_id: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    if let Some(flag) = ctx.active_searches.get(&search_id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}
