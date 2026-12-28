use crate::diff::compute_three_way_merge;
use crate::error::{AppError, AppResult};
use crate::fs::encoding::{decode_bytes, encode_text};
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::branch::GitOpResult;
use crate::git::log::build_hammer_git_editor_cmd;
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::git::status::{detect_op_state, refresh_status_and_emit};
use crate::project::context::ProjectContext;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFile {
    pub path: String,
    pub status_code: String,
    pub ours_state: String,
    pub theirs_state: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeVersions {
    pub rel_path: String,
    pub base: String,
    pub ours: String,
    pub theirs: String,
    pub base_exists: bool,
    pub ours_exists: bool,
    pub theirs_exists: bool,
    pub encoding: String,
    pub has_bom: bool,
    pub eol: String,
    pub chunks: Vec<crate::diff::MergeChunk>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebasePlanCommit {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub date: String,
    pub subject: String,
    pub full_message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebaseTodoItem {
    pub sha: String,
    /// "pick" | "reword" | "edit" | "squash" | "fixup" | "drop"
    pub action: String,
    pub new_message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveRebaseRequest {
    pub base_sha: String,
    pub items: Vec<RebaseTodoItem>,
}

fn describe_conflict_code(c: char) -> &'static str {
    match c {
        'A' => "新增",
        'D' => "删除",
        'U' => "修改",
        _ => "修改",
    }
}

async fn emit_after_op(app: Option<&AppHandle>, ctx: &Arc<ProjectContext>) {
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

pub async fn git_op_control(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    action: &str, // "continue" | "abort" | "skip"
) -> AppResult<GitOpResult> {
    let Some(git_dir) = ctx.git_dir() else {
        return Err(AppError::new("NOT_A_REPO", "当前目录不是 Git 仓库"));
    };
    let op = detect_op_state(&git_dir);
    if op == "none" {
        return Err(AppError::new(
            "NO_OP_IN_PROGRESS",
            "当前没有进行中的 Git 操作",
        ));
    }

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let flag = match action {
        "continue" => "--continue",
        "abort" => "--abort",
        "skip" => "--skip",
        _ => return Err(AppError::new("INVALID_ACTION", "不支持的操作类型")),
    };

    if action == "skip" && op == "merge" {
        return Err(AppError::new("UNSUPPORTED", "合并操作不支持跳过"));
    }

    // Use a no-op editor env so `--continue` uses Git's prepared message without opening vim/notepad
    let noop_dir = std::env::temp_dir().join(format!("hammer-noop-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&noop_dir)?;
    let _cleanup = TempGuard(noop_dir.clone());
    let exe = std::env::current_exe().map_err(|e| AppError::io("无法定位 Hammer 可执行文件", e))?;
    let noop_editor = format!(
        "\"{}\" --git-editor-noop",
        exe.to_string_lossy().replace('\\', "/")
    );

    let out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &[&op, flag],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            env: vec![("GIT_EDITOR".to_string(), noop_editor)],
            ..Default::default()
        },
    )
    .await?;

    emit_after_op(app, ctx).await;

    let combined = out.combined_output();
    if out.exit_code == 0 {
        let label = match action {
            "continue" => "已继续并完成操作",
            "abort" => "已中止操作并恢复现场",
            "skip" => "已跳过当前冲突提交",
            _ => "操作已完成",
        };
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: label.to_string(),
            output: combined,
        });
    }

    let low = combined.to_ascii_lowercase();
    if low.contains("conflict") || low.contains("unmerged") || low.contains("could not apply") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "仍存在未解决的冲突，请解决后再继续".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("执行 Git 操作失败", combined))
}

pub async fn list_conflicts(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
) -> AppResult<Vec<ConflictFile>> {
    let access_root = ctx.access_root();
    let out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["status", "--porcelain=v2", "-z", "--untracked-files=no"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "获取冲突列表失败",
    )
    .await?;

    let mut conflicts = Vec::new();
    for rec in out.stdout.split(|&b| b == 0) {
        if rec.is_empty() {
            continue;
        }
        let line = String::from_utf8_lossy(rec);
        if let Some(rest) = line.strip_prefix("u ") {
            let parts: Vec<&str> = rest.splitn(10, ' ').collect();
            if parts.len() == 10 {
                let xy = parts[0];
                let mut chars = xy.chars();
                let x = chars.next().unwrap_or('U');
                let y = chars.next().unwrap_or('U');
                conflicts.push(ConflictFile {
                    path: parts[9].to_string(),
                    status_code: xy.to_string(),
                    ours_state: describe_conflict_code(x).to_string(),
                    theirs_state: describe_conflict_code(y).to_string(),
                });
            }
        }
    }
    Ok(conflicts)
}

async fn read_stage_blob(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    stage: u8,
    rel_path: &str,
) -> AppResult<Option<(String, String, bool, String)>> {
    let spec = format!(":{stage}:{rel_path}");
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
        return Ok(None);
    }
    let decoded = decode_bytes(&out.stdout, None)?;
    Ok(Some((
        decoded.text,
        decoded.encoding,
        decoded.has_bom,
        decoded.eol,
    )))
}

