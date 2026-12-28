pub mod editorconfig;

use crate::error::{AppError, AppResult};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TomlFormatErrorDetail {
    pub line: usize,
    pub column: usize,
    pub message: String,
}

pub fn format_toml(text: &str, indent_size: usize) -> AppResult<String> {
    let parsed = taplo::parser::parse(text);
    if !parsed.errors.is_empty() {
        let first = &parsed.errors[0];
        let offset = usize::from(first.range.start()).min(text.len());
        let (line, col) = offset_to_line_col(text, offset);
        let detail = TomlFormatErrorDetail {
            line,
            column: col,
            message: first.message.clone(),
        };
        return Err(AppError::with_detail(
            "FORMAT_SYNTAX_ERROR",
            format!(
                "TOML 语法错误（第 {line} 行，第 {col} 列）：{}",
                first.message
            ),
            serde_json::to_string(&detail).unwrap_or_default(),
        ));
    }

    let indent = " ".repeat(indent_size.clamp(1, 8));
    let opts = taplo::formatter::Options {
        indent_string: indent,
        align_entries: false,
        align_comments: true,
        compact_arrays: false,
        compact_inline_tables: false,
        reorder_keys: false,
        ..Default::default()
    };
    Ok(taplo::formatter::format_syntax(parsed.into_syntax(), opts))
}

fn offset_to_line_col(text: &str, offset: usize) -> (usize, usize) {
    let mut line = 1usize;
    let mut col = 1usize;
    for (idx, ch) in text.char_indices() {
        if idx >= offset {
            break;
        }
        if ch == '\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    (line, col)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_comments_and_formats() {
        let input = "# 注释\n[package]\nname=\"hammer\"\nversion =   \"0.1.0\"\n";
        let out = format_toml(input, 2).unwrap();
        assert!(out.contains("# 注释"));
        assert!(out.contains("name = \"hammer\""));
    }

    #[test]
    fn reports_syntax_error_with_location() {
        let input = "[package]\nname = \n";
        let err = format_toml(input, 2).unwrap_err();
        assert_eq!(err.code, "FORMAT_SYNTAX_ERROR");
        assert!(err.detail.is_some());
    }
}
