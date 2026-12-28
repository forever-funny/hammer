use crate::error::AppResult;
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::branch::GitOpResult;
use crate::git::commit::parse_name_status_z;
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::git::status::{refresh_status_and_emit, StatusEntry};
use crate::project::context::ProjectContext;
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashItem {
    pub reference: String, // e.g. "stash@{0}"
    pub sha: String,
    pub short_sha: String,
    pub message: String,
    pub timestamp: i64,
}

async fn emit_after_stash(app: Option<&AppHandle>, ctx: &Arc<ProjectContext>) {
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
}

pub async fn list_stashes(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
) -> AppResult<Vec<StashItem>> {
    let access_root = ctx.access_root();
    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "stash",
            "list",
            "-z",
            "--format=%gd%x1f%H%x1f%h%x1f%gs%x1f%at",
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let mut list = Vec::new();
    if out.exit_code == 0 {
        for rec in out.stdout.split(|&b| b == 0) {
            if rec.is_empty() {
                continue;
            }
            let text = String::from_utf8_lossy(rec);
            let cols: Vec<&str> = text.split('\x1f').collect();
            if cols.len() >= 5 {
                list.push(StashItem {
                    reference: cols[0].trim().to_string(),
                    sha: cols[1].trim().to_string(),
                    short_sha: cols[2].trim().to_string(),
                    message: cols[3].to_string(),
                    timestamp: cols[4].trim().parse().unwrap_or(0),
                });
            }
        }
    }
    Ok(list)
}

pub async fn stash_files(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    stash_ref: &str,
) -> AppResult<Vec<StatusEntry>> {
    let access_root = ctx.access_root();
    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "stash",
            "show",
            "--include-untracked",
            "--name-status",
            "-z",
            stash_ref,
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    if out.exit_code == 0 {
        return Ok(parse_name_status_z(&out.stdout));
    }

    // Fallback without --include-untracked if stash has no 3rd parent
    let out2 = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["stash", "show", "--name-status", "-z", stash_ref],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "读取储藏文件列表失败",
    )
    .await?;
    Ok(parse_name_status_z(&out2.stdout))
}

pub async fn stash_push(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    message: Option<&str>,
    include_untracked: bool,
    keep_index: bool,
) -> AppResult<String> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    let mut args: Vec<&str> = vec!["stash", "push"];
    if include_untracked {
        args.push("-u");
    }
    if keep_index {
        args.push("--keep-index");
    }
    let msg_trimmed = message.map(str::trim).filter(|m| !m.is_empty());
    if let Some(m) = msg_trimmed {
        args.push("-m");
        args.push(m);
    }

    let out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &args,
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "创建储藏失败",
    )
    .await?;

    emit_after_stash(app, ctx).await;
    Ok(out.combined_output())
}

pub async fn stash_apply_or_pop(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    stash_ref: &str,
    pop: bool,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let sub = if pop { "pop" } else { "apply" };

    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["stash", sub, stash_ref],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            ..Default::default()
        },
    )
    .await?;

    emit_after_stash(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: if pop {
                format!("已弹出并应用储藏 {stash_ref}")
            } else {
                format!("已应用储藏 {stash_ref}")
            },
            output: combined,
        });
    }
    let low = combined.to_ascii_lowercase();
    if low.contains("conflict") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: format!("应用储藏 {stash_ref} 时发生冲突，请解决冲突"),
            output: combined,
        });
    }
    Err(crate::error::AppError::git("应用储藏失败", combined))
}

pub async fn stash_drop(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    stash_ref: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["stash", "drop", stash_ref],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "删除储藏失败",
    )
    .await?;
    emit_after_stash(app, ctx).await;
    Ok(())
}

pub async fn stash_branch(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    branch_name: &str,
    stash_ref: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["stash", "branch", branch_name.trim(), stash_ref],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "从储藏创建分支失败",
    )
    .await?;
    emit_after_stash(app, ctx).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use tempfile::TempDir;

    #[tokio::test]
    async fn stash_push_list_files_pop_and_drop() {
        let dir = TempDir::new().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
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
            &["config", "user.email", "t@e.com"],
            GitRunOptions::default(),
            "cfg",
        )
        .await
        .unwrap();
        std::fs::write(root.join("a.txt"), "v1\n").unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["add", "."],
            GitRunOptions::default(),
            "add",
        )
        .await
        .unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["commit", "-m", "init"],
            GitRunOptions::default(),
            "c1",
        )
        .await
        .unwrap();

        std::fs::write(root.join("a.txt"), "v2\n").unwrap();
        std::fs::write(root.join("untracked.txt"), "u\n").unwrap();

        let git_env = detect_git_env(None).await;
        let detected = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test-stash".to_string(),
            root.clone(),
            detected,
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        stash_push(None, &ctx, "git", Some("wip work"), true, false)
            .await
            .unwrap();
        let list = list_stashes(None, &ctx, "git").await.unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].message.contains("wip work"));

        let files = stash_files(None, &ctx, "git", &list[0].reference)
            .await
            .unwrap();
        assert!(!files.is_empty());

        let pop_res = stash_apply_or_pop(None, &ctx, "git", &list[0].reference, true)
            .await
            .unwrap();
        assert!(pop_res.ok);
        assert_eq!(
            std::fs::read_to_string(root.join("a.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "v2\n"
        );
    }
}
