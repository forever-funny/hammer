use crate::error::{AppError, AppResult};
use crate::fs::drafts::{delete_draft, load_draft, save_draft, DraftEntry};
use crate::fs::io::{
    create_entry, delete_to_trash, read_bytes_abs, read_file_abs, rename_entry, write_file_abs,
    FileBytesChunk, FileContent, WriteResult,
};
use crate::fs::tree::{list_dir, FsEntry};
use crate::git::status::refresh_status_and_emit;
use crate::platform::{open_external_terminal, reveal_in_explorer};
use crate::state::AppState;
use crate::workspace::loose::{resolve_loose_asset, resolve_loose_file};
use crate::workspace::registry::Scope;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

fn resolve_scope_path(
    state: &AppState,
    scope: &Scope,
    rel_path: &str,
) -> AppResult<(PathBuf, String)> {
    match scope {
        Scope::Project(project_id) => {
            let ctx = state.get_project(project_id)?;
            let abs = ctx.resolve_safe_path(rel_path)?;
            Ok((abs, rel_path.to_string()))
        }
        Scope::File(file_id) => {
            if !rel_path.trim().is_empty() {
                return Err(AppError::invalid_path(
                    "独立文件作用域不允许传入非空相对路径",
                ));
            }
            let abs = resolve_loose_file(&state.workspace, file_id)?;
            Ok((abs, String::new()))
        }
    }
}

#[tauri::command]
pub fn fs_list_dir(
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
) -> AppResult<Vec<FsEntry>> {
    let ctx = state.get_project(&project_id)?;
    list_dir(&ctx, &rel_path)
}

#[tauri::command]
pub fn fs_read_file(
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
    encoding_override: Option<String>,
    force_text: Option<bool>,
) -> AppResult<FileContent> {
    if let Scope::File(ref file_id) = scope {
        if let Some(entry) = state.workspace.get_file(file_id) {
            if entry.temporary {
                return Ok(FileContent {
                    rel_path: String::new(),
                    kind: "text".to_string(),
                    text: Some(String::new()),
                    encoding: encoding_override.unwrap_or_else(|| "UTF-8".to_string()),
                    has_bom: false,
                    eol: "LF".to_string(),
                    size: 0,
                    mtime_ms: 0,
                    readonly: false,
                    mime: None,
                    is_svg: false,
                    abs_path: String::new(),
                });
            }
        }
    }
    let (abs, display_rel) = resolve_scope_path(&state, &scope, &rel_path)?;
    read_file_abs(
        &abs,
        &display_rel,
        encoding_override.as_deref(),
        force_text.unwrap_or(false),
    )
}

