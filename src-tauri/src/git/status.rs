use crate::error::AppResult;
use crate::git::runner::{run_git_checked, GitRunOptions};
use crate::project::context::ProjectContext;
use crate::state::AppState;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntry {
    pub path: String,
    pub orig_path: Option<String>,
    /// Semantic IDEA-like status relative to HEAD:
    /// "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted" | "typechanged"
    pub status: String,
    pub index_code: String,
    pub worktree_code: String,
    pub is_untracked: bool,
    pub is_staged: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSnapshot {
    pub is_git_repo: bool,
    pub branch: String,
    pub head_oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub is_detached: bool,
    pub is_unborn: bool,
    pub op_state: String, // "none" | "merge" | "rebase" | "cherry-pick" | "revert"
    pub entries: Vec<StatusEntry>,
    pub dir_statuses: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusChangedEvent {
    pub project_id: String,
    pub snapshot: StatusSnapshot,
}

impl StatusSnapshot {
    pub fn not_a_repo() -> Self {
        Self {
            is_git_repo: false,
            branch: String::new(),
            head_oid: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            is_detached: false,
            is_unborn: false,
            op_state: "none".to_string(),
            entries: Vec::new(),
            dir_statuses: BTreeMap::new(),
        }
    }
}

pub fn detect_op_state(git_dir: &Path) -> String {
    if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
        "rebase".to_string()
    } else if git_dir.join("MERGE_HEAD").exists() {
        "merge".to_string()
    } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
        "cherry-pick".to_string()
    } else if git_dir.join("REVERT_HEAD").exists() {
        "revert".to_string()
    } else {
        "none".to_string()
    }
}

pub fn parse_porcelain_v2_z(raw: &[u8], op_state: String) -> StatusSnapshot {
    let mut snapshot = StatusSnapshot {
        is_git_repo: true,
        branch: String::new(),
        head_oid: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        is_detached: false,
        is_unborn: false,
        op_state,
        entries: Vec::new(),
        dir_statuses: BTreeMap::new(),
    };

    let records: Vec<&[u8]> = raw.split(|&b| b == 0).collect();
    let mut i = 0usize;
    while i < records.len() {
        let rec = records[i];
        i += 1;
        if rec.is_empty() {
            continue;
        }
        let line = String::from_utf8_lossy(rec);

        if let Some(rest) = line.strip_prefix("# ") {
            if let Some(oid) = rest.strip_prefix("branch.oid ") {
                if oid == "(initial)" {
                    snapshot.is_unborn = true;
                } else {
                    snapshot.head_oid = Some(oid.to_string());
                }
            } else if let Some(head) = rest.strip_prefix("branch.head ") {
                if head == "(detached)" {
                    snapshot.is_detached = true;
                    snapshot.branch = snapshot
                        .head_oid
                        .as_deref()
                        .map(|o| o.chars().take(7).collect())
                        .unwrap_or_else(|| "HEAD".to_string());
                } else {
                    snapshot.branch = head.to_string();
                }
            } else if let Some(up) = rest.strip_prefix("branch.upstream ") {
                snapshot.upstream = Some(up.to_string());
            } else if let Some(ab) = rest.strip_prefix("branch.ab ") {
                let mut parts = ab.split_whitespace();
                if let Some(a) = parts.next().and_then(|s| s.strip_prefix('+')) {
                    snapshot.ahead = a.parse().unwrap_or(0);
                }
                if let Some(b) = parts.next().and_then(|s| s.strip_prefix('-')) {
                    snapshot.behind = b.parse().unwrap_or(0);
                }
            }
            continue;
        }

        if let Some(path) = line.strip_prefix("? ") {
            snapshot.entries.push(StatusEntry {
                path: path.to_string(),
                orig_path: None,
                status: "untracked".to_string(),
                index_code: "?".to_string(),
                worktree_code: "?".to_string(),
                is_untracked: true,
                is_staged: false,
            });
            continue;
        }

        if let Some(rest) = line.strip_prefix("1 ") {
            let parts: Vec<&str> = rest.splitn(8, ' ').collect();
            if parts.len() == 8 {
                let xy = parts[0];
                let path = parts[7];
                let mut chars = xy.chars();
                let x = chars.next().unwrap_or('.');
                let y = chars.next().unwrap_or('.');
                let status = classify_xy(x, y);
                snapshot.entries.push(StatusEntry {
                    path: path.to_string(),
                    orig_path: None,
                    status: status.to_string(),
                    index_code: x.to_string(),
                    worktree_code: y.to_string(),
                    is_untracked: false,
                    is_staged: x != '.',
                });
            }
            continue;
        }

        if let Some(rest) = line.strip_prefix("2 ") {
            let parts: Vec<&str> = rest.splitn(9, ' ').collect();
            let orig_path = if i < records.len() {
                let p = String::from_utf8_lossy(records[i]).into_owned();
                i += 1;
                if p.is_empty() {
                    None
                } else {
                    Some(p)
                }
            } else {
                None
            };
            if parts.len() == 9 {
                let xy = parts[0];
                let path = parts[8];
                let mut chars = xy.chars();
                let x = chars.next().unwrap_or('.');
                let y = chars.next().unwrap_or('.');
                let status = if x == 'C' || y == 'C' {
                    "copied"
                } else {
                    "renamed"
                };
                snapshot.entries.push(StatusEntry {
                    path: path.to_string(),
                    orig_path,
                    status: status.to_string(),
                    index_code: x.to_string(),
                    worktree_code: y.to_string(),
                    is_untracked: false,
                    is_staged: x != '.',
                });
            }
            continue;
        }

        if let Some(rest) = line.strip_prefix("u ") {
            let parts: Vec<&str> = rest.splitn(10, ' ').collect();
            if parts.len() == 10 {
                let xy = parts[0];
                let path = parts[9];
                let mut chars = xy.chars();
                let x = chars.next().unwrap_or('U');
                let y = chars.next().unwrap_or('U');
                snapshot.entries.push(StatusEntry {
                    path: path.to_string(),
                    orig_path: None,
                    status: "conflicted".to_string(),
                    index_code: x.to_string(),
                    worktree_code: y.to_string(),
                    is_untracked: false,
                    is_staged: false,
                });
            }
        }
    }

    let mut dirs_with_changes = BTreeSet::new();
    let mut dirs_with_conflicts = BTreeSet::new();
    for entry in &snapshot.entries {
        if entry.is_untracked {
            continue;
        }
        let mut cur = entry.path.as_str();
        while let Some(slash) = cur.rfind('/') {
            cur = &cur[..slash];
            if cur.is_empty() {
                break;
            }
            if entry.status == "conflicted" {
                dirs_with_conflicts.insert(cur.to_string());
            } else {
                dirs_with_changes.insert(cur.to_string());
            }
        }
    }
    for dir in dirs_with_changes {
        snapshot.dir_statuses.insert(dir, "modified".to_string());
    }
    for dir in dirs_with_conflicts {
        snapshot.dir_statuses.insert(dir, "conflicted".to_string());
    }

    snapshot
}

