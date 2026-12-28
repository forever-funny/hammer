use crate::error::{AppError, AppResult};
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::commit::parse_name_status_z;
use crate::git::runner::{run_git, run_git_checked, run_git_streaming, GitRunOptions};
use crate::git::status::{get_status, refresh_status_and_emit, StatusEntry};
use crate::project::context::ProjectContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTaskDoneEvent {
    pub project_id: String,
    pub task_id: String,
    pub action: String,
    pub ok: bool,
    pub summary: String,
    pub output: String,
    pub rejected_non_ff: bool,
    pub conflict_local_changes: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkout_target: Option<String>,
    pub checkout_is_remote: bool,
    pub checkout_detach: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkout_recent_branch: Option<String>,
    pub warning: bool,
}

impl GitTaskDoneEvent {
    pub fn simple(
        project_id: String,
        task_id: String,
        action: impl Into<String>,
        ok: bool,
        summary: String,
        output: String,
        rejected_non_ff: bool,
    ) -> Self {
        Self {
            project_id,
            task_id,
            action: action.into(),
            ok,
            summary,
            output,
            rejected_non_ff,
            conflict_local_changes: false,
            checkout_target: None,
            checkout_is_remote: false,
            checkout_detach: false,
            checkout_recent_branch: None,
            warning: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneDoneEvent {
    pub task_id: String,
    pub ok: bool,
    pub target_dir: String,
    pub summary: String,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingCommit {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    pub files: Vec<StatusEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushPreview {
    pub branch: String,
    pub remotes: Vec<String>,
    pub default_remote: Option<String>,
    pub target_branch: String,
    pub is_new_branch: bool,
    pub commits: Vec<OutgoingCommit>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    pub branch: String,
    pub remote: String,
    pub target_branch: String,
    pub force_with_lease: bool,
    pub push_tags: bool,
    pub set_upstream: bool,
}

pub async fn get_push_preview(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
) -> AppResult<PushPreview> {
    let status = get_status(app, ctx, git_exe).await?;
    if !status.is_git_repo {
        return Err(AppError::new("NOT_A_REPO", "当前目录不是 Git 仓库"));
    }
    if status.is_detached || status.branch.is_empty() {
        return Err(AppError::new(
            "DETACHED_HEAD",
            "当前处于游离 HEAD 状态，无法直接推送",
        ));
    }

    let access_root = ctx.access_root();
    let remotes_out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["remote"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "获取远程仓库列表失败",
    )
    .await?;
    let remotes: Vec<String> = remotes_out
        .stdout_str()
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let (default_remote, target_branch, is_new_branch) = if let Some(up) = &status.upstream {
        if let Some((r, b)) = up.split_once('/') {
            (Some(r.to_string()), b.to_string(), false)
        } else {
            (remotes.first().cloned(), status.branch.clone(), true)
        }
    } else {
        let def = if remotes.iter().any(|r| r == "origin") {
            Some("origin".to_string())
        } else {
            remotes.first().cloned()
        };
        (def, status.branch.clone(), true)
    };

    let range = if !is_new_branch {
        "@{u}..HEAD".to_string()
    } else if let Some(ref r) = default_remote {
        let remote_ref = format!("{r}/{target_branch}");
        let exists = run_git(
            app,
            Some(&ctx.id),
            git_exe,
            &access_root,
            &["rev-parse", "--verify", &remote_ref],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?
        .exit_code
            == 0;
        if exists {
            format!("{remote_ref}..HEAD")
        } else {
            "HEAD".to_string()
        }
    } else {
        "HEAD".to_string()
    };

    let log_out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "log",
            "-n",
            "100",
            "-z",
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ai",
            &range,
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let mut commits = Vec::new();
    if log_out.exit_code == 0 {
        for rec in log_out.stdout.split(|&b| b == 0) {
            if rec.is_empty() {
                continue;
            }
            let text = String::from_utf8_lossy(rec);
            let cols: Vec<&str> = text.split('\x1f').collect();
            if cols.len() >= 5 {
                let sha = cols[0].to_string();
                let files_out = run_git(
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
                        &sha,
                    ],
                    GitRunOptions {
                        read_only: true,
                        force_c_locale: true,
                        emit_console: false,
                        ..Default::default()
                    },
                )
                .await?;
                let files = if files_out.exit_code == 0 {
                    parse_name_status_z(&files_out.stdout)
                } else {
                    Vec::new()
                };
                commits.push(OutgoingCommit {
                    sha,
                    short_sha: cols[1].to_string(),
                    subject: cols[2].to_string(),
                    author: cols[3].to_string(),
                    date: cols[4].to_string(),
                    files,
                });
            }
        }
    }

    Ok(PushPreview {
        branch: status.branch,
        remotes,
        default_remote,
        target_branch,
        is_new_branch,
        commits,
    })
}

pub fn start_fetch(app: AppHandle, ctx: Arc<ProjectContext>, git_exe: String) -> String {
    let task_id = uuid::Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    ctx.active_tasks.insert(task_id.clone(), cancel_tx);

    let tid = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let git_lock = ctx.git_lock_arc();
        let _lock = git_lock.lock().await;
        let access_root = ctx.access_root();
        let res = run_git_streaming(
            &app,
            &ctx.id,
            &tid,
            &git_exe,
            &access_root,
            &["fetch", "--all", "--prune", "--progress"],
            cancel_rx,
        )
        .await;
        ctx.active_tasks.remove(&tid);

        let (ok, summary, output) = match res {
            Ok(out) if out.exit_code == 0 => {
                (true, "获取远程更新完成".to_string(), out.combined_output())
            }
            Ok(out) => (false, "获取远程更新失败".to_string(), out.combined_output()),
            Err(err) => (false, err.message, err.detail.unwrap_or_default()),
        };

        ctx.invalidate_log_cache();
        let _ = refresh_status_and_emit(&app, &ctx).await;
        let _ = app.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
        let _ = app.emit_to(
            "main",
            "git://task-done",
            GitTaskDoneEvent::simple(ctx.id.clone(), tid, "fetch", ok, summary, output, false),
        );
    });

    task_id
}

pub fn start_push(
    app: AppHandle,
    ctx: Arc<ProjectContext>,
    git_exe: String,
    req: PushRequest,
) -> String {
    let task_id = uuid::Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    ctx.active_tasks.insert(task_id.clone(), cancel_tx);

    let tid = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let git_lock = ctx.git_lock_arc();
        let _lock = git_lock.lock().await;
        let access_root = ctx.access_root();
        let refspec = format!("{}:{}", req.branch, req.target_branch);
        let mut args: Vec<&str> = vec!["push", "--progress"];
        if req.force_with_lease {
            args.push("--force-with-lease");
        }
        if req.set_upstream {
            args.push("-u");
        }
        if req.push_tags {
            args.push("--tags");
        }
        args.push(&req.remote);
        args.push(&refspec);

        let res = run_git_streaming(
            &app,
            &ctx.id,
            &tid,
            &git_exe,
            &access_root,
            &args,
            cancel_rx,
        )
        .await;
        ctx.active_tasks.remove(&tid);

        let (ok, summary, output, rejected_non_ff) = match res {
            Ok(out) if out.exit_code == 0 => (
                true,
                format!(
                    "已推送 {} 到 {}/{}",
                    req.branch, req.remote, req.target_branch
                ),
                out.combined_output(),
                false,
            ),
            Ok(out) => {
                let comb = out.combined_output();
                let low = comb.to_ascii_lowercase();
                let non_ff = low.contains("non-fast-forward")
                    || low.contains("fetch first")
                    || low.contains("[rejected]");
                (false, "推送失败".to_string(), comb, non_ff)
            }
            Err(err) => (false, err.message, err.detail.unwrap_or_default(), false),
        };

        ctx.invalidate_log_cache();
        let _ = refresh_status_and_emit(&app, &ctx).await;
        let _ = app.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
        let _ = app.emit_to(
            "main",
            "git://task-done",
            GitTaskDoneEvent::simple(
                ctx.id.clone(),
                tid,
                "push",
                ok,
                summary,
                output,
                rejected_non_ff,
            ),
        );
    });

    task_id
}

pub fn start_update_project(
    app: AppHandle,
    ctx: Arc<ProjectContext>,
    git_exe: String,
    strategy: String, // "merge" | "rebase"
) -> String {
    let task_id = uuid::Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    ctx.active_tasks.insert(task_id.clone(), cancel_tx);

    let tid = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let git_lock = ctx.git_lock_arc();
        let _lock = git_lock.lock().await;
        let pid = Some(ctx.id.as_str());
        let access_root = ctx.access_root();

        let old_head = run_git(
            Some(&app),
            pid,
            &git_exe,
            &access_root,
            &["rev-parse", "HEAD"],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await
        .ok()
        .filter(|o| o.exit_code == 0)
        .map(|o| o.stdout_str().trim().to_string());

        let status = get_status(Some(&app), &ctx, &git_exe).await.ok();
        let has_changes = status
            .as_ref()
            .map(|s| s.entries.iter().any(|e| !e.is_untracked))
            .unwrap_or(false);

        let mut stashed = false;
        if has_changes {
            let stash_res = run_git(
                Some(&app),
                pid,
                &git_exe,
                &access_root,
                &["stash", "push", "-m", "hammer-auto-update"],
                GitRunOptions {
                    emit_console: true,
                    ..Default::default()
                },
            )
            .await;
            if let Ok(out) = stash_res {
                if out.exit_code == 0 && !out.stdout_str().contains("No local changes") {
                    stashed = true;
                }
            }
        }

        let pull_args: Vec<&str> = if strategy == "rebase" {
            vec!["pull", "--rebase", "--progress"]
        } else {
            vec!["pull", "--no-rebase", "--progress"]
        };

        let pull_res = run_git_streaming(
            &app,
            &ctx.id,
            &tid,
            &git_exe,
            &access_root,
            &pull_args,
            cancel_rx,
        )
        .await;
        ctx.active_tasks.remove(&tid);

        let (mut ok, mut summary, mut output) = match pull_res {
            Ok(out) if out.exit_code == 0 => {
                let updated_count = if let Some(ref oh) = old_head {
                    run_git(
                        Some(&app),
                        pid,
                        &git_exe,
                        &access_root,
                        &["diff", "--name-only", oh, "HEAD"],
                        GitRunOptions {
                            read_only: true,
                            emit_console: false,
                            ..Default::default()
                        },
                    )
                    .await
                    .ok()
                    .filter(|o| o.exit_code == 0)
                    .map(|o| o.stdout_str().lines().filter(|l| !l.is_empty()).count())
                    .unwrap_or(0)
                } else {
                    0
                };
                let msg = if updated_count == 0 {
                    "项目已是最新，无文件更新".to_string()
                } else {
                    format!("更新项目完成，共更新 {updated_count} 个文件")
                };
                (true, msg, out.combined_output())
            }
            Ok(out) => (false, "更新项目失败".to_string(), out.combined_output()),
            Err(err) => (false, err.message, err.detail.unwrap_or_default()),
        };

        if stashed {
            let pop_res = run_git(
                Some(&app),
                pid,
                &git_exe,
                &access_root,
                &["stash", "pop"],
                GitRunOptions {
                    emit_console: true,
                    ..Default::default()
                },
            )
            .await;
            if let Ok(pop_out) = pop_res {
                if pop_out.exit_code != 0 {
                    ok = false;
                    summary =
                        "更新已完成，但自动恢复本地暂存改动时发生冲突，请检查工作区".to_string();
                    output = format!("{output}\n\n[恢复储藏输出]\n{}", pop_out.combined_output());
                }
            }
        }

        ctx.invalidate_log_cache();
        let _ = refresh_status_and_emit(&app, &ctx).await;
        let _ = app.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
        let _ = app.emit_to(
            "main",
            "git://task-done",
            GitTaskDoneEvent::simple(ctx.id.clone(), tid, "update", ok, summary, output, false),
        );
    });

