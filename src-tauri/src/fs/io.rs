use crate::error::{AppError, AppResult};
use crate::fs::encoding::{decode_bytes, encode_text};
use crate::fs::kind::{detect_kind, image_mime, is_svg, DetectedKind};
use crate::project::context::ProjectContext;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub rel_path: String,
    pub kind: String,
    pub text: Option<String>,
    pub encoding: String,
    pub has_bom: bool,
    pub eol: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub readonly: bool,
    pub mime: Option<String>,
    pub is_svg: bool,
    pub abs_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBytesChunk {
    pub offset: u64,
    pub total_size: u64,
    pub base64: String,
    pub text_preview: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub mtime_ms: u64,
    pub size: u64,
}

fn get_mtime_ms(path: &Path) -> u64 {
    std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn read_file_abs(
    abs: &Path,
    rel_path: &str,
    encoding_override: Option<&str>,
    force_text: bool,
) -> AppResult<FileContent> {
    if !abs.is_file() {
        return Err(AppError::not_found(format!(
            "文件不存在: {}",
            if rel_path.is_empty() {
                abs.to_string_lossy().to_string()
            } else {
                rel_path.to_string()
            }
        )));
    }
    let meta = std::fs::metadata(abs)?;
    let size = meta.len();
    let mtime_ms = get_mtime_ms(abs);
    let readonly = meta.permissions().readonly();
    let mime = image_mime(abs).map(|s| s.to_string());
    let svg = is_svg(abs);

    // Read small probe sample first
    let mut file = std::fs::File::open(abs)?;
    let probe_len = (size as usize).min(8192);
    let mut sample = vec![0u8; probe_len];
    file.read_exact(&mut sample)?;

    let detected = detect_kind(abs, size, &sample, force_text);
    match detected {
        DetectedKind::Image => Ok(FileContent {
            rel_path: rel_path.to_string(),
            kind: "image".to_string(),
            text: None,
            encoding: "UTF-8".to_string(),
            has_bom: false,
            eol: "LF".to_string(),
            size,
            mtime_ms,
            readonly,
            mime,
            is_svg: svg,
            abs_path: abs.to_string_lossy().to_string(),
        }),
        DetectedKind::Binary => Ok(FileContent {
            rel_path: rel_path.to_string(),
            kind: "binary".to_string(),
            text: None,
            encoding: "BINARY".to_string(),
            has_bom: false,
            eol: "LF".to_string(),
            size,
            mtime_ms,
            readonly: true,
            mime: None,
            is_svg: false,
            abs_path: abs.to_string_lossy().to_string(),
        }),
        DetectedKind::Large => {
            let initial_len = (size as usize).min(256 * 1024);
            let mut buf = vec![0u8; initial_len];
            file.seek(SeekFrom::Start(0))?;
            file.read_exact(&mut buf)?;
            let decoded = decode_bytes(&buf, encoding_override)?;
            Ok(FileContent {
                rel_path: rel_path.to_string(),
                kind: "large".to_string(),
                text: Some(decoded.text),
                encoding: decoded.encoding,
                has_bom: decoded.has_bom,
                eol: decoded.eol,
                size,
                mtime_ms,
                readonly: true,
                mime: None,
                is_svg: false,
                abs_path: abs.to_string_lossy().to_string(),
            })
        }
        DetectedKind::Text => {
            let bytes = std::fs::read(abs)?;
            let decoded = decode_bytes(&bytes, encoding_override)?;
            Ok(FileContent {
                rel_path: rel_path.to_string(),
                kind: "text".to_string(),
                text: Some(decoded.text),
                encoding: decoded.encoding,
                has_bom: decoded.has_bom,
                eol: decoded.eol,
                size,
                mtime_ms,
                readonly,
                mime,
                is_svg: svg,
                abs_path: abs.to_string_lossy().to_string(),
            })
        }
    }
}

pub fn read_bytes_abs(
    abs: &Path,
    offset: u64,
    len: usize,
    as_text: bool,
) -> AppResult<FileBytesChunk> {
    if !abs.is_file() {
        return Err(AppError::not_found(format!(
            "文件不存在: {}",
            abs.display()
        )));
    }
    let meta = std::fs::metadata(abs)?;
    let total_size = meta.len();
    let clamped_len = len.min(1024 * 1024);

    if offset >= total_size {
        return Ok(FileBytesChunk {
            offset,
            total_size,
            base64: String::new(),
            text_preview: if as_text { Some(String::new()) } else { None },
        });
    }

    let mut file = std::fs::File::open(abs)?;
    file.seek(SeekFrom::Start(offset))?;
    let to_read = ((total_size - offset) as usize).min(clamped_len);
    let mut buf = vec![0u8; to_read];
    file.read_exact(&mut buf)?;

    let text_preview = if as_text {
        Some(String::from_utf8_lossy(&buf).into_owned())
    } else {
        None
    };

    Ok(FileBytesChunk {
        offset,
        total_size,
        base64: BASE64.encode(&buf),
        text_preview,
    })
}

pub fn write_file_abs(
    abs: &Path,
    text: &str,
    encoding: &str,
    has_bom: bool,
    eol: &str,
    expected_mtime_ms: Option<u64>,
) -> AppResult<WriteResult> {
    if let Some(expected) = expected_mtime_ms {
        if abs.exists() {
            let current = get_mtime_ms(abs);
            if current > 0 && expected > 0 && current.abs_diff(expected) > 1500 {
                return Err(AppError::conflict(
                    "文件已在外部被修改",
                    format!("磁盘时间戳 {current} 与预期 {expected} 不一致"),
                ));
            }
        }
    }

    let bytes = encode_text(text, encoding, has_bom, eol)?;
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(abs, &bytes)?;
    let mtime_ms = get_mtime_ms(abs);
    Ok(WriteResult {
        mtime_ms,
        size: bytes.len() as u64,
    })
}

pub fn read_file(
    ctx: &ProjectContext,
    rel_path: &str,
    encoding_override: Option<&str>,
    force_text: bool,
) -> AppResult<FileContent> {
    let abs = ctx.resolve_safe_path(rel_path)?;
    read_file_abs(&abs, rel_path, encoding_override, force_text)
}

pub fn read_bytes(
    ctx: &ProjectContext,
    rel_path: &str,
    offset: u64,
    len: usize,
    as_text: bool,
) -> AppResult<FileBytesChunk> {
    let abs = ctx.resolve_safe_path(rel_path)?;
    read_bytes_abs(&abs, offset, len, as_text)
}

pub fn write_file(
    ctx: &ProjectContext,
    rel_path: &str,
    text: &str,
    encoding: &str,
    has_bom: bool,
    eol: &str,
    expected_mtime_ms: Option<u64>,
) -> AppResult<WriteResult> {
    let abs = ctx.resolve_safe_path(rel_path)?;
    write_file_abs(&abs, text, encoding, has_bom, eol, expected_mtime_ms)
}

pub fn create_entry(ctx: &ProjectContext, rel_path: &str, is_dir: bool) -> AppResult<()> {
    let abs = ctx.resolve_safe_path(rel_path)?;
    if abs.exists() {
        return Err(AppError::new(
            "ALREADY_EXISTS",
            format!("目标已存在: {rel_path}"),
        ));
    }
    if is_dir {
        std::fs::create_dir_all(&abs)?;
    } else {
        if let Some(parent) = abs.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&abs, [])?;
    }
    Ok(())
}

pub fn rename_entry(ctx: &ProjectContext, old_rel: &str, new_rel: &str) -> AppResult<()> {
    let old_abs = ctx.resolve_safe_path(old_rel)?;
    let new_abs = ctx.resolve_safe_path(new_rel)?;
    if !old_abs.exists() {
        return Err(AppError::not_found(format!("源文件不存在: {old_rel}")));
    }
    if new_abs.exists() && old_abs != new_abs {
        return Err(AppError::new(
            "ALREADY_EXISTS",
            format!("目标路径已存在: {new_rel}"),
        ));
    }
    if let Some(parent) = new_abs.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::rename(&old_abs, &new_abs)?;
    Ok(())
}

pub fn delete_to_trash(ctx: &ProjectContext, rel_path: &str) -> AppResult<()> {
    let abs = ctx.resolve_safe_path(rel_path)?;
    if !abs.exists() {
        return Err(AppError::not_found(format!("目标不存在: {rel_path}")));
    }
    trash::delete(&abs).map_err(|e| AppError::io("移动到回收站失败", e))?;
    Ok(())
}