pub async fn get_merge_versions(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    rel_path: &str,
) -> AppResult<MergeVersions> {
    let base_res = read_stage_blob(app, ctx, git_exe, 1, rel_path).await?;
    let ours_res = read_stage_blob(app, ctx, git_exe, 2, rel_path).await?;
    let theirs_res = read_stage_blob(app, ctx, git_exe, 3, rel_path).await?;

    let (encoding, has_bom, eol) = ours_res
        .as_ref()
        .or(base_res.as_ref())
        .or(theirs_res.as_ref())
        .map(|(_, enc, bom, eol)| (enc.clone(), *bom, eol.clone()))
        .unwrap_or_else(|| ("UTF-8".to_string(), false, "LF".to_string()));

    let base = base_res.as_ref().map(|x| x.0.clone()).unwrap_or_default();
    let ours = ours_res.as_ref().map(|x| x.0.clone()).unwrap_or_default();
    let theirs = theirs_res.as_ref().map(|x| x.0.clone()).unwrap_or_default();
    let chunks = compute_three_way_merge(&base, &ours, &theirs);

    Ok(MergeVersions {
        rel_path: rel_path.to_string(),
        base,
        ours,
        theirs,
        base_exists: base_res.is_some(),
        ours_exists: ours_res.is_some(),
        theirs_exists: theirs_res.is_some(),
        encoding,
        has_bom,
        eol,
        chunks,
    })
}

pub async fn accept_conflict_side(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    rel_path: &str,
    side: &str, // "ours" | "theirs"
) -> AppResult<()> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let stage = if side == "theirs" { 3u8 } else { 2u8 };
    let exists_in_side = read_stage_blob(app, ctx, git_exe, stage, rel_path)
        .await?
        .is_some();

    if exists_in_side {
        let side_flag = if side == "theirs" {
            "--theirs"
        } else {
            "--ours"
        };
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["checkout", side_flag, "--", rel_path],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "采用冲突版本失败",
        )
        .await?;
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["add", "--", rel_path],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "标记冲突已解决失败",
        )
        .await?;
    } else {
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["rm", "-f", "--", rel_path],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "移除冲突文件失败",
        )
        .await?;
    }

    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn resolve_conflict(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    rel_path: &str,
    content: &str,
    encoding: &str,
    has_bom: bool,
    eol: &str,
) -> AppResult<()> {
    let abs = ctx.resolve_safe_path(rel_path)?;
    let bytes = encode_text(content, encoding, has_bom, eol)?;
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&abs, bytes)?;

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["add", "--", rel_path],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "标记冲突已解决失败",
    )
    .await?;

    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
    }
    Ok(())
}

pub async fn get_interactive_rebase_plan(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    base_sha: &str,
) -> AppResult<Vec<RebasePlanCommit>> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let parent_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--verify", &format!("{base_sha}^")],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let range = if parent_out.exit_code == 0 {
        format!("{}..HEAD", parent_out.stdout_str().trim())
    } else {
        "HEAD".to_string()
    };

    let out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &[
            "log",
            "--reverse",
            "-z",
            "--format=%H%x1f%h%x1f%an%x1f%ai%x1f%s%x1f%B",
            &range,
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "读取交互式变基提交列表失败",
    )
    .await?;

    let mut list = Vec::new();
    for rec in out.stdout.split(|&b| b == 0) {
        if rec.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(rec);
        let cols: Vec<&str> = text.splitn(6, '\x1f').collect();
        if cols.len() >= 6 {
            list.push(RebasePlanCommit {
                sha: cols[0].trim().to_string(),
                short_sha: cols[1].trim().to_string(),
                author: cols[2].to_string(),
                date: cols[3].to_string(),
                subject: cols[4].to_string(),
                full_message: cols[5].trim_end_matches(['\r', '\n']).to_string(),
            });
        }
    }
    Ok(list)
}

