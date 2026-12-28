use crate::error::{AppError, AppResult};
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::commit::parse_name_status_z;
use crate::git::remote::GitTaskDoneEvent;
use crate::git::runner::{
    run_git, run_git_checked, run_git_streaming_with_opts, GitProgressEvent, GitRunOptions,
    GitStreamingOptions,
};
use crate::git::status::{refresh_status_and_emit, StatusEntry};
use crate::project::context::ProjectContext;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, watch};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchItem {
    pub name: String,
    pub full_ref: String,
    pub is_remote: bool,
    pub remote: Option<String>,
    pub is_current: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit_sha: String,
    pub last_commit_subject: String,
    pub last_commit_time: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagItem {
    pub name: String,
    pub sha: String,
    pub message: String,
    pub tagger_date: i64,
    pub is_annotated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteItem {
    pub name: String,
    pub fetch_url: String,
    pub push_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchesSnapshot {
    pub current: String,
    pub is_detached: bool,
    pub head_sha: Option<String>,
    pub local: Vec<BranchItem>,
    pub remote: Vec<BranchItem>,
    pub tags: Vec<TagItem>,
    pub remotes: Vec<RemoteItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutResult {
    pub ok: bool,
    pub conflict_local_changes: bool,
    pub message: String,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteBranchResult {
    pub deleted: bool,
    pub needs_force: bool,
    pub restored_sha: String,
    pub branch_name: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOpResult {
    pub ok: bool,
    pub has_conflicts: bool,
    pub message: String,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareCommitItem {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub author: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchCompareResult {
    pub base_ref: String,
    pub target_ref: String,
    pub incoming_commits: Vec<CompareCommitItem>,
    pub outgoing_commits: Vec<CompareCommitItem>,
    pub files: Vec<StatusEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBranchRequest {
    pub name: String,
    pub start_point: Option<String>,
    pub checkout: bool,
}

pub fn parse_upstream_track(track: &str) -> (u32, u32) {
    let trimmed = track.trim().trim_start_matches('[').trim_end_matches(']');
    let mut ahead = 0u32;
    let mut behind = 0u32;
    for part in trimmed.split(',') {
        let p = part.trim();
        if let Some(num) = p.strip_prefix("ahead ") {
            ahead = num.trim().parse().unwrap_or(0);
        } else if let Some(num) = p.strip_prefix("behind ") {
            behind = num.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

async fn emit_after_ref_change(app: Option<&AppHandle>, ctx: &Arc<ProjectContext>) {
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

pub async fn list_branches(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
) -> AppResult<BranchesSnapshot> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let head_sym = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["symbolic-ref", "--short", "HEAD"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let head_oid_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--short", "HEAD"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    let head_sha = if head_oid_out.exit_code == 0 {
        let s = head_oid_out.stdout_str().trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    } else {
        None
    };

    let (current, is_detached) = if head_sym.exit_code == 0 {
        (head_sym.stdout_str().trim().to_string(), false)
    } else {
        (
            head_sha.clone().unwrap_or_else(|| "HEAD".to_string()),
            head_sha.is_some(),
        )
    };

    // Branches
    let refs_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%09%(refname:short)%09%(objectname:short)%09%(upstream:short)%09%(upstream:track)%09%(committerdate:unix)%09%(subject)%09%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let mut local = Vec::new();
    let mut remote = Vec::new();
    if refs_out.exit_code == 0 {
        for line in refs_out.stdout_str().lines() {
            if line.trim().is_empty() {
                continue;
            }
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() < 7 {
                continue;
            }
            let full_ref = cols[0];
            let short_name = cols[1];
            let symref = cols.get(7).copied().unwrap_or("");
            if !symref.is_empty() || full_ref.ends_with("/HEAD") {
                continue;
            }
            let is_remote = full_ref.starts_with("refs/remotes/");
            let remote_name = if is_remote {
                short_name.split_once('/').map(|(r, _)| r.to_string())
            } else {
                None
            };
            let upstream = if cols[3].is_empty() {
                None
            } else {
                Some(cols[3].to_string())
            };
            let (ahead, behind) = parse_upstream_track(cols[4]);
            let last_commit_time = cols[5].trim().parse::<i64>().unwrap_or(0);
            let item = BranchItem {
                name: short_name.to_string(),
                full_ref: full_ref.to_string(),
                is_remote,
                remote: remote_name,
                is_current: !is_remote && !is_detached && short_name == current,
                upstream,
                ahead,
                behind,
                last_commit_sha: cols[2].to_string(),
                last_commit_subject: cols[6].to_string(),
                last_commit_time,
            };
            if is_remote {
                remote.push(item);
            } else {
                local.push(item);
            }
        }
    }

    // Tags
    let tags_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &[
            "for-each-ref",
            "--sort=-creatordate",
            "--format=%(refname:short)%09%(objectname:short)%09%(objecttype)%09%(creatordate:unix)%09%(subject)",
            "refs/tags",
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let mut tags = Vec::new();
    if tags_out.exit_code == 0 {
        for line in tags_out.stdout_str().lines() {
            if line.trim().is_empty() {
                continue;
            }
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() >= 5 {
                tags.push(TagItem {
                    name: cols[0].to_string(),
                    sha: cols[1].to_string(),
                    is_annotated: cols[2] == "tag",
                    tagger_date: cols[3].trim().parse::<i64>().unwrap_or(0),
                    message: cols[4].to_string(),
                });
            }
        }
    }

    // Remotes
    let remotes_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["remote", "-v"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let mut remote_map: BTreeMap<String, (String, String)> = BTreeMap::new();
    if remotes_out.exit_code == 0 {
        for line in remotes_out.stdout_str().lines() {
            let mut parts = line.split_whitespace();
            let Some(name) = parts.next() else { continue };
            let Some(url) = parts.next() else { continue };
            let kind = parts.next().unwrap_or("");
            let entry = remote_map
                .entry(name.to_string())
                .or_insert_with(|| (url.to_string(), url.to_string()));
            if kind.contains("fetch") {
                entry.0 = url.to_string();
            } else if kind.contains("push") {
                entry.1 = url.to_string();
            }
        }
    }
    let remotes = remote_map
        .into_iter()
        .map(|(name, (fetch_url, push_url))| RemoteItem {
            name,
            fetch_url,
            push_url,
        })
        .collect();

    Ok(BranchesSnapshot {
        current,
        is_detached,
        head_sha,
        local,
        remote,
        tags,
        remotes,
    })
}

pub async fn check_branch_name(ctx: &ProjectContext, git_exe: &str, name: &str) -> AppResult<bool> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let access_root = ctx.access_root();
    let out = run_git(
        None,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["check-ref-format", "--branch", trimmed],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    Ok(out.exit_code == 0)
}

fn looks_like_local_change_conflict(output: &str) -> bool {
    let low = output.to_ascii_lowercase();
    low.contains("would be overwritten by checkout")
        || low.contains("would be overwritten by switch")
        || low.contains("please commit your changes or stash them")
        || low.contains("local changes to the following files would be overwritten")
}

fn looks_like_merge_conflict(output: &str) -> bool {
    let low = output.to_ascii_lowercase();
    low.contains("conflict")
        || low.contains("could not apply")
        || low.contains("automatic merge failed")
}

#[allow(clippy::too_many_arguments)]
async fn resolve_switch_args(
    app: Option<&AppHandle>,
    pid: Option<&str>,
    git_exe: &str,
    access_root: &Path,
    target: &str,
    is_remote: bool,
    detach: bool,
    force: bool,
    with_progress: bool,
) -> AppResult<Vec<String>> {
    let local_name_for_remote = if is_remote {
        target.split_once('/').map(|(_, b)| b.to_string())
    } else {
        None
    };

    let mut effective_is_remote = is_remote;
    if is_remote && !detach {
        if let Some(ref local) = local_name_for_remote {
            let exists = run_git(
                app,
                pid,
                git_exe,
                access_root,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{local}"),
                ],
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
                effective_is_remote = false;
            }
        }
    }

    let mut args = vec!["switch".to_string()];
    if with_progress {
        args.push("--progress".to_string());
    }
    if force {
        args.push("--force".to_string());
    }
    if effective_is_remote != is_remote {
        args.push(
            local_name_for_remote
                .clone()
                .unwrap_or_else(|| target.to_string()),
        );
    } else if detach {
        args.push("--detach".to_string());
        args.push(target.to_string());
    } else if is_remote {
        if let Some(ref local) = local_name_for_remote {
            args.push("-c".to_string());
            args.push(local.clone());
            args.push("--track".to_string());
            args.push(target.to_string());
        } else {
            args.push(target.to_string());
        }
    } else {
        args.push(target.to_string());
    }
    Ok(args)
}

fn make_step_cancel_rx(mut cancel_watch: watch::Receiver<bool>) -> oneshot::Receiver<()> {
    let (tx, rx) = oneshot::channel();
    tokio::spawn(async move {
        if *cancel_watch.borrow() {
            let _ = tx.send(());
            return;
        }
        while cancel_watch.changed().await.is_ok() {
            if *cancel_watch.borrow() {
                let _ = tx.send(());
                return;
            }
        }
    });
    rx
}

fn emit_checkout_progress(
    app: &AppHandle,
    project_id: &str,
    task_id: &str,
    line: impl Into<String>,
) {
    let text = line.into();
    let _ = app.emit_to(
        "main",
        "git://progress",
        GitProgressEvent {
            project_id: project_id.to_string(),
            task_id: task_id.to_string(),
            phase: text.clone(),
            percent: None,
            line: text,
        },
    );
}

fn recent_branch_name_for_checkout(target: &str, is_remote: bool, detach: bool) -> Option<String> {
    if detach {
        return None;
    }
    if is_remote {
        if let Some((_, local)) = target.split_once('/') {
            return Some(local.to_string());
        }
    }
    Some(target.to_string())
}

pub fn start_checkout(
    app: AppHandle,
    ctx: Arc<ProjectContext>,
    git_exe: String,
    target: String,
    is_remote: bool,
    detach: bool,
    mode: String, // "normal" | "smart" | "force"
) -> String {
    let task_id = uuid::Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    ctx.active_tasks.insert(task_id.clone(), cancel_tx);

    let tid = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let (cancel_flag_tx, cancel_flag_rx) = watch::channel(false);
        let cancel_bridge = tokio::spawn(async move {
            if cancel_rx.await.is_ok() {
                let _ = cancel_flag_tx.send(true);
            }
        });

        let project_id = ctx.id.clone();
        emit_checkout_progress(&app, &project_id, &tid, format!("正在切换到 {target}…"));

        let git_lock = ctx.git_lock_arc();
        let lock_guard = git_lock.lock().await;
        let access_root = ctx.access_root();
        let pid = Some(ctx.id.as_str());

        let mut done_event = GitTaskDoneEvent::simple(
            project_id.clone(),
            tid.clone(),
            "checkout",
            false,
            format!("切换到 {target} 失败"),
            String::new(),
            false,
        );
        done_event.checkout_target = Some(target.clone());
        done_event.checkout_is_remote = is_remote;
        done_event.checkout_detach = detach;

        let mut should_refresh = false;

        if *cancel_flag_rx.borrow() {
            done_event.summary = "已取消切换分支".to_string();
        } else {
            let switch_args_res = resolve_switch_args(
                Some(&app),
                pid,
                &git_exe,
                &access_root,
                &target,
                is_remote,
                detach,
                mode == "force",
                true,
            )
            .await;

            match switch_args_res {
                Err(err) => {
                    done_event.summary = err.message;
                    done_event.output = err.detail.unwrap_or_default();
                }
                Ok(switch_args) => {
                    let arg_refs: Vec<&str> = switch_args.iter().map(String::as_str).collect();
                    let stream_opts = GitStreamingOptions {
                        force_c_locale: true,
                        emit_console: true,
                    };

                    if mode == "smart" {
                        emit_checkout_progress(&app, &project_id, &tid, "正在储藏本地修改…");
                        let stash_res = run_git_streaming_with_opts(
                            &app,
                            &project_id,
                            &tid,
                            &git_exe,
                            &access_root,
                            &["stash", "push", "-u", "-m", "hammer-smart-checkout"],
                            stream_opts.clone(),
                            make_step_cancel_rx(cancel_flag_rx.clone()),
                        )
                        .await;

                        match stash_res {
                            Err(err) if err.code == "GIT_CANCELLED" => {
                                done_event.summary = "已取消切换分支".to_string();
                                should_refresh = true;
                            }
                            Err(err) => {
                                done_event.summary = err.message;
                                done_event.output = err.detail.unwrap_or_default();
                            }
                            Ok(stash_out) => {
                                let stashed = stash_out.exit_code == 0
                                    && !stash_out.stdout_str().contains("No local changes to save");

                                emit_checkout_progress(
                                    &app,
                                    &project_id,
                                    &tid,
                                    format!("正在切换到 {target}…"),
                                );
                                let sw_res = run_git_streaming_with_opts(
                                    &app,
                                    &project_id,
                                    &tid,
                                    &git_exe,
                                    &access_root,
                                    &arg_refs,
                                    stream_opts.clone(),
                                    make_step_cancel_rx(cancel_flag_rx.clone()),
                                )
                                .await;

                                should_refresh = true;
                                match sw_res {
                                    Err(err) if err.code == "GIT_CANCELLED" => {
                                        done_event.summary = "已取消切换分支".to_string();
                                    }
                                    Err(err) => {
                                        if stashed {
                                            let _ = run_git(
                                                Some(&app),
                                                pid,
                                                &git_exe,
                                                &access_root,
                                                &["stash", "pop"],
                                                GitRunOptions {
                                                    emit_console: true,
                                                    timeout_secs: Some(600),
                                                    ..Default::default()
                                                },
                                            )
                                            .await;
                                        }
                                        done_event.summary = err.message;
                                        done_event.output = err.detail.unwrap_or_default();
                                    }
                                    Ok(sw_out) if sw_out.exit_code != 0 => {
                                        if stashed {
                                            let _ = run_git(
                                                Some(&app),
                                                pid,
                                                &git_exe,
                                                &access_root,
                                                &["stash", "pop"],
                                                GitRunOptions {
                                                    emit_console: true,
                                                    timeout_secs: Some(600),
                                                    ..Default::default()
                                                },
                                            )
                                            .await;
                                        }
                                        done_event.summary = "智能签出失败".to_string();
                                        done_event.output = sw_out.combined_output();
                                    }
                                    Ok(sw_out) => {
                                        let mut combined = sw_out.combined_output();
                                        let mut msg = format!("已智能切换到 {target}");
                                        let mut has_warn = false;
                                        if stashed {
                                            emit_checkout_progress(
                                                &app,
                                                &project_id,
                                                &tid,
                                                "正在恢复储藏的本地修改…",
                                            );
                                            let pop_res = run_git_streaming_with_opts(
                                                &app,
                                                &project_id,
                                                &tid,
                                                &git_exe,
                                                &access_root,
                                                &["stash", "pop"],
                                                stream_opts,
                                                make_step_cancel_rx(cancel_flag_rx.clone()),
                                            )
                                            .await;
                                            match pop_res {
                                                Ok(pop_out) if pop_out.exit_code != 0 => {
                                                    has_warn = true;
                                                    msg = format!(
                                                        "已切换到 {target}，但恢复储藏改动时发生冲突，请解决冲突"
                                                    );
                                                    combined = format!(
                                                        "{combined}\n\n[恢复储藏输出]\n{}",
                                                        pop_out.combined_output()
                                                    );
                                                }
                                                Err(err) => {
                                                    has_warn = true;
                                                    msg = format!(
                                                        "已切换到 {target}，但恢复储藏改动未完成：{}",
                                                        err.message
                                                    );
                                                }
                                                _ => {}
                                            }
                                        }
                                        done_event.ok = true;
                                        done_event.warning = has_warn;
                                        done_event.summary = msg;
                                        done_event.output = combined;
                                        done_event.checkout_recent_branch =
                                            recent_branch_name_for_checkout(
                                                &target, is_remote, detach,
                                            );
                                    }
                                }
                            }
                        }
                    } else {
                        let sw_res = run_git_streaming_with_opts(
                            &app,
                            &project_id,
                            &tid,
                            &git_exe,
                            &access_root,
                            &arg_refs,
                            stream_opts,
                            make_step_cancel_rx(cancel_flag_rx.clone()),
                        )
                        .await;

                        match sw_res {
                            Err(err) if err.code == "GIT_CANCELLED" => {
                                done_event.summary = "已取消切换分支".to_string();
                                should_refresh = true;
                            }
                            Err(err) => {
                                done_event.summary = err.message;
                                done_event.output = err.detail.unwrap_or_default();
                                should_refresh = true;
                            }
                            Ok(out) if out.exit_code != 0 => {
                                let combined = out.combined_output();
                                if mode == "normal" && looks_like_local_change_conflict(&combined) {
                                    done_event.conflict_local_changes = true;
                                    done_event.summary =
                                        "本地未提交的修改与目标分支冲突".to_string();
                                    done_event.output = combined;
                                } else {
                                    done_event.summary = format!("切换到 {target} 失败");
                                    done_event.output = combined;
                                }
                            }
                            Ok(out) => {
                                should_refresh = true;
                                done_event.ok = true;
                                done_event.summary = format!("已切换到 {target}");
                                done_event.output = out.combined_output();
                                done_event.checkout_recent_branch =
                                    recent_branch_name_for_checkout(&target, is_remote, detach);
                            }
                        }
                    }
                }
            }
        }

        drop(lock_guard);
        cancel_bridge.abort();
        ctx.active_tasks.remove(&tid);

        if should_refresh {
            emit_after_ref_change(Some(&app), &ctx).await;
        }
        let _ = app.emit_to("main", "git://task-done", done_event);
    });

    task_id
}

pub async fn checkout_target(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    target: &str,
    is_remote: bool,
    detach: bool,
    mode: &str, // "normal" | "smart" | "force"
) -> AppResult<CheckoutResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    if mode == "smart" {
        let stash_out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["stash", "push", "-u", "-m", "hammer-smart-checkout"],
            GitRunOptions {
                emit_console: true,
                force_c_locale: true,
                timeout_secs: Some(600),
                ..Default::default()
            },
        )
        .await?;
        let stashed = stash_out.exit_code == 0
            && !stash_out.stdout_str().contains("No local changes to save");

        let args = resolve_switch_args(
            app,
            pid,
            git_exe,
            &access_root,
            target,
            is_remote,
            detach,
            false,
            false,
        )
        .await?;
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let sw_out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &arg_refs,
            GitRunOptions {
                emit_console: true,
                force_c_locale: true,
                timeout_secs: Some(600),
                ..Default::default()
            },
        )
        .await?;

        if sw_out.exit_code != 0 {
            if stashed {
                let _ = run_git(
                    app,
                    pid,
                    git_exe,
                    &access_root,
                    &["stash", "pop"],
                    GitRunOptions {
                        emit_console: true,
                        timeout_secs: Some(600),
                        ..Default::default()
                    },
                )
                .await;
            }
            return Err(AppError::git("智能签出失败", sw_out.combined_output()));
        }

        let mut combined = sw_out.combined_output();
        let mut msg = format!("已智能切换到 {target}");
        if stashed {
            let pop_out = run_git(
                app,
                pid,
                git_exe,
                &access_root,
                &["stash", "pop"],
                GitRunOptions {
                    emit_console: true,
                    force_c_locale: true,
                    timeout_secs: Some(600),
                    ..Default::default()
                },
            )
            .await?;
            if pop_out.exit_code != 0 {
                msg = format!("已切换到 {target}，但恢复储藏改动时发生冲突，请解决冲突");
                combined = format!(
                    "{combined}\n\n[恢复储藏输出]\n{}",
                    pop_out.combined_output()
                );
            }
        }

        emit_after_ref_change(app, ctx).await;
        return Ok(CheckoutResult {
            ok: true,
            conflict_local_changes: false,
            message: msg,
            output: combined,
        });
    }

    let args = resolve_switch_args(
        app,
        pid,
        git_exe,
        &access_root,
        target,
        is_remote,
        detach,
        mode == "force",
        false,
    )
    .await?;
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &arg_refs,
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            timeout_secs: Some(600),
            ..Default::default()
        },
    )
    .await?;

    if out.exit_code != 0 {
        let combined = out.combined_output();
        if mode == "normal" && looks_like_local_change_conflict(&combined) {
            return Ok(CheckoutResult {
                ok: false,
                conflict_local_changes: true,
                message: "本地未提交的修改与目标分支冲突".to_string(),
                output: combined,
            });
        }
        return Err(AppError::git(format!("切换到 {target} 失败"), combined));
    }

    emit_after_ref_change(app, ctx).await;
    Ok(CheckoutResult {
        ok: true,
        conflict_local_changes: false,
        message: format!("已切换到 {target}"),
        output: out.combined_output(),
    })
}

pub async fn create_branch(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    req: CreateBranchRequest,
) -> AppResult<()> {
    let name = req.name.trim();
    if !check_branch_name(ctx, git_exe, name).await? {
        return Err(AppError::new(
            "INVALID_BRANCH_NAME",
            format!("分支名称不合法：{name}"),
        ));
    }

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let mut args: Vec<&str> = if req.checkout {
        vec!["switch", "-c", name]
    } else {
        vec!["branch", name]
    };
    let sp = req
        .start_point
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(start) = sp {
        args.push(start);
    }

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
        "创建分支失败",
    )
    .await?;

    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn rename_branch(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    old_name: &str,
    new_name: &str,
) -> AppResult<()> {
    let new_trimmed = new_name.trim();
    if !check_branch_name(ctx, git_exe, new_trimmed).await? {
        return Err(AppError::new(
            "INVALID_BRANCH_NAME",
            format!("新分支名称不合法：{new_trimmed}"),
        ));
    }

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["branch", "-m", old_name, new_trimmed],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "重命名分支失败",
    )
    .await?;

    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn delete_branch(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
    is_remote: bool,
    force: bool,
) -> AppResult<DeleteBranchResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    if is_remote {
        let Some((remote, branch)) = name.split_once('/') else {
            return Err(AppError::new("INVALID_REMOTE_BRANCH", "无效的远程分支名"));
        };
        let sha_out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["rev-parse", name],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?;
        let restored_sha = sha_out.stdout_str().trim().to_string();

        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["push", remote, "--delete", branch],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "删除远程分支失败",
        )
        .await?;

        emit_after_ref_change(app, ctx).await;
        return Ok(DeleteBranchResult {
            deleted: true,
            needs_force: false,
            restored_sha,
            branch_name: name.to_string(),
            message: format!("已删除远程分支 {name}"),
        });
    }

    let sha_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", &format!("refs/heads/{name}")],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "找不到目标分支",
    )
    .await?;
    let restored_sha = sha_out.stdout_str().trim().to_string();

    let flag = if force { "-D" } else { "-d" };
    let out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["branch", flag, name],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            ..Default::default()
        },
    )
    .await?;

    if out.exit_code != 0 {
        let combined = out.combined_output();
        if !force && combined.to_ascii_lowercase().contains("not fully merged") {
            return Ok(DeleteBranchResult {
                deleted: false,
                needs_force: true,
                restored_sha,
                branch_name: name.to_string(),
                message: format!("分支「{name}」包含尚未合并的提交，是否强制删除？"),
            });
        }
        return Err(AppError::git(format!("删除分支 {name} 失败"), combined));
    }

    emit_after_ref_change(app, ctx).await;
    Ok(DeleteBranchResult {
        deleted: true,
        needs_force: false,
        restored_sha,
        branch_name: name.to_string(),
        message: format!("已删除分支 {name}"),
    })
}

pub async fn restore_branch(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
    sha: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["branch", name, sha],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "恢复分支失败",
    )
    .await?;
    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn merge_into_current(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    source_ref: &str,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["merge", source_ref],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            ..Default::default()
        },
    )
    .await?;

    emit_after_ref_change(app, ctx).await;

    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: format!("已将 {source_ref} 合并到当前分支"),
            output: combined,
        });
    }
    if looks_like_merge_conflict(&combined) {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: format!("合并 {source_ref} 时发生冲突，请解决冲突后继续"),
            output: combined,
        });
    }
    Err(AppError::git(format!("合并 {source_ref} 失败"), combined))
}