#[tauri::command]
pub fn fs_read_bytes(
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
    offset: u64,
    len: usize,
    as_text: Option<bool>,
) -> AppResult<FileBytesChunk> {
    let (abs, _) = resolve_scope_path(&state, &scope, &rel_path)?;
    read_bytes_abs(&abs, offset, len, as_text.unwrap_or(false))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn fs_write_file(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
    text: String,
    encoding: String,
    has_bom: bool,
    eol: String,
    expected_mtime_ms: Option<u64>,
) -> AppResult<WriteResult> {
    let (abs, _) = resolve_scope_path(&state, &scope, &rel_path)?;
    let res = write_file_abs(&abs, &text, &encoding, has_bom, &eol, expected_mtime_ms)?;
    // Proactively refresh Git status after saving a file in a Git repository so changes
    // show up immediately without waiting for OS filesystem watcher latency.
    if let Scope::Project(ref pid) = scope {
        if let Ok(ctx) = state.get_project(pid) {
            if ctx.is_git_repo() {
                let app_clone = app.clone();
                let ctx_clone = Arc::clone(&ctx);
                tauri::async_runtime::spawn(async move {
                    let _ = refresh_status_and_emit(&app_clone, &ctx_clone).await;
                });
            }
        }
    }
    Ok(res)
}

#[tauri::command]
pub fn fs_draft_save(
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
    entry: DraftEntry,
) -> AppResult<()> {
    save_draft(&state.data_dir, &scope, &rel_path, &entry)
}

#[tauri::command]
pub fn fs_draft_load(
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
) -> AppResult<Option<DraftEntry>> {
    load_draft(&state.data_dir, &scope, &rel_path)
}

#[tauri::command]
pub fn fs_draft_delete(
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
) -> AppResult<()> {
    delete_draft(&state.data_dir, &scope, &rel_path)
}

#[tauri::command]
pub fn fs_create(
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
    is_dir: bool,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    create_entry(&ctx, &rel_path, is_dir)
}

#[tauri::command]
pub fn fs_rename(
    state: State<'_, AppState>,
    project_id: String,
    old_rel: String,
    new_rel: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    rename_entry(&ctx, &old_rel, &new_rel)
}

#[tauri::command]
pub fn fs_delete(
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
) -> AppResult<()> {
    let ctx = state.get_project(&project_id)?;
    delete_to_trash(&ctx, &rel_path)
}

#[tauri::command]
pub fn fs_reveal(state: State<'_, AppState>, scope: Scope, rel_path: String) -> AppResult<()> {
    let abs = match &scope {
        Scope::Project(pid) => {
            if let Ok(ctx) = state.get_project(pid) {
                ctx.resolve_safe_path(&rel_path)?
            } else if rel_path.trim().is_empty() {
                // Allow revealing an unloaded sidebar project folder
                let entry = state
                    .workspace
                    .get_project(pid)
                    .ok_or_else(|| AppError::not_found("项目不存在"))?;
                PathBuf::from(entry.path)
            } else {
                return Err(AppError::project_not_loaded(pid));
            }
        }
        Scope::File(fid) => resolve_loose_file(&state.workspace, fid)?,
    };
    reveal_in_explorer(&abs)
}

#[tauri::command]
pub fn fs_open_default(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
) -> AppResult<()> {
    let (abs, _) = resolve_scope_path(&state, &scope, &rel_path)?;
    if !abs.exists() {
        return Err(AppError::not_found(format!(
            "文件不存在: {}",
            abs.display()
        )));
    }
    app.opener()
        .open_path(abs.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| AppError::io("无法用系统默认程序打开", e))?;
    Ok(())
}

#[tauri::command]
pub fn fs_open_terminal(
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
) -> AppResult<()> {
    let (abs, fallback_root) = if let Ok(ctx) = state.get_project(&project_id) {
        (ctx.resolve_safe_path(&rel_path)?, ctx.root.clone())
    } else if rel_path.trim().is_empty() {
        let entry = state
            .workspace
            .get_project(&project_id)
            .ok_or_else(|| AppError::not_found("项目不存在"))?;
        let p = PathBuf::from(entry.path);
        (p.clone(), p)
    } else {
        return Err(AppError::project_not_loaded(&project_id));
    };
    let dir = if abs.is_file() {
        abs.parent().unwrap_or(&fallback_root).to_path_buf()
    } else {
        abs
    };
    open_external_terminal(&dir)
}

/// Resolves an absolute path suitable for `convertFileSrc` / clipboard copy within the allowed scope.
/// For `Scope::Project`: strictly inside `access_root`.
/// For `Scope::File`: the loose file itself (`rel_path == ""`) or an asset inside its parent dir (for Markdown images).
#[tauri::command]
pub fn fs_abs_path(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
) -> AppResult<String> {
    let abs = match &scope {
        Scope::Project(pid) => {
            let ctx = state.get_project(pid)?;
            let _ = app
                .asset_protocol_scope()
                .allow_directory(ctx.access_root(), true);
            ctx.resolve_safe_path(&rel_path)?
        }
        Scope::File(fid) => {
            let resolved = resolve_loose_asset(&state.workspace, fid, &rel_path)?;
            if let Ok(base_file) = resolve_loose_file(&state.workspace, fid) {
                if let Some(parent) = base_file.parent() {
                    let _ = app.asset_protocol_scope().allow_directory(parent, true);
                }
            }
            resolved
        }
    };
    Ok(abs.to_string_lossy().to_string())
}
