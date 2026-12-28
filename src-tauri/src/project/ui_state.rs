use crate::error::AppResult;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Computes a stable 16-hex-character identifier for a canonical path.
/// On Windows, paths are lowercased before hashing so casing differences normalize identically.
pub fn path_id(canonical: &Path) -> String {
    let mut hasher = Sha256::new();
    let s = canonical.to_string_lossy();
    #[cfg(windows)]
    hasher.update(s.to_lowercase().as_bytes());
    #[cfg(not(windows))]
    hasher.update(s.as_bytes());
    let digest = hasher.finalize();
    hex::encode(&digest[..8])
}

fn project_ui_file(data_dir: &Path, project_id: &str) -> PathBuf {
    data_dir.join("projects").join(project_id).join("ui.json")
}

pub fn load_project_ui(data_dir: &Path, project_id: &str) -> Value {
    let p = project_ui_file(data_dir, project_id);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(val) = serde_json::from_str::<Value>(&text) {
            return val;
        }
    }
    serde_json::json!({})
}

pub fn save_project_ui(data_dir: &Path, project_id: &str, state: &Value) -> AppResult<()> {
    let p = project_ui_file(data_dir, project_id);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(p, serde_json::to_string_pretty(state)?)?;
    Ok(())
}

fn loose_ui_file(data_dir: &Path, file_id: &str) -> PathBuf {
    data_dir.join("files").join(format!("{file_id}.json"))
}

pub fn load_loose_ui(data_dir: &Path, file_id: &str) -> Value {
    let p = loose_ui_file(data_dir, file_id);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(val) = serde_json::from_str::<Value>(&text) {
            return val;
        }
    }
    serde_json::json!({})
}

pub fn save_loose_ui(data_dir: &Path, file_id: &str, state: &Value) -> AppResult<()> {
    let p = loose_ui_file(data_dir, file_id);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(p, serde_json::to_string_pretty(state)?)?;
    Ok(())
}

pub fn delete_loose_ui(data_dir: &Path, file_id: &str) {
    let p = loose_ui_file(data_dir, file_id);
    if p.exists() {
        let _ = std::fs::remove_file(p);
    }
}

pub fn delete_project_ui(data_dir: &Path, project_id: &str) {
    let dir = data_dir.join("projects").join(project_id);
    if dir.is_dir() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}
