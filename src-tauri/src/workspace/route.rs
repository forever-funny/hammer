use crate::error::{AppError, AppResult};
use crate::project::context::path_to_rel;
use crate::project::kind::detect_project_kind;
use crate::state::AppState;
use crate::workspace::loader::ensure_project_loaded;
use crate::workspace::registry::EntryRef;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// Extensions delegated to specialized external applications (Spec 7.10 #4).
const OFFICE_EXTERNAL_EXTS: &[&str] = &[
    "doc", "docx", "docm", "xls", "xlsx", "xlsm", "ppt", "pptx", "odt", "ods", "odp", "wps", "et",
    "dps", "pdf", "vsd", "vsdx", "mpp", "psd", "ai", "sketch", "fig", "zip", "7z", "rar", "tar",
    "gz", "tgz", "bz2", "xz", "mp3", "mp4", "mov", "avi", "mkv", "wav", "flac",
];

/// Executable extensions that must NEVER be launched via `workspace_open_external` (Spec 7.10 #4).
const EXECUTABLE_EXTS: &[&str] = &[
    "exe", "msi", "bat", "cmd", "com", "scr", "pif", "ps1", "vbs", "vbe", "js", "jse", "wsf",
    "wsh", "msc", "cpl", "lnk", "reg", "jar", "app", "dmg", "pkg", "sh", "run", "appimage",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenResult {
    Project {
        id: String,
    },
    ProjectFile {
        id: String,
        #[serde(rename = "relPath")]
        rel_path: String,
    },
    LooseFile {
        id: String,
    },
    External {
        path: String,
        reason: String, // "office" | "notFound"
    },
}

pub fn is_office_external_ext(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    OFFICE_EXTERNAL_EXTS.contains(&lower.as_str())
}

pub fn is_executable_ext(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    EXECUTABLE_EXTS.contains(&lower.as_str())
}

/// Pure core routing decision for a single path (updates registry/loader when applicable).
pub async fn open_paths(
    app: Option<&AppHandle>,
    state: &AppState,
    raw_paths: Vec<String>,
) -> AppResult<Vec<OpenResult>> {
    let mut results = Vec::with_capacity(raw_paths.len());
    let mut last_activation: Option<EntryRef> = None;

    for raw in raw_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = PathBuf::from(trimmed);
        if !p.exists() {
            results.push(OpenResult::External {
                path: trimmed.to_string(),
                reason: "notFound".to_string(),
            });
            continue;
        }
        let canonical = dunce::canonicalize(&p).unwrap_or(p);

        // 2. Folder -> Project group
        if canonical.is_dir() {
            let git_env = state.git_env.read().clone();
            let detected = detect_project_kind(&canonical, &git_env);
            let (entry, _) = state
                .workspace
                .add_or_find_project(&canonical, detected.kind.as_str())?;
            last_activation = Some(EntryRef::Project(entry.id.clone()));
            results.push(OpenResult::Project { id: entry.id });
            continue;
        }

        // 3. File inside an existing sidebar project (longest root match)
        if canonical.is_file() {
            if let Some(owner) = state.workspace.find_owning_project(&canonical) {
                let ctx = ensure_project_loaded(app, state, &owner.id).await?;
                let rel_path = ctx
                    .to_rel_path(&canonical)
                    .or_else(|| path_to_rel(&ctx.root, &canonical))
                    .unwrap_or_default();
                last_activation = Some(EntryRef::Project(owner.id.clone()));
                results.push(OpenResult::ProjectFile {
                    id: owner.id,
                    rel_path,
                });
                continue;
            }

            // 4. Office / PDF / archive / media -> suggest system default app, do not register
            if is_office_external_ext(&canonical) {
                let canon_str = canonical.to_string_lossy().to_string();
                state.allowed_external_opens.insert(canon_str.clone());
                results.push(OpenResult::External {
                    path: canon_str,
                    reason: "office".to_string(),
                });
                continue;
            }

            // 5. Loose file
            let (entry, _) = state.workspace.add_or_find_file(&canonical)?;
            state.loose_watcher.sync_from_registry(&state.workspace);
            last_activation = Some(EntryRef::File(entry.id.clone()));
            results.push(OpenResult::LooseFile { id: entry.id });
        }
    }

    // 6. Activate the last successfully opened item
    if let Some(active_ref) = last_activation {
        state.workspace.set_active(Some(active_ref.clone()))?;
        if let EntryRef::Project(ref pid) = active_ref {
            let _ = ensure_project_loaded(app, state, pid).await;
        }
    }

    if let Some(app_handle) = app {
        state.emit_workspace_changed(app_handle);
    }

    Ok(results)
}

