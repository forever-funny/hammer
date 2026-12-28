use crate::error::{AppError, AppResult};
use crate::fs::encoding::decode_bytes;
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::partial::{stage_partial_file_into_temp_index, PartialFileSpec};
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::git::status::{refresh_status_and_emit, StatusEntry};
use crate::project::context::ProjectContext;
use crate::settings::push_commit_message;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileContent {
    pub rev: String,
    pub rel_path: String,
    pub exists: bool,
    pub text: String,
    pub encoding: String,
    pub eol: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFileSpec {
    pub path: String,
    pub orig_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitRequest {
    pub message: String,
    pub amend: bool,
    pub files: Vec<CommitFileSpec>,
    /// Files that belonged to the previous HEAD commit which the user explicitly unchecked during amend.
    #[serde(default)]
    pub unchecked_amend_files: Vec<String>,
    /// Files with partial hunk/line selections (Spec 7.2 & F-CMT-18).
    #[serde(default)]
    pub partial_files: Vec<PartialFileSpec>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub sha: String,
    pub subject: String,
    pub file_count: usize,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmendInfo {
    pub message: String,
    pub files: Vec<StatusEntry>,
}

pub async fn get_git_file_content(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    rev: &str,
    rel_path: &str,
) -> AppResult<GitFileContent> {
    let spec = if rev == "INDEX" {
        format!(":{rel_path}")
    } else {
        format!("{rev}:{rel_path}")
    };

    let access_root = ctx.access_root();
    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["show", &spec],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    if out.exit_code != 0 {
        return Ok(GitFileContent {
            rev: rev.to_string(),
            rel_path: rel_path.to_string(),
            exists: false,
            text: String::new(),
            encoding: "UTF-8".to_string(),
            eol: "LF".to_string(),
        });
    }

    let decoded = decode_bytes(&out.stdout, None)?;
    Ok(GitFileContent {
        rev: rev.to_string(),
        rel_path: rel_path.to_string(),
        exists: true,
        text: decoded.text,
        encoding: decoded.encoding,
        eol: decoded.eol,
    })
}

pub async fn get_amend_info(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
) -> AppResult<AmendInfo> {
    let access_root = ctx.access_root();
    let msg_out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["log", "-1", "--format=%B", "HEAD"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "无法读取上一次提交信息（仓库可能尚无提交）",
    )
    .await?;
    let message = msg_out
        .stdout_str()
        .trim_end_matches(['\r', '\n'])
        .to_string();

    let files_out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "--root",
            "-z",
            "-M",
            "HEAD",
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "读取上一次提交文件列表失败",
    )
    .await?;

    let files = parse_name_status_z(&files_out.stdout);
    Ok(AmendInfo { message, files })
}

pub fn parse_name_status_z(raw: &[u8]) -> Vec<StatusEntry> {
    let parts: Vec<&[u8]> = raw.split(|&b| b == 0).collect();
    let mut entries = Vec::new();
    let mut i = 0usize;
    while i < parts.len() {
        let code = String::from_utf8_lossy(parts[i]);
        i += 1;
        if code.is_empty() {
            continue;
        }
        let first = code.chars().next().unwrap_or('M');
        if first == 'R' || first == 'C' {
            if i + 1 < parts.len() {
                let orig = String::from_utf8_lossy(parts[i]).into_owned();
                let new_p = String::from_utf8_lossy(parts[i + 1]).into_owned();
                i += 2;
                entries.push(StatusEntry {
                    path: new_p,
                    orig_path: Some(orig),
                    status: if first == 'C' { "copied" } else { "renamed" }.to_string(),
                    index_code: first.to_string(),
                    worktree_code: ".".to_string(),
                    is_untracked: false,
                    is_staged: true,
                });
            }
        } else if i < parts.len() {
            let p = String::from_utf8_lossy(parts[i]).into_owned();
            i += 1;
            let status = match first {
                'A' => "added",
                'D' => "deleted",
                'T' => "typechanged",
                _ => "modified",
            };
            entries.push(StatusEntry {
                path: p,
                orig_path: None,
                status: status.to_string(),
                index_code: first.to_string(),
                worktree_code: ".".to_string(),
                is_untracked: false,
                is_staged: true,
            });
        }
    }
    entries
}

/// Commits strictly the selected files (IDEA non-staging checkbox semantics, D12)
/// using an isolated temporary `GIT_INDEX_FILE` so externally `git add`ed unchecked files
/// are NEVER accidentally committed and hook failures leave the real index untouched.
pub async fn commit_selected(
    app: Option<&AppHandle>,
    data_dir: Option<&Path>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    req: CommitRequest,
) -> AppResult<CommitResult> {
    if req.message.trim().is_empty() {
        return Err(AppError::new("EMPTY_COMMIT_MESSAGE", "提交信息不能为空"));
    }
    if req.files.is_empty() && req.partial_files.is_empty() && !req.amend {
        return Err(AppError::new(
            "NO_FILES_SELECTED",
            "请至少勾选一个要提交的文件或代码行",
        ));
    }

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let pid = Some(ctx.id.as_str());
    let access_root = ctx.access_root();

    let has_head = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--verify", "HEAD"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?
    .exit_code
        == 0;

    let has_head_parent = if req.amend && has_head {
        run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["rev-parse", "--verify", "HEAD~1"],
            GitRunOptions {
                read_only: true,
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?
        .exit_code
            == 0
    } else {
        false
    };

    // Create temp directory for isolated index & commit message file
    let temp_dir = std::env::temp_dir().join(format!("hammer-commit-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir)?;
    let _cleanup = TempDirGuard(temp_dir.clone());

    let temp_index = temp_dir.join("index");
    let msg_file = temp_dir.join("COMMIT_MSG");
    std::fs::write(&msg_file, req.message.as_bytes())?;

    let index_env = vec![(
        "GIT_INDEX_FILE".to_string(),
        temp_index.to_string_lossy().to_string(),
    )];

    // 1. Initialize temporary index from HEAD (for both normal and amend) or empty tree (unborn)
    if has_head {
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["read-tree", "HEAD"],
            GitRunOptions {
                env: index_env.clone(),
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
            "初始化临时索引失败",
        )
        .await?;
    }

    // 2. If amending and user unchecked files from previous commit, revert them in temp index to HEAD~1 (or remove)
    if req.amend && !req.unchecked_amend_files.is_empty() {
        for path in &req.unchecked_amend_files {
            if has_head_parent {
                // Check if file existed in HEAD~1
                let existed = run_git(
                    app,
                    pid,
                    git_exe,
                    &access_root,
                    &["cat-file", "-e", &format!("HEAD~1:{path}")],
                    GitRunOptions {
                        read_only: true,
                        emit_console: false,
                        ..Default::default()
                    },
                )
                .await?
                .exit_code
                    == 0;
                if existed {
                    run_git_checked(
                        app,
                        pid,
                        git_exe,
                        &access_root,
                        &["reset", "-q", "HEAD~1", "--", path],
                        GitRunOptions {
                            env: index_env.clone(),
                            force_c_locale: true,
                            emit_console: false,
                            ..Default::default()
                        },
                        "调整修正提交文件失败",
                    )
                    .await?;
                } else {
                    let _ = run_git(
                        app,
                        pid,
                        git_exe,
                        &access_root,
                        &["rm", "--cached", "-q", "--ignore-unmatch", "--", path],
                        GitRunOptions {
                            env: index_env.clone(),
                            force_c_locale: true,
                            emit_console: false,
                            ..Default::default()
                        },
                    )
                    .await;
                }
            } else {
                let _ = run_git(
                    app,
                    pid,
                    git_exe,
                    &access_root,
                    &["rm", "--cached", "-q", "--ignore-unmatch", "--", path],
                    GitRunOptions {
                        env: index_env.clone(),
                        force_c_locale: true,
                        emit_console: false,
                        ..Default::default()
                    },
                )
                .await;
            }
        }
    }

    // 3. Apply strictly the checked files from working tree into the temporary index
    let mut paths_to_add: Vec<String> = Vec::new();
    let mut paths_to_remove: Vec<String> = Vec::new();
    let mut all_touched_paths: HashSet<String> = HashSet::new();

    for spec in &req.files {
        if let Some(orig) = &spec.orig_path {
            if orig != &spec.path {
                paths_to_remove.push(orig.clone());
                all_touched_paths.insert(orig.clone());
            }
        }
        all_touched_paths.insert(spec.path.clone());
        let abs = ctx.resolve_safe_path(&spec.path)?;
        if abs.exists() {
            paths_to_add.push(spec.path.clone());
        } else {
            paths_to_remove.push(spec.path.clone());
        }
    }

    if !paths_to_remove.is_empty() {
        let mut args = vec!["update-index", "--force-remove", "--"];
        let refs: Vec<&str> = paths_to_remove.iter().map(String::as_str).collect();
        args.extend(refs);
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &args,
            GitRunOptions {
                env: index_env.clone(),
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
            "更新待删除文件索引失败",
        )
        .await?;
    }

    if !paths_to_add.is_empty() {
        let pathspec_file = temp_dir.join("add_paths.nul");
        let mut buf = Vec::new();
        for p in &paths_to_add {
            buf.extend_from_slice(p.as_bytes());
            buf.push(0);
        }
        std::fs::write(&pathspec_file, buf)?;
        let ps_arg = format!("--pathspec-from-file={}", pathspec_file.to_string_lossy());
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["add", "-f", "--pathspec-file-nul", &ps_arg],
            GitRunOptions {
                env: index_env.clone(),
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
            "更新待提交文件索引失败",
        )
        .await?;
    }

    // 3b. Apply partial hunk/line files into temporary index (Spec 7.2)
    let partial_base_rev = if req.amend {
        if has_head_parent {
            Some("HEAD~1")
        } else {
            None
        }
    } else if has_head {
        Some("HEAD")
    } else {
        None
    };
    for pspec in &req.partial_files {
        if let Some(orig) = &pspec.orig_path {
            all_touched_paths.insert(orig.clone());
        }
        all_touched_paths.insert(pspec.path.clone());
        stage_partial_file_into_temp_index(app, ctx, git_exe, partial_base_rev, &index_env, pspec)
            .await?;
    }

    // 4. Execute `git commit` with temporary index (all git hooks run normally against exact snapshot)
    let msg_path_str = msg_file.to_string_lossy().to_string();
    let mut commit_args = vec!["commit", "-F", &msg_path_str];
    if req.amend {
        commit_args.push("--amend");
    }

    let commit_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &commit_args,
        GitRunOptions {
            env: index_env,
            emit_console: true,
            ..Default::default()
        },
        "提交失败",
    )
    .await?;

    // 5. Sync REAL index ONLY for paths included in this commit so real `git status` is clean for them
    //    while preserving any unchecked files (and leaving working tree untouched).
    if !all_touched_paths.is_empty() {
        let sync_file = temp_dir.join("sync_paths.nul");
        let mut buf = Vec::new();
        for p in &all_touched_paths {
            buf.extend_from_slice(p.as_bytes());
            buf.push(0);
        }
        std::fs::write(&sync_file, buf)?;
        let ps_arg = format!("--pathspec-from-file={}", sync_file.to_string_lossy());
        let _ = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["reset", "-q", "HEAD", "--pathspec-file-nul", &ps_arg],
            GitRunOptions {
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await;
    }

    // Query resulting commit SHA
    let sha_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--short", "HEAD"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "获取新提交哈希失败",
    )
    .await?;
    let sha = sha_out.stdout_str().trim().to_string();
    let subject = req.message.lines().next().unwrap_or("").trim().to_string();

    if let Some(dir) = data_dir {
        let _ = push_commit_message(dir, &req.message);
    }

    ctx.invalidate_log_cache();
    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
        let _ = app_handle.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
    }

    Ok(CommitResult {
        sha,
        subject,
        file_count: req.files.len() + req.partial_files.len(),
        output: commit_out.combined_output(),
    })
}

pub async fn rollback_files(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    rel_paths: Vec<String>,
    delete_untracked: bool,
) -> AppResult<()> {
    if rel_paths.is_empty() {
        return Ok(());
    }
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let pid = Some(ctx.id.as_str());
    let access_root = ctx.access_root();

    let status_snap = ctx.status_cache.read().clone();
    let untracked_set: HashSet<String> = status_snap
        .as_ref()
        .map(|s| {
            s.entries
                .iter()
                .filter(|e| e.is_untracked)
                .map(|e| e.path.clone())
                .collect()
        })
        .unwrap_or_default();

    let mut tracked_paths = Vec::new();
    let mut untracked_paths = Vec::new();
    for p in rel_paths {
        if untracked_set.contains(&p) {
            untracked_paths.push(p);
        } else {
            tracked_paths.push(p);
        }
    }

    if !tracked_paths.is_empty() {
        let has_head = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["rev-parse", "--verify", "HEAD"],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?
        .exit_code
            == 0;

        if has_head {
            let mut existed_in_head = Vec::new();
            let mut only_staged_new = Vec::new();
            for p in &tracked_paths {
                let in_head = run_git(
                    app,
                    pid,
                    git_exe,
                    &access_root,
                    &["cat-file", "-e", &format!("HEAD:{p}")],
                    GitRunOptions {
                        read_only: true,
                        emit_console: false,
                        ..Default::default()
                    },
                )
                .await?
                .exit_code
                    == 0;
                if in_head {
                    existed_in_head.push(p.clone());
                } else {
                    only_staged_new.push(p.clone());
                }
            }

            if !existed_in_head.is_empty() {
                let mut args = vec!["restore", "--source=HEAD", "--staged", "--worktree", "--"];
                let refs: Vec<&str> = existed_in_head.iter().map(String::as_str).collect();
                args.extend(refs);
                run_git_checked(
                    app,
                    pid,
                    git_exe,
                    &access_root,
                    &args,
                    GitRunOptions {
                        emit_console: true,
                        ..Default::default()
                    },
                    "回滚文件失败",
                )
                .await?;
            }

            if !only_staged_new.is_empty() {
                let mut args = vec!["rm", "--cached", "-f", "--"];
                let refs: Vec<&str> = only_staged_new.iter().map(String::as_str).collect();
                args.extend(refs);
                run_git_checked(
                    app,
                    pid,
                    git_exe,
                    &access_root,
                    &args,
                    GitRunOptions {
                        emit_console: true,
                        ..Default::default()
                    },
                    "撤销新增文件暂存失败",
                )
                .await?;
                if delete_untracked {
                    for p in &only_staged_new {
                        if let Ok(abs) = ctx.resolve_safe_path(p) {
                            if abs.exists() {
                                let _ = trash::delete(&abs);
                            }
                        }
                    }
                }
            }
        } else {
            let mut args = vec!["rm", "--cached", "-f", "--"];
            let refs: Vec<&str> = tracked_paths.iter().map(String::as_str).collect();
            args.extend(refs);
            let _ = run_git(
                app,
                pid,
                git_exe,
                &access_root,
                &args,
                GitRunOptions {
                    emit_console: true,
                    ..Default::default()
                },
            )
            .await;
        }
    }

    if delete_untracked {
        for p in untracked_paths {
            let abs = ctx.resolve_safe_path(&p)?;
            if abs.exists() {
                trash::delete(&abs).map_err(|e| AppError::io("删除未跟踪文件失败", e))?;
            }
        }
    }

    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
    }
    Ok(())
}

pub async fn add_files(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    rel_paths: Vec<String>,
) -> AppResult<()> {
    if rel_paths.is_empty() {
        return Ok(());
    }
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let mut args = vec!["add", "--"];
    let refs: Vec<&str> = rel_paths.iter().map(String::as_str).collect();
    args.extend(refs);
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &args,
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "添加到版本控制失败",
    )
    .await?;
    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
    }
    Ok(())
}