    task_id
}

pub fn start_pull(
    app: AppHandle,
    ctx: Arc<ProjectContext>,
    git_exe: String,
    remote: String,
    branch: String,
    rebase: bool,
) -> String {
    let task_id = uuid::Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    ctx.active_tasks.insert(task_id.clone(), cancel_tx);

    let tid = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let git_lock = ctx.git_lock_arc();
        let _lock = git_lock.lock().await;
        let access_root = ctx.access_root();

        let mut args: Vec<&str> = vec!["pull", "--progress"];
        if rebase {
            args.push("--rebase");
        } else {
            args.push("--no-rebase");
        }
        if !remote.trim().is_empty() {
            args.push(remote.trim());
            if !branch.trim().is_empty() {
                args.push(branch.trim());
            }
        }

        let res = run_git_streaming(
            &app,
            &ctx.id,
            &tid,
            &git_exe,
            &access_root,
            &args,
            cancel_rx,
        )
        .await;
        ctx.active_tasks.remove(&tid);

        let (ok, summary, output) = match res {
            Ok(out) if out.exit_code == 0 => (true, "拉取完成".to_string(), out.combined_output()),
            Ok(out) => (
                false,
                "拉取失败或存在冲突".to_string(),
                out.combined_output(),
            ),
            Err(err) => (false, err.message, err.detail.unwrap_or_default()),
        };

        ctx.invalidate_log_cache();
        let _ = refresh_status_and_emit(&app, &ctx).await;
        let _ = app.emit_to(
            "main",
            "git://refs-changed",
            GitRefsChangedEvent {
                project_id: ctx.id.clone(),
            },
        );
        let _ = app.emit_to(
            "main",
            "git://task-done",
            GitTaskDoneEvent::simple(ctx.id.clone(), tid, "pull", ok, summary, output, false),
        );
    });

    task_id
}

