use crate::error::AppResult;
use crate::workspace::registry::Scope;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub text: String,
    pub encoding: String,
    pub has_bom: bool,
    pub eol: String,
    pub base_mtime_ms: u64,
    pub updated_at_ms: u64,
}

fn draft_key(scope: &Scope, rel_path: &str) -> String {
    let mut hasher = Sha256::new();
    match scope {
        Scope::Project(pid) => {
            hasher.update(b"project:");
            hasher.update(pid.as_bytes());
            hasher.update(b":");
            let clean = rel_path.replace('\\', "/");
            #[cfg(windows)]
            hasher.update(clean.to_ascii_lowercase().as_bytes());
            #[cfg(not(windows))]
            hasher.update(clean.as_bytes());
        }
        Scope::File(fid) => {
            hasher.update(b"file:");
            hasher.update(fid.as_bytes());
        }
    }
    hex::encode(&hasher.finalize()[..16])
}

fn sanitize_dir_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

fn project_drafts_dir(data_dir: &Path, project_id: &str) -> PathBuf {
    data_dir
        .join("drafts")
        .join("projects")
        .join(sanitize_dir_segment(project_id))
}

fn draft_file_path(data_dir: &Path, scope: &Scope, rel_path: &str) -> PathBuf {
    let key = draft_key(scope, rel_path);
    match scope {
        Scope::Project(pid) => project_drafts_dir(data_dir, pid).join(format!("{key}.json")),
        Scope::File(_) => data_dir
            .join("drafts")
            .join("files")
            .join(format!("{key}.json")),
    }
}

pub fn save_draft(
    data_dir: &Path,
    scope: &Scope,
    rel_path: &str,
    entry: &DraftEntry,
) -> AppResult<()> {
    let target = draft_file_path(data_dir, scope, rel_path);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_vec(entry)?;
    let tmp = target.with_extension(format!("json.tmp.{}", uuid::Uuid::new_v4().simple()));
    if let Err(err) = std::fs::write(&tmp, &json) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    if std::fs::rename(&tmp, &target).is_err() {
        // Fallback for Windows when target already exists or is briefly locked.
        // Always remove the temp file even if the fallback write fails (e.g. disk full).
        let write_res = std::fs::write(&target, &json);
        let _ = std::fs::remove_file(&tmp);
        write_res?;
    }
    Ok(())
}

pub fn load_draft(data_dir: &Path, scope: &Scope, rel_path: &str) -> AppResult<Option<DraftEntry>> {
    let target = draft_file_path(data_dir, scope, rel_path);
    if !target.is_file() {
        return Ok(None);
    }
    let bytes = std::fs::read(&target)?;
    match serde_json::from_slice::<DraftEntry>(&bytes) {
        Ok(entry) => Ok(Some(entry)),
        Err(err) => {
            tracing::warn!("Corrupted draft file {:?}, ignoring: {err}", target);
            Ok(None)
        }
    }
}

pub fn delete_draft(data_dir: &Path, scope: &Scope, rel_path: &str) -> AppResult<()> {
    let target = draft_file_path(data_dir, scope, rel_path);
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    Ok(())
}

/// Removes all persisted unsaved drafts belonging to a removed project.
pub fn delete_project_drafts(data_dir: &Path, project_id: &str) {
    let dir = project_drafts_dir(data_dir, project_id);
    if dir.is_dir() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn roundtrip_save_load_and_delete_draft() {
        let dir = TempDir::new().unwrap();
        let scope = Scope::Project("p1".to_string());
        let rel = "notes/todo.txt";

        assert!(load_draft(dir.path(), &scope, rel).unwrap().is_none());

        let entry = DraftEntry {
            text: "未保存的草稿内容\n第二行".to_string(),
            encoding: "UTF-8".to_string(),
            has_bom: false,
            eol: "LF".to_string(),
            base_mtime_ms: 1700000000000,
            updated_at_ms: 1700000005000,
        };
        save_draft(dir.path(), &scope, rel, &entry).unwrap();

        let loaded = load_draft(dir.path(), &scope, rel).unwrap().unwrap();
        assert_eq!(loaded, entry);

        // Overwrite existing draft atomically
        let updated = DraftEntry {
            text: "再次修改后的草稿".to_string(),
            ..entry
        };
        save_draft(dir.path(), &scope, rel, &updated).unwrap();
        assert_eq!(
            load_draft(dir.path(), &scope, rel).unwrap().unwrap(),
            updated
        );

        delete_draft(dir.path(), &scope, rel).unwrap();
        assert!(load_draft(dir.path(), &scope, rel).unwrap().is_none());
    }
}