fn classify_xy(x: char, y: char) -> &'static str {
    if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
        return "conflicted";
    }
    if x == 'A' {
        return if y == 'D' { "deleted" } else { "added" };
    }
    if x == 'D' || y == 'D' {
        return "deleted";
    }
    if x == 'R' || y == 'R' {
        return "renamed";
    }
    if x == 'C' || y == 'C' {
        return "copied";
    }
    if x == 'T' || y == 'T' {
        return "typechanged";
    }
    "modified"
}

pub async fn get_status(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
) -> AppResult<StatusSnapshot> {
    let Some(git_dir) = ctx.git_dir() else {
        let snap = StatusSnapshot::not_a_repo();
        *ctx.status_cache.write() = Some(snap.clone());
        return Ok(snap);
    };
    if git_exe.trim().is_empty() {
        let snap = StatusSnapshot::not_a_repo();
        *ctx.status_cache.write() = Some(snap.clone());
        return Ok(snap);
    }

    let access_root = ctx.access_root();
    let out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--ignored=no",
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "获取 Git 状态失败",
    )
    .await?;

    let op_state = detect_op_state(&git_dir);
    let snapshot = parse_porcelain_v2_z(&out.stdout, op_state);
    *ctx.status_cache.write() = Some(snapshot.clone());
    Ok(snapshot)
}

pub async fn refresh_status_and_emit(
    app: &AppHandle,
    ctx: &Arc<ProjectContext>,
) -> AppResult<StatusSnapshot> {
    let _guard = ctx.status_refresh_lock.lock().await;
    let state = app.state::<AppState>();
    let Some(git_exe) = state.git_executable() else {
        let snap = StatusSnapshot::not_a_repo();
        *ctx.status_cache.write() = Some(snap.clone());
        return Ok(snap);
    };
    if !ctx.is_git_repo() {
        let snap = StatusSnapshot::not_a_repo();
        *ctx.status_cache.write() = Some(snap.clone());
        return Ok(snap);
    }

    let snapshot = get_status(Some(app), ctx, &git_exe).await?;
    let _ = app.emit_to(
        "main",
        "git://status-changed",
        StatusChangedEvent {
            project_id: ctx.id.clone(),
            snapshot: snapshot.clone(),
        },
    );

    // Update cached sidebar metadata (branch, ahead/behind, change count)
    let tracked_changes = snapshot.entries.iter().filter(|e| !e.is_untracked).count();
    let branch_opt = if snapshot.branch.is_empty() {
        None
    } else {
        Some(snapshot.branch.clone())
    };
    if state.workspace.update_project_git_cache(
        &ctx.id,
        branch_opt,
        Some(snapshot.ahead),
        Some(snapshot.behind),
        Some(tracked_changes),
    ) {
        state.emit_workspace_changed(app);
    }

    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2_z_with_renames_and_chinese_paths() {
        let mut raw = Vec::new();
        raw.extend_from_slice(b"# branch.oid 0123456789abcdef\0");
        raw.extend_from_slice(b"# branch.head main\0");
        raw.extend_from_slice(b"# branch.upstream origin/main\0");
        raw.extend_from_slice(b"# branch.ab +2 -1\0");
        raw.extend_from_slice(
            b"1 .M N... 100644 100644 100644 aaa bbb src/\xe4\xb8\xad\xe6\x96\x87 file.rs\0",
        );
        raw.extend_from_slice(
            b"2 R. N... 100644 100644 100644 aaa bbb R100 src/new_name.rs\0src/old_name.rs\0",
        );
        raw.extend_from_slice(b"? notes/todo.md\0");

        let snap = parse_porcelain_v2_z(&raw, "none".to_string());
        assert_eq!(snap.branch, "main");
        assert_eq!(snap.upstream.as_deref(), Some("origin/main"));
        assert_eq!(snap.ahead, 2);
        assert_eq!(snap.behind, 1);
        assert_eq!(snap.entries.len(), 3);
        assert_eq!(snap.entries[0].path, "src/中文 file.rs");
        assert_eq!(snap.entries[0].status, "modified");
        assert_eq!(snap.entries[1].status, "renamed");
        assert_eq!(
            snap.entries[1].orig_path.as_deref(),
            Some("src/old_name.rs")
        );
        assert_eq!(snap.entries[2].status, "untracked");
        assert_eq!(
            snap.dir_statuses.get("src").map(String::as_str),
            Some("modified")
        );
    }
}
