use crate::error::{AppError, AppResult};
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::gitenv::supports_init_dash_b;
use crate::project::context::ProjectContext;
use crate::state::AppState;
use crate::workspace::loader::recheck_project_kind;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

/// Queries `git config --get init.defaultBranch`, falling back to `"main"` (Spec 4.11 & 6.7).
pub async fn get_default_init_branch(git_exe: &str) -> String {
    if git_exe.trim().is_empty() {
        return "main".to_string();
    }
    let cwd = std::env::temp_dir();
    let res = run_git(
        None,
        None,
        git_exe,
        &cwd,
        &["config", "--get", "init.defaultBranch"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            timeout_secs: Some(3),
            emit_console: false,
            ..Default::default()
        },
    )
    .await;

    if let Ok(out) = res {
        if out.exit_code == 0 {
            let trimmed = out.stdout_str().trim().to_string();
            if !trimmed.is_empty() {
                return trimmed;
            }
        }
    }
    "main".to_string()
}

/// Initializes a Git repository in `ctx.root` with `initial_branch` (Spec 4.11 & 6.7).
/// Supports Git 2.26–2.27 (where `git init -b` is unavailable) via `git init` + `git symbolic-ref`.
pub async fn init_repo_at(
    app: Option<&AppHandle>,
    state: Option<&AppState>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    git_version: Option<&str>,
    initial_branch: &str,
) -> AppResult<()> {
    if git_exe.trim().is_empty() {
        return Err(AppError::git_unavailable());
    }
    let branch = initial_branch.trim();
    let branch = if branch.is_empty() { "main" } else { branch };

    // Basic branch name sanity check via git check-ref-format
    let check_ref = format!("refs/heads/{branch}");
    let valid_out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &ctx.root,
        &["check-ref-format", &check_ref],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    if valid_out.exit_code != 0 {
        return Err(AppError::new(
            "INVALID_BRANCH_NAME",
            format!("无效的初始分支名: {branch}"),
        ));
    }

    let lock = ctx.git_lock_arc();
    let _guard = lock.lock().await;

    if supports_init_dash_b(git_version) {
        run_git_checked(
            app,
            Some(&ctx.id),
            git_exe,
            &ctx.root,
            &["init", "-b", branch],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "初始化 Git 仓库失败",
        )
        .await?;
    } else {
        run_git_checked(
            app,
            Some(&ctx.id),
            git_exe,
            &ctx.root,
            &["init"],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "初始化 Git 仓库失败",
        )
        .await?;
        let head_ref = format!("refs/heads/{branch}");
        run_git_checked(
            app,
            Some(&ctx.id),
            git_exe,
            &ctx.root,
            &["symbolic-ref", "HEAD", &head_ref],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "设置初始分支名失败",
        )
        .await?;
    }

    drop(_guard);

    if let (Some(app_handle), Some(app_state)) = (app, state) {
        let _ = recheck_project_kind(app_handle, app_state, ctx).await;
        let _ = app_handle.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::detect_git_env;
    use crate::project::kind::{detect_project_kind, DetectedProjectKind, ProjectKind};
    use tempfile::TempDir;

    #[tokio::test]
    async fn init_repo_creates_git_repo_with_custom_initial_branch() {
        let env = detect_git_env(None).await;
        assert!(env.available);
        let git_exe = env.path.as_deref().unwrap();

        let dir = TempDir::new().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let ctx = Arc::new(ProjectContext::new(
            "test-init".to_string(),
            root.clone(),
            DetectedProjectKind::folder(&root),
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        init_repo_at(None, None, &ctx, git_exe, env.version.as_deref(), "trunk")
            .await
            .unwrap();

        let det = detect_project_kind(&root, &env);
        assert_eq!(det.kind, ProjectKind::Git);
        let head = std::fs::read_to_string(root.join(".git").join("HEAD")).unwrap();
        assert_eq!(head.trim(), "ref: refs/heads/trunk");

        // Also test fallback path (simulating Git 2.26)
        let dir2 = TempDir::new().unwrap();
        let root2 = dunce::canonicalize(dir2.path()).unwrap();
        let ctx2 = Arc::new(ProjectContext::new(
            "test-init-2".to_string(),
            root2.clone(),
            DetectedProjectKind::folder(&root2),
            Arc::new(tokio::sync::Mutex::new(())),
        ));
        init_repo_at(None, None, &ctx2, git_exe, Some("2.26.0"), "develop")
            .await
            .unwrap();
        let head2 = std::fs::read_to_string(root2.join(".git").join("HEAD")).unwrap();
        assert_eq!(head2.trim(), "ref: refs/heads/develop");
    }
}