pub async fn add_to_gitignore(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    rel_paths: Vec<String>,
) -> AppResult<()> {
    let gi_path = ctx.access_root().join(".gitignore");
    let mut content = if gi_path.exists() {
        std::fs::read_to_string(&gi_path)?
    } else {
        String::new()
    };
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    for p in rel_paths {
        let clean = p.replace('\\', "/");
        if !content.lines().any(|l| l.trim() == clean) {
            content.push_str(&clean);
            content.push('\n');
        }
    }
    std::fs::write(&gi_path, content)?;
    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
    }
    Ok(())
}

struct TempDirGuard(std::path::PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::status::get_status;
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use tempfile::TempDir;

    async fn setup_repo() -> (TempDir, Arc<ProjectContext>) {
        let dir = TempDir::new().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let git_env = detect_git_env(None).await;
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["init", "-b", "main"],
            GitRunOptions::default(),
            "init",
        )
        .await
        .unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["config", "user.name", "Tester"],
            GitRunOptions::default(),
            "cfg",
        )
        .await
        .unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["config", "user.email", "tester@example.com"],
            GitRunOptions::default(),
            "cfg",
        )
        .await
        .unwrap();
        let det = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test".to_string(),
            root,
            det,
            Arc::new(tokio::sync::Mutex::new(())),
        ));
        (dir, ctx)
    }

    #[tokio::test]
    async fn partial_file_commit_never_commits_unchecked_externally_staged_file() {
        let (_tmp, ctx) = setup_repo().await;
        std::fs::write(ctx.root.join("a.txt"), "v1\n").unwrap();
        std::fs::write(ctx.root.join("b.txt"), "v1\n").unwrap();

        // First commit (unborn HEAD)
        let res = commit_selected(
            None,
            None,
            &ctx,
            "git",
            CommitRequest {
                message: "init".to_string(),
                amend: false,
                files: vec![
                    CommitFileSpec {
                        path: "a.txt".into(),
                        orig_path: None,
                    },
                    CommitFileSpec {
                        path: "b.txt".into(),
                        orig_path: None,
                    },
                ],
                unchecked_amend_files: vec![],
                partial_files: vec![],
            },
        )
        .await
        .unwrap();
        assert!(!res.sha.is_empty());

        // Modify both a.txt and b.txt, AND externally `git add b.txt`
        std::fs::write(ctx.root.join("a.txt"), "v2\n").unwrap();
        std::fs::write(ctx.root.join("b.txt"), "v2\n").unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &ctx.root,
            &["add", "b.txt"],
            GitRunOptions::default(),
            "add",
        )
        .await
        .unwrap();

        // Commit ONLY a.txt via Hammer
        commit_selected(
            None,
            None,
            &ctx,
            "git",
            CommitRequest {
                message: "only a".to_string(),
                amend: false,
                files: vec![CommitFileSpec {
                    path: "a.txt".into(),
                    orig_path: None,
                }],
                unchecked_amend_files: vec![],
                partial_files: vec![],
            },
        )
        .await
        .unwrap();

        // Verify HEAD commit contains ONLY a.txt and NOT b.txt
        let stat = run_git_checked(
            None,
            None,
            "git",
            &ctx.root,
            &["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
            GitRunOptions::default(),
            "stat",
        )
        .await
        .unwrap();
        assert_eq!(stat.stdout_str().trim(), "a.txt");

        // Verify b.txt is still modified in status and a.txt is clean
        let snap = get_status(None, &ctx, "git").await.unwrap();
        assert_eq!(snap.entries.len(), 1);
        assert_eq!(snap.entries[0].path, "b.txt");
    }

    #[tokio::test]
    async fn amend_and_rollback_work_cleanly() {
        let (_tmp, ctx) = setup_repo().await;
        std::fs::write(ctx.root.join("中文.txt"), "hello\n").unwrap();
        commit_selected(
            None,
            None,
            &ctx,
            "git",
            CommitRequest {
                message: "first".into(),
                amend: false,
                files: vec![CommitFileSpec {
                    path: "中文.txt".into(),
                    orig_path: None,
                }],
                unchecked_amend_files: vec![],
                partial_files: vec![],
            },
        )
        .await
        .unwrap();

        std::fs::write(ctx.root.join("中文.txt"), "modified\n").unwrap();
        let amend = get_amend_info(None, &ctx, "git").await.unwrap();
        assert_eq!(amend.message, "first");
        assert_eq!(amend.files[0].path, "中文.txt");

        // Rollback should restore "hello\n" (normalize CRLF under Windows core.autocrlf)
        let _ = get_status(None, &ctx, "git").await.unwrap();
        rollback_files(None, &ctx, "git", vec!["中文.txt".into()], false)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(ctx.root.join("中文.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "hello\n"
        );
    }
}