pub async fn rebase_current_onto(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    onto_ref: &str,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["rebase", onto_ref],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            ..Default::default()
        },
    )
    .await?;

    emit_after_ref_change(app, ctx).await;

    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: format!("已将当前分支变基到 {onto_ref}"),
            output: combined,
        });
    }
    if looks_like_merge_conflict(&combined) {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: format!("变基到 {onto_ref} 时发生冲突，请解决冲突后继续"),
            output: combined,
        });
    }
    Err(AppError::git(format!("变基到 {onto_ref} 失败"), combined))
}

pub async fn checkout_and_rebase_onto_current(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    target_branch: &str,
    is_remote: bool,
) -> AppResult<GitOpResult> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());
    let cur_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--abbrev-ref", "HEAD"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "获取当前分支失败",
    )
    .await?;
    let prev_branch = cur_out.stdout_str().trim().to_string();

    let co = checkout_target(app, ctx, git_exe, target_branch, is_remote, false, "normal").await?;
    if !co.ok {
        return Err(AppError::git("切换分支失败", co.output));
    }
    rebase_current_onto(app, ctx, git_exe, &prev_branch).await
}

async fn read_commits_range(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    range: &str,
) -> AppResult<Vec<CompareCommitItem>> {
    let access_root = ctx.access_root();
    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "log",
            "-n",
            "200",
            "-z",
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ai",
            range,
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
                list.push(CompareCommitItem {
                    sha: cols[0].to_string(),
                    short_sha: cols[1].to_string(),
                    subject: cols[2].to_string(),
                    author: cols[3].to_string(),
                    date: cols[4].to_string(),
                });
            }
        }
    }
    Ok(list)
}