/// Safely opens a previously routed `external(office)` path in the OS default application.
/// Refuses executables and any path outside the office/media extension list.
pub fn open_external_path(app: &AppHandle, state: &AppState, raw_path: &str) -> AppResult<()> {
    let p = PathBuf::from(raw_path);
    if !p.is_file() {
        return Err(AppError::not_found(format!("文件不存在: {raw_path}")));
    }
    let canon = dunce::canonicalize(&p).unwrap_or(p);
    let canon_str = canon.to_string_lossy().to_string();

    if is_executable_ext(&canon) || !is_office_external_ext(&canon) {
        return Err(AppError::forbidden("不允许用默认程序打开该类型文件"));
    }
    if !state.allowed_external_opens.contains(&canon_str) {
        return Err(AppError::forbidden("该路径未通过打开路由登记"));
    }

    app.opener()
        .open_path(canon_str, None::<&str>)
        .map_err(|e| AppError::io("无法使用系统默认程序打开文件", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::GitEnv;
    use tempfile::TempDir;

    #[tokio::test]
    async fn routes_folders_project_files_office_and_loose_files() {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        let root = dunce::canonicalize(work.path()).unwrap();

        let proj_dir = root.join("proj");
        let nested_proj = proj_dir.join("subproj");
        std::fs::create_dir_all(&nested_proj).unwrap();
        let file_in_nested = nested_proj.join("hello.ts");
        std::fs::write(&file_in_nested, "export const x = 1;").unwrap();

        let loose_txt = root.join("notes.txt");
        let office_doc = root.join("report.docx");
        let exe_file = root.join("tool.exe");
        std::fs::write(&loose_txt, "hello").unwrap();
        std::fs::write(&office_doc, [0u8; 8]).unwrap();
        std::fs::write(&exe_file, [0u8; 8]).unwrap();

        let state = AppState::new(data.path().to_path_buf());
        *state.git_env.write() = GitEnv::unavailable();

        // Open both outer and nested folders
        let res = open_paths(
            None,
            &state,
            vec![
                proj_dir.to_string_lossy().to_string(),
                nested_proj.to_string_lossy().to_string(),
            ],
        )
        .await
        .unwrap();
        assert_eq!(res.len(), 2);
        let nested_id = match &res[1] {
            OpenResult::Project { id } => id.clone(),
            _ => panic!("expected project"),
        };

        // File inside nested_proj should match longest-prefix project (nested_proj)
        let res_file = open_paths(
            None,
            &state,
            vec![file_in_nested.to_string_lossy().to_string()],
        )
        .await
        .unwrap();
        assert_eq!(
            res_file[0],
            OpenResult::ProjectFile {
                id: nested_id,
                rel_path: "hello.ts".to_string()
            }
        );

        // Office file should return External("office") and NOT enter loose files
        let res_office = open_paths(None, &state, vec![office_doc.to_string_lossy().to_string()])
            .await
            .unwrap();
        assert!(matches!(
            &res_office[0],
            OpenResult::External { reason, .. } if reason == "office"
        ));
        assert!(state.workspace.list_files().is_empty());

        // Loose text file should enter loose files
        let res_loose = open_paths(None, &state, vec![loose_txt.to_string_lossy().to_string()])
            .await
            .unwrap();
        assert!(matches!(&res_loose[0], OpenResult::LooseFile { .. }));
        assert_eq!(state.workspace.list_files().len(), 1);

        // Nonexistent path returns External("notFound")
        let res_missing = open_paths(
            None,
            &state,
            vec![root
                .join("does-not-exist.txt")
                .to_string_lossy()
                .to_string()],
        )
        .await
        .unwrap();
        assert!(matches!(
            &res_missing[0],
            OpenResult::External { reason, .. } if reason == "notFound"
        ));

        // Executable is recognized as executable
        assert!(is_executable_ext(&exe_file));
        assert!(!is_office_external_ext(&exe_file));
    }
}