pub async fn run_interactive_rebase(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    req: InteractiveRebaseRequest,
) -> AppResult<GitOpResult> {
    if req.items.is_empty() {
        return Err(AppError::new("EMPTY_REBASE", "变基提交列表不能为空"));
    }

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let parent_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--verify", &format!("{}^", req.base_sha)],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let base_arg = if parent_out.exit_code == 0 {
        parent_out.stdout_str().trim().to_string()
    } else {
        "--root".to_string()
    };

    let temp_dir = std::env::temp_dir().join(format!("hammer-irebase-{}", uuid::Uuid::new_v4()));
    let queue_dir = temp_dir.join("msg-queue");
    std::fs::create_dir_all(&queue_dir)?;
    let _cleanup = TempGuard(temp_dir.clone());

    let mut todo_lines = Vec::new();
    let mut queue_idx = 0usize;

    for item in &req.items {
        let act = match item.action.as_str() {
            "pick" | "reword" | "edit" | "squash" | "fixup" | "drop" => item.action.as_str(),
            _ => "pick",
        };
        todo_lines.push(format!("{act} {}", item.sha));

        if act == "reword" {
            let msg = item.new_message.clone().unwrap_or_default();
            std::fs::write(
                queue_dir.join(format!("{queue_idx:04}.txt")),
                msg.as_bytes(),
            )?;
            queue_idx += 1;
        }
    }

    let todo_file = temp_dir.join("TODO");
    std::fs::write(&todo_file, todo_lines.join("\n"))?;
    let seq_editor = build_hammer_git_editor_cmd(&todo_file)?;

    let exe = std::env::current_exe().map_err(|e| AppError::io("无法定位 Hammer 可执行文件", e))?;
    let msg_editor = format!(
        "\"{}\" --git-editor-queue \"{}\"",
        exe.to_string_lossy().replace('\\', "/"),
        queue_dir.to_string_lossy().replace('\\', "/")
    );

    let mut args = vec!["rebase", "-i"];
    if base_arg == "--root" {
        args.push("--root");
    } else {
        args.push(&base_arg);
    }

    let out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &args,
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            env: vec![
                ("GIT_SEQUENCE_EDITOR".to_string(), seq_editor),
                ("GIT_EDITOR".to_string(), msg_editor),
            ],
            ..Default::default()
        },
    )
    .await?;

    emit_after_op(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: "交互式变基已完成".to_string(),
            output: combined,
        });
    }
    let low = combined.to_ascii_lowercase();
    if low.contains("conflict") || low.contains("stopped at") || low.contains("could not apply") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "交互式变基暂停（存在冲突或 edit 断点），处理后可点击「继续」".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("交互式变基失败", combined))
}

struct TempGuard(std::path::PathBuf);
impl Drop for TempGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::branch::{
        checkout_target, create_branch, merge_into_current, CreateBranchRequest,
    };
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use tempfile::TempDir;

    #[tokio::test]
    async fn merge_conflict_resolve_and_continue_workflow() {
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

        std::fs::write(root.join("shared.txt"), "line1\nbase\nline3\n").unwrap();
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
            &["commit", "-m", "base"],
            GitRunOptions::default(),
            "c1",
        )
        .await
        .unwrap();

        let git_env = detect_git_env(None).await;
        let detected = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test-merge".to_string(),
            root.clone(),
            detected,
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        create_branch(
            None,
            &ctx,
            "git",
            CreateBranchRequest {
                name: "other".to_string(),
                start_point: None,
                checkout: true,
            },
        )
        .await
        .unwrap();
        std::fs::write(root.join("shared.txt"), "line1\ntheirs\nline3\n").unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["commit", "-am", "theirs"],
            GitRunOptions::default(),
            "c2",
        )
        .await
        .unwrap();

        checkout_target(None, &ctx, "git", "main", false, false, "normal")
            .await
            .unwrap();
        std::fs::write(root.join("shared.txt"), "line1\nours\nline3\n").unwrap();
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["commit", "-am", "ours"],
            GitRunOptions::default(),
            "c3",
        )
        .await
        .unwrap();

        let merge_res = merge_into_current(None, &ctx, "git", "other")
            .await
            .unwrap();
        assert!(merge_res.has_conflicts);

        let conflicts = list_conflicts(None, &ctx, "git").await.unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].path, "shared.txt");

        let versions = get_merge_versions(None, &ctx, "git", "shared.txt")
            .await
            .unwrap();
        assert!(versions.base.contains("base"));
        assert!(versions.ours.contains("ours"));
        assert!(versions.theirs.contains("theirs"));
        assert!(versions.chunks.iter().any(|c| c.kind == "conflict"));

        resolve_conflict(
            None,
            &ctx,
            "git",
            "shared.txt",
            "line1\nours+theirs\nline3\n",
            "UTF-8",
            false,
            "LF",
        )
        .await
        .unwrap();

        let remaining = list_conflicts(None, &ctx, "git").await.unwrap();
        assert!(remaining.is_empty());

        // Abort or verify state (in test binary `current_exe` is test harness, so complete merge via commit)
        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["commit", "--no-edit"],
            GitRunOptions::default(),
            "finish merge",
        )
        .await
        .unwrap();
        assert_eq!(detect_op_state(&ctx.git_dir().unwrap()), "none");
    }
}