pub async fn compare_refs(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    base_ref: &str,
    target_ref: &str,
    with_working_tree: bool,
) -> AppResult<BranchCompareResult> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let incoming = if with_working_tree {
        Vec::new()
    } else {
        read_commits_range(app, ctx, git_exe, &format!("{base_ref}..{target_ref}")).await?
    };
    let outgoing = if with_working_tree {
        Vec::new()
    } else {
        read_commits_range(app, ctx, git_exe, &format!("{target_ref}..{base_ref}")).await?
    };

    let diff_args: Vec<&str> = if with_working_tree {
        vec!["diff", "--name-status", "-z", "-M", target_ref]
    } else {
        vec!["diff", "--name-status", "-z", "-M", base_ref, target_ref]
    };

    let diff_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &diff_args,
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "计算分支差异失败",
    )
    .await?;

    Ok(BranchCompareResult {
        base_ref: base_ref.to_string(),
        target_ref: target_ref.to_string(),
        incoming_commits: incoming,
        outgoing_commits: outgoing,
        files: parse_name_status_z(&diff_out.stdout),
    })
}

pub async fn create_tag(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
    target: Option<&str>,
    message: Option<&str>,
) -> AppResult<()> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::new("INVALID_TAG_NAME", "标签名称不能为空"));
    }
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    let mut args: Vec<&str> = vec!["tag"];
    let msg_trimmed = message.map(str::trim).filter(|m| !m.is_empty());
    if let Some(m) = msg_trimmed {
        args.push("-a");
        args.push(trimmed);
        args.push("-m");
        args.push(m);
    } else {
        args.push(trimmed);
    }
    if let Some(t) = target.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(t);
    }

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
        "创建标签失败",
    )
    .await?;

    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn delete_tag(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["tag", "-d", name],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "删除标签失败",
    )
    .await?;
    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn push_tag(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    remote: &str,
    name: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let refspec = format!("refs/tags/{name}");
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["push", remote, &refspec],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "推送标签失败",
    )
    .await?;
    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn remote_add(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
    url: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["remote", "add", name.trim(), url.trim()],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "添加远程仓库失败",
    )
    .await?;
    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn remote_set_url(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
    url: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["remote", "set-url", name.trim(), url.trim()],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "修改远程仓库地址失败",
    )
    .await?;
    emit_after_ref_change(app, ctx).await;
    Ok(())
}

