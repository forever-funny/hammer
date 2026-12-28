use crate::error::AppResult;
use crate::format::editorconfig::{resolve_editorconfig, EditorConfigIndent};
use crate::format::format_toml as do_format_toml;
use crate::state::AppState;
use crate::workspace::loose::resolve_loose_file;
use crate::workspace::registry::Scope;
use tauri::State;

#[tauri::command]
pub fn format_toml(text: String, indent_size: Option<usize>) -> AppResult<String> {
    do_format_toml(&text, indent_size.unwrap_or(2))
}

#[tauri::command]
pub fn format_resolve_indent(
    state: State<'_, AppState>,
    scope: Scope,
    rel_path: String,
) -> AppResult<EditorConfigIndent> {
    match scope {
        Scope::Project(pid) => {
            let ctx = state.get_project(&pid)?;
            let target = ctx.resolve_safe_path(&rel_path)?;
            let stop = ctx.access_root();
            Ok(resolve_editorconfig(&target, &stop))
        }
        Scope::File(fid) => {
            if state.workspace.get_file(&fid).is_some_and(|e| e.temporary) {
                return Ok(EditorConfigIndent {
                    indent_size: None,
                    use_tabs: None,
                });
            }
            let target = resolve_loose_file(&state.workspace, &fid)?;
            let stop = target.parent().unwrap_or(&target).to_path_buf();
            Ok(resolve_editorconfig(&target, &stop))
        }
    }
}