pub fn start_clone(
    app: AppHandle,
    clone_tasks: Arc<dashmap::DashMap<String, oneshot::Sender<()>>>,
    git_exe: String,
    url: String,
    target_dir: String,
) -> AppResult<String> {
    let url_trimmed = url.trim().to_string();
    let target_trimmed = target_dir.trim().to_string();
    if url_trimmed.is_empty() || target_trimmed.is_empty() {
        return Err(AppError::new(
            "INVALID_CLONE",
            "仓库 URL 和目标目录不能为空",
        ));
    }

    let target_path = std::path::PathBuf::from(&target_trimmed);
    let parent_dir = target_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(std::env::temp_dir);
    if !parent_dir.exists() {
        std::fs::create_dir_all(&parent_dir)?;
    }

    let task_id = uuid::Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    clone_tasks.insert(task_id.clone(), cancel_tx);
    let tid = task_id.clone();

    tauri::async_runtime::spawn(async move {
        let res = run_git_streaming(
            &app,
            "__clone__",
            &tid,
            &git_exe,
            &parent_dir,
            &["clone", "--progress", &url_trimmed, &target_trimmed],
            cancel_rx,
        )
        .await;
        clone_tasks.remove(&tid);

        let (ok, summary, output) = match res {
            Ok(out) if out.exit_code == 0 => (
                true,
                format!("克隆仓库完成：{target_trimmed}"),
                out.combined_output(),
            ),
            Ok(out) => (false, "克隆仓库失败".to_string(), out.combined_output()),
            Err(err) => (false, err.message, err.detail.unwrap_or_default()),
        };

        let _ = app.emit_to(
            "main",
            "git://clone-done",
            CloneDoneEvent {
                task_id: tid,
                ok,
                target_dir: target_trimmed,
                summary,
                output,
            },
        );
    });

    Ok(task_id)
}

pub fn cancel_clone(
    clone_tasks: &dashmap::DashMap<String, oneshot::Sender<()>>,
    task_id: &str,
) -> bool {
    if let Some((_, tx)) = clone_tasks.remove(task_id) {
        let _ = tx.send(());
        true
    } else {
        false
    }
}

pub fn cancel_task(ctx: &ProjectContext, task_id: &str) -> bool {
    if let Some((_, tx)) = ctx.active_tasks.remove(task_id) {
        let _ = tx.send(());
        true
    } else {
        false
    }
}