pub async fn remote_remove(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    name: &str,
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["remote", "remove", name.trim()],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "删除远程仓库失败",
    )
    .await?;
    emit_after_ref_change(app, ctx).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use tempfile::TempDir;

    #[test]
    fn parses_upstream_track_counts() {
        assert_eq!(parse_upstream_track("[ahead 3, behind 2]"), (3, 2));
        assert_eq!(parse_upstream_track("[ahead 5]"), (5, 0));
        assert_eq!(parse_upstream_track("[behind 1]"), (0, 1));
        assert_eq!(parse_upstream_track("[gone]"), (0, 0));
        assert_eq!(parse_upstream_track(""), (0, 0));
    }

    #[tokio::test]
    async fn branch_create_delete_restore_and_tag_work() {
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
            "commit",
        )
        .await
        .unwrap();

        let git_env = detect_git_env(None).await;
        let detected = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test-br".to_string(),
            root.clone(),
            detected,
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        create_branch(
            None,
            &ctx,
            "git",
            CreateBranchRequest {
                name: "feat/demo".to_string(),
                start_point: None,
                checkout: true,
            },
        )
        .await
        .unwrap();

        // Commit on feat/demo so it is unmerged into main
        std::fs::write(root.join("b.txt"), "unmerged\n").unwrap();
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
            &["commit", "-m", "feat commit"],
            GitRunOptions::default(),
            "commit",
        )
        .await
        .unwrap();

        // Switch back to main
        let co = checkout_target(None, &ctx, "git", "main", false, false, "normal")
            .await
            .unwrap();
        assert!(co.ok);

        // Soft delete should signal needs_force
        let del1 = delete_branch(None, &ctx, "git", "feat/demo", false, false)
            .await
            .unwrap();
        assert!(!del1.deleted);
        assert!(del1.needs_force);

        // Force delete succeeds and provides restored_sha
        let del2 = delete_branch(None, &ctx, "git", "feat/demo", false, true)
            .await
            .unwrap();
        assert!(del2.deleted);
        assert!(!del2.restored_sha.is_empty());

        // Restore deleted branch
        restore_branch(None, &ctx, "git", "feat/demo", &del2.restored_sha)
            .await
            .unwrap();

        // Create and delete annotated tag
        create_tag(
            None,
            &ctx,
            "git",
            "v1.0.0",
            Some("HEAD"),
            Some("Release 1.0"),
        )
        .await
        .unwrap();
        let snap = list_branches(None, &ctx, "git").await.unwrap();
        assert!(snap.local.iter().any(|b| b.name == "feat/demo"));
        assert!(snap
            .tags
            .iter()
            .any(|t| t.name == "v1.0.0" && t.is_annotated));

        delete_tag(None, &ctx, "git", "v1.0.0").await.unwrap();
    }
}
