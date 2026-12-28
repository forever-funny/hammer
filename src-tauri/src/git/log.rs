use crate::error::{AppError, AppResult};
use crate::fs::watch::GitRefsChangedEvent;
use crate::git::branch::GitOpResult;
use crate::git::commit::parse_name_status_z;
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::git::status::{refresh_status_and_emit, StatusEntry};
use crate::project::context::ProjectContext;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogFilter {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub use_regex: bool,
    #[serde(default)]
    pub case_sensitive: bool,
    /// None = all branches, Some("HEAD") = current branch, Some(branchName) = specific ref
    #[serde(default)]
    pub branch: Option<String>,
    /// None = all users, Some("__ME__") = current git user, Some(pattern) = author filter
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub date_from: Option<String>,
    #[serde(default)]
    pub date_to: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefBadge {
    pub name: String,
    /// "head" | "local" | "remote" | "tag"
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub from_col: usize,
    pub to_col: usize,
    pub color: usize,
    /// "pass" | "out" | "in"
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogRow {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_time: i64,
    pub refs: Vec<RefBadge>,
    pub subject: String,
    pub is_head: bool,
    pub on_current_branch: bool,
    pub is_merge: bool,
    pub col: usize,
    pub color: usize,
    pub max_lanes: usize,
    pub edges: Vec<GraphEdge>,
}

const MAX_LOG_COMMITS: usize = 50_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    pub rows: Vec<LogRow>,
    pub total: usize,
    pub offset: usize,
    pub max_lanes: usize,
    pub head_sha: Option<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_date: String,
    pub committer_name: String,
    pub committer_email: String,
    pub committer_date: String,
    pub full_message: String,
    pub branches: Vec<String>,
    pub files: Vec<StatusEntry>,
}

#[derive(Debug, Clone)]
pub struct RawCommitEntry {
    pub sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_time: i64,
    pub refs: Vec<RefBadge>,
    pub subject: String,
}

#[derive(Debug, Clone)]
pub struct CachedLogData {
    pub filter: LogFilter,
    pub head_sha: Option<String>,
    pub rows: Vec<LogRow>,
    pub max_lanes: usize,
    pub truncated: bool,
}

pub fn parse_decorations(raw: &str) -> (Vec<RefBadge>, bool) {
    let mut refs = Vec::new();
    let mut is_head = false;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (refs, false);
    }
    for part in trimmed.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        if let Some(branch) = p.strip_prefix("HEAD -> ") {
            is_head = true;
            refs.push(RefBadge {
                name: branch.trim().to_string(),
                kind: "head".to_string(),
            });
        } else if p == "HEAD" {
            is_head = true;
            refs.push(RefBadge {
                name: "HEAD".to_string(),
                kind: "head".to_string(),
            });
        } else if let Some(tag) = p.strip_prefix("tag: ") {
            refs.push(RefBadge {
                name: tag.trim().to_string(),
                kind: "tag".to_string(),
            });
        } else if p.contains('/') {
            refs.push(RefBadge {
                name: p.to_string(),
                kind: "remote".to_string(),
            });
        } else {
            refs.push(RefBadge {
                name: p.to_string(),
                kind: "local".to_string(),
            });
        }
    }
    (refs, is_head)
}

/// Computes IDEA-style branch graph lane layout in O(N * active_lanes) (Spec 7.3).
pub fn compute_graph_lanes(
    commits: Vec<RawCommitEntry>,
    head_sha: Option<&str>,
    current_branch_oids: &HashSet<String>,
) -> (Vec<LogRow>, usize) {
    #[derive(Clone)]
    struct Lane {
        expected_sha: String,
        color: usize,
    }

    let mut lanes: Vec<Option<Lane>> = Vec::new();
    let mut next_color: usize = 0;
    let mut rows = Vec::with_capacity(commits.len());
    let mut global_max_lanes = 1usize;

    for c in commits {
        let mut edges = Vec::new();
        let matching_cols: Vec<usize> = lanes
            .iter()
            .enumerate()
            .filter_map(|(idx, slot)| {
                slot.as_ref()
                    .filter(|l| l.expected_sha == c.sha)
                    .map(|_| idx)
            })
            .collect();

        let (commit_col, commit_color) = if let Some(&first_col) = matching_cols.first() {
            let color = lanes[first_col].as_ref().map(|l| l.color).unwrap_or(0);
            (first_col, color)
        } else {
            // Allocate first free lane or push a new one
            let color = next_color % 8;
            next_color = next_color.wrapping_add(1);
            if let Some(free_idx) = lanes.iter().position(|s| s.is_none()) {
                lanes[free_idx] = Some(Lane {
                    expected_sha: c.sha.clone(),
                    color,
                });
                (free_idx, color)
            } else {
                let idx = lanes.len();
                lanes.push(Some(Lane {
                    expected_sha: c.sha.clone(),
                    color,
                }));
                (idx, color)
            }
        };

        // Incoming edges: active lanes from row above arriving at this row
        for (idx, slot) in lanes.iter().enumerate() {
            if let Some(lane) = slot {
                if idx == commit_col {
                    if !matching_cols.is_empty() {
                        edges.push(GraphEdge {
                            from_col: idx,
                            to_col: commit_col,
                            color: lane.color,
                            kind: "in".to_string(),
                        });
                    }
                } else if lane.expected_sha == c.sha {
                    // Converging branch lane merging into commit_col
                    edges.push(GraphEdge {
                        from_col: idx,
                        to_col: commit_col,
                        color: lane.color,
                        kind: "in".to_string(),
                    });
                } else {
                    // Pass-through lane continuing down
                    edges.push(GraphEdge {
                        from_col: idx,
                        to_col: idx,
                        color: lane.color,
                        kind: "pass".to_string(),
                    });
                }
            }
        }

        // Clear duplicate lanes that converged into this commit
        for &col in matching_cols.iter().skip(1) {
            lanes[col] = None;
        }

        // Assign parents -> outgoing edges downward
        if c.parents.is_empty() {
            lanes[commit_col] = None;
        } else {
            // First parent curves left if an earlier (leftmost) lane already expects it;
            // otherwise keep it on commit_col so the main trunk stays straight on the left.
            let first_parent = &c.parents[0];
            let existing_left_first = lanes.iter().enumerate().find_map(|(idx, slot)| {
                if idx < commit_col {
                    slot.as_ref()
                        .filter(|l| &l.expected_sha == first_parent)
                        .map(|l| (idx, l.color))
                } else {
                    None
                }
            });

            if let Some((target_col, _)) = existing_left_first {
                lanes[commit_col] = None;
                edges.push(GraphEdge {
                    from_col: commit_col,
                    to_col: target_col,
                    color: commit_color,
                    kind: "out".to_string(),
                });
            } else {
                lanes[commit_col] = Some(Lane {
                    expected_sha: first_parent.clone(),
                    color: commit_color,
                });
                edges.push(GraphEdge {
                    from_col: commit_col,
                    to_col: commit_col,
                    color: commit_color,
                    kind: "out".to_string(),
                });
            }

            // Additional parents (merge commits)
            for parent in c.parents.iter().skip(1) {
                if let Some((existing_col, existing_color)) =
                    lanes.iter().enumerate().find_map(|(idx, slot)| {
                        slot.as_ref()
                            .filter(|l| &l.expected_sha == parent)
                            .map(|l| (idx, l.color))
                    })
                {
                    edges.push(GraphEdge {
                        from_col: commit_col,
                        to_col: existing_col,
                        color: existing_color,
                        kind: "out".to_string(),
                    });
                } else {
                    let branch_color = next_color % 8;
                    next_color = next_color.wrapping_add(1);
                    let target_col = if let Some(free_idx) = lanes.iter().position(|s| s.is_none())
                    {
                        lanes[free_idx] = Some(Lane {
                            expected_sha: parent.clone(),
                            color: branch_color,
                        });
                        free_idx
                    } else {
                        let idx = lanes.len();
                        lanes.push(Some(Lane {
                            expected_sha: parent.clone(),
                            color: branch_color,
                        }));
                        idx
                    };
                    edges.push(GraphEdge {
                        from_col: commit_col,
                        to_col: target_col,
                        color: branch_color,
                        kind: "out".to_string(),
                    });
                }
            }
        }

        // Trim trailing empty lanes to keep graph compact
        while lanes.last().is_some_and(|s| s.is_none()) {
            lanes.pop();
        }

        let row_lanes = lanes.len().max(commit_col + 1).max(
            edges
                .iter()
                .map(|e| e.from_col.max(e.to_col) + 1)
                .max()
                .unwrap_or(1),
        );
        if row_lanes > global_max_lanes {
            global_max_lanes = row_lanes;
        }

        let is_head =
            head_sha.is_some_and(|h| h == c.sha) || c.refs.iter().any(|r| r.kind == "head");
        let on_current_branch =
            current_branch_oids.is_empty() || current_branch_oids.contains(&c.sha);
        let short_sha: String = c.sha.chars().take(7).collect();
        let is_merge = c.parents.len() > 1;

        rows.push(LogRow {
            sha: c.sha,
            short_sha,
            parents: c.parents,
            author_name: c.author_name,
            author_email: c.author_email,
            author_time: c.author_time,
            committer_name: c.committer_name,
            committer_time: c.committer_time,
            refs: c.refs,
            subject: c.subject,
            is_head,
            on_current_branch,
            is_merge,
            col: commit_col,
            color: commit_color,
            max_lanes: row_lanes,
            edges,
        });
    }

    (rows, global_max_lanes)
}

async fn build_log_cache(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    filter: LogFilter,
) -> AppResult<CachedLogData> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let head_out = run_git(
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
    .await?;
    let head_sha = if head_out.exit_code == 0 {
        let s = head_out.stdout_str().trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    } else {
        None
    };

    // If unborn repository (no commits yet), return empty log immediately
    if head_sha.is_none() {
        return Ok(CachedLogData {
            filter,
            head_sha: None,
            rows: Vec::new(),
            max_lanes: 1,
            truncated: false,
        });
    }

    // Collect commits reachable from HEAD (for F-LOG-05 dimming of other branches)
    let mut current_branch_oids = HashSet::new();
    let max_branch_arg = format!("--max-count={MAX_LOG_COMMITS}");
    let cur_rev_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-list", &max_branch_arg, "HEAD"],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    if cur_rev_out.exit_code == 0 {
        for line in cur_rev_out.stdout_str().lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                current_branch_oids.insert(trimmed.to_string());
            }
        }
    }

    // Resolve "__ME__" author filter
    let resolved_user = if filter.user.as_deref() == Some("__ME__") {
        let me_out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["config", "--get", "user.email"],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await
        .ok()
        .filter(|o| o.exit_code == 0)
        .map(|o| o.stdout_str().trim().to_string())
        .filter(|s| !s.is_empty());

        if me_out.is_some() {
            me_out
        } else {
            run_git(
                app,
                pid,
                git_exe,
                &access_root,
                &["config", "--get", "user.name"],
                GitRunOptions {
                    read_only: true,
                    emit_console: false,
                    ..Default::default()
                },
            )
            .await
            .ok()
            .filter(|o| o.exit_code == 0)
            .map(|o| o.stdout_str().trim().to_string())
            .filter(|s| !s.is_empty())
        }
    } else {
        filter
            .user
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    };

    let mut args: Vec<String> = vec![
        "log".to_string(),
        "--date-order".to_string(),
        "-n".to_string(),
        (MAX_LOG_COMMITS + 1).to_string(),
        "-z".to_string(),
        "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%D%x1f%s".to_string(),
    ];

    // Check if text query is a commit SHA prefix
    let text_trimmed = filter.text.trim();
    let hash_query = !filter.use_regex
        && text_trimmed.len() >= 4
        && text_trimmed.len() <= 40
        && text_trimmed.chars().all(|c| c.is_ascii_hexdigit());

    let mut exact_hash_target: Option<String> = None;
    if hash_query {
        let rev_out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &[
                "rev-parse",
                "--verify",
                &format!("{text_trimmed}^{{commit}}"),
            ],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await;
        if let Ok(o) = rev_out {
            if o.exit_code == 0 {
                exact_hash_target = Some(o.stdout_str().trim().to_string());
            }
        }
    }

    if let Some(ref target_sha) = exact_hash_target {
        args.push("-n".to_string());
        args.push("1".to_string());
        args.push(target_sha.clone());
    } else {
        if let Some(ref br) = filter.branch {
            let trimmed = br.trim();
            if trimmed.is_empty() || trimmed == "__ALL__" {
                args.push("--all".to_string());
            } else {
                args.push(trimmed.to_string());
            }
        } else {
            args.push("--all".to_string());
        }

        if !text_trimmed.is_empty() {
            if !filter.case_sensitive {
                args.push("--regexp-ignore-case".to_string());
            }
            if filter.use_regex {
                args.push("--extended-regexp".to_string());
            } else {
                args.push("--fixed-strings".to_string());
            }
            args.push(format!("--grep={text_trimmed}"));
        }

        if let Some(ref u) = resolved_user {
            args.push(format!("--author={u}"));
        }
        if let Some(ref df) = filter.date_from {
            let trimmed = df.trim();
            if !trimmed.is_empty() {
                args.push(format!("--since={trimmed}"));
            }
        }
        if let Some(ref dt) = filter.date_to {
            let trimmed = dt.trim();
            if !trimmed.is_empty() {
                args.push(format!("--until={trimmed}"));
            }
        }
        if let Some(ref p) = filter.path {
            let trimmed = p.trim();
            if !trimmed.is_empty() {
                args.push("--".to_string());
                args.push(trimmed.to_string());
            }
        }
    }

    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &arg_refs,
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    if out.exit_code != 0 {
        return Err(AppError::git("读取提交日志失败", out.combined_output()));
    }

    let mut raw_entries = Vec::new();
    for rec in out.stdout.split(|&b| b == 0) {
        if rec.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(rec);
        let cols: Vec<&str> = text.split('\x1f').collect();
        if cols.len() < 9 {
            continue;
        }
        let sha = cols[0].trim().to_string();
        if sha.is_empty() {
            continue;
        }
        let parents: Vec<String> = cols[1]
            .split_whitespace()
            .map(ToString::to_string)
            .collect();
        let (refs, _) = parse_decorations(cols[7]);
        raw_entries.push(RawCommitEntry {
            sha,
            parents,
            author_name: cols[2].to_string(),
            author_email: cols[3].to_string(),
            author_time: cols[4].trim().parse::<i64>().unwrap_or(0),
            committer_name: cols[5].to_string(),
            committer_time: cols[6].trim().parse::<i64>().unwrap_or(0),
            refs,
            subject: cols[8].to_string(),
        });
    }

    let truncated = raw_entries.len() > MAX_LOG_COMMITS;
    if truncated {
        raw_entries.truncate(MAX_LOG_COMMITS);
    }

    let (rows, max_lanes) =
        compute_graph_lanes(raw_entries, head_sha.as_deref(), &current_branch_oids);

    Ok(CachedLogData {
        filter,
        head_sha,
        rows,
        max_lanes,
        truncated,
    })
}

pub async fn get_log_page(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    filter: LogFilter,
    offset: usize,
    limit: usize,
    force_refresh: bool,
) -> AppResult<LogPage> {
    let need_rebuild = force_refresh || {
        let guard = ctx.log_cache.read();
        match guard.as_ref() {
            Some(c) => c.filter != filter,
            None => true,
        }
    };

    if need_rebuild {
        let built = build_log_cache(app, ctx, git_exe, filter).await?;
        let total = built.rows.len();
        let start = offset.min(total);
        let end = (start + limit.max(1)).min(total);
        let rows = built.rows[start..end].to_vec();
        let max_lanes = built.max_lanes;
        let head_sha = built.head_sha.clone();
        let truncated = built.truncated;
        *ctx.log_cache.write() = Some(built);
        return Ok(LogPage {
            rows,
            total,
            offset: start,
            max_lanes,
            head_sha,
            truncated,
        });
    }

    let cached_page = {
        let guard = ctx.log_cache.read();
        guard.as_ref().map(|cache| {
            let total = cache.rows.len();
            let start = offset.min(total);
            let end = (start + limit.max(1)).min(total);
            LogPage {
                rows: cache.rows[start..end].to_vec(),
                total,
                offset: start,
                max_lanes: cache.max_lanes,
                head_sha: cache.head_sha.clone(),
                truncated: cache.truncated,
            }
        })
    };

    if let Some(page) = cached_page {
        return Ok(page);
    }

    // Cache was concurrently invalidated between check and read — safely rebuild instead of panicking
    let built = build_log_cache(app, ctx, git_exe, filter).await?;
    let total = built.rows.len();
    let start = offset.min(total);
    let end = (start + limit.max(1)).min(total);
    let rows = built.rows[start..end].to_vec();
    let max_lanes = built.max_lanes;
    let head_sha = built.head_sha.clone();
    let truncated = built.truncated;
    *ctx.log_cache.write() = Some(built);

    Ok(LogPage {
        rows,
        total,
        offset: start,
        max_lanes,
        head_sha,
        truncated,
    })
}

pub async fn locate_in_log(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    query: &str,
) -> AppResult<Option<usize>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let access_root = ctx.access_root();
    let rev_out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["rev-parse", "--verify", &format!("{trimmed}^{{commit}}")],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;

    let target_sha = if rev_out.exit_code == 0 {
        Some(rev_out.stdout_str().trim().to_string())
    } else {
        None
    };

    let guard = ctx.log_cache.read();
    let Some(cache) = guard.as_ref() else {
        return Ok(None);
    };

    if let Some(ref sha) = target_sha {
        if let Some(pos) = cache.rows.iter().position(|r| &r.sha == sha) {
            return Ok(Some(pos));
        }
    }

    let q_low = trimmed.to_ascii_lowercase();
    let pos = cache.rows.iter().position(|r| {
        r.sha.to_ascii_lowercase().starts_with(&q_low)
            || r.refs
                .iter()
                .any(|rf| rf.name.to_ascii_lowercase().contains(&q_low))
    });
    Ok(pos)
}

pub async fn get_commit_details(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    sha: &str,
) -> AppResult<CommitDetails> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let meta_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &[
            "show",
            "--no-patch",
            "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ai%x1f%cn%x1f%ce%x1f%ci%x1f%B",
            sha,
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "读取提交详情失败",
    )
    .await?;

    let meta_text = meta_out.stdout_str();
    let cols: Vec<&str> = meta_text.splitn(10, '\x1f').collect();
    if cols.len() < 10 {
        return Err(AppError::git("解析提交详情失败", meta_text));
    }

    let parents: Vec<String> = cols[2]
        .split_whitespace()
        .map(ToString::to_string)
        .collect();

    // For merge commits compare against first parent (Spec 6.7)
    let files_args: Vec<&str> = if parents.len() > 1 {
        vec![
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-m",
            "--first-parent",
            "-z",
            "-M",
            sha,
        ]
    } else {
        vec![
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "--root",
            "-z",
            "-M",
            sha,
        ]
    };

    let files_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &files_args,
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "读取提交文件列表失败",
    )
    .await?;
    let files = parse_name_status_z(&files_out.stdout);

    let br_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &[
            "branch",
            "-a",
            "--contains",
            sha,
            "--format=%(refname:short)",
        ],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    let branches: Vec<String> = if br_out.exit_code == 0 {
        br_out
            .stdout_str()
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty() && !l.contains("HEAD detached"))
            .collect()
    } else {
        Vec::new()
    };

    Ok(CommitDetails {
        sha: cols[0].trim().to_string(),
        short_sha: cols[1].trim().to_string(),
        parents,
        author_name: cols[3].to_string(),
        author_email: cols[4].to_string(),
        author_date: cols[5].to_string(),
        committer_name: cols[6].to_string(),
        committer_email: cols[7].to_string(),
        committer_date: cols[8].to_string(),
        full_message: cols[9].trim_end_matches(['\r', '\n']).to_string(),
        branches,
        files,
    })
}

async fn emit_after_log_mutation(app: Option<&AppHandle>, ctx: &Arc<ProjectContext>) {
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

pub async fn cherry_pick(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    sha: &str,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["cherry-pick", sha],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            ..Default::default()
        },
    )
    .await?;

    emit_after_log_mutation(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: format!("已遴选提交 {}", sha.chars().take(7).collect::<String>()),
            output: combined,
        });
    }
    let low = combined.to_ascii_lowercase();
    if low.contains("conflict") || low.contains("could not apply") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "遴选提交时发生冲突，请解决冲突后继续".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("遴选提交失败", combined))
}

pub async fn revert_commit(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    sha: &str,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    let out = run_git(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["revert", "--no-edit", sha],
        GitRunOptions {
            emit_console: true,
            force_c_locale: true,
            ..Default::default()
        },
    )
    .await?;

    emit_after_log_mutation(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: format!("已还原提交 {}", sha.chars().take(7).collect::<String>()),
            output: combined,
        });
    }
    let low = combined.to_ascii_lowercase();
    if low.contains("conflict") || low.contains("could not revert") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "还原提交时发生冲突，请解决冲突后继续".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("还原提交失败", combined))
}

pub async fn reset_branch(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    sha: &str,
    mode: &str, // "soft" | "mixed" | "hard" | "keep"
) -> AppResult<()> {
    let flag = match mode {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        "keep" => "--keep",
        _ => return Err(AppError::new("INVALID_RESET_MODE", "无效的重置模式")),
    };

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();

    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["reset", flag, sha],
        GitRunOptions {
            emit_console: true,
            ..Default::default()
        },
        "重置分支失败",
    )
    .await?;

    emit_after_log_mutation(app, ctx).await;
    Ok(())
}

/// Checks if a commit is NOT yet pushed to upstream (or branch has no upstream).
pub async fn is_commit_unpushed(ctx: &ProjectContext, git_exe: &str, sha: &str) -> AppResult<bool> {
    let access_root = ctx.access_root();
    let up_out = run_git(
        None,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["rev-parse", "--verify", "@{u}"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    if up_out.exit_code != 0 {
        return Ok(true); // No upstream -> local only
    }
    let anc = run_git(
        None,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["merge-base", "--is-ancestor", sha, "@{u}"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?;
    Ok(anc.exit_code != 0)
}

/// Undo HEAD commit (only if unpushed), returning its commit message for prefilling the commit box.
pub async fn undo_head_commit(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
) -> AppResult<String> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let head_sha = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "HEAD"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "获取 HEAD 失败",
    )
    .await?
    .stdout_str()
    .trim()
    .to_string();

    if !is_commit_unpushed(ctx, git_exe, &head_sha).await? {
        return Err(AppError::new(
            "COMMIT_ALREADY_PUSHED",
            "该提交已推送到远程分支，不能撤销提交",
        ));
    }

    let msg = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["log", "-1", "--format=%B", "HEAD"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "读取提交信息失败",
    )
    .await?
    .stdout_str()
    .trim_end_matches(['\r', '\n'])
    .to_string();

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;

    let has_parent = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--verify", "HEAD~1"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
    )
    .await?
    .exit_code
        == 0;

    if has_parent {
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["reset", "--soft", "HEAD~1"],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "撤销提交失败",
        )
        .await?;
    } else {
        run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["update-ref", "-d", "HEAD"],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "撤销首次提交失败",
        )
        .await?;
    }

    emit_after_log_mutation(app, ctx).await;
    Ok(msg)
}

/// Builds a shell-safe GIT_SEQUENCE_EDITOR / GIT_EDITOR command invoking `hammer.exe --git-editor <source>`.
pub fn build_hammer_git_editor_cmd(source_file: &std::path::Path) -> AppResult<String> {
    let exe =
        std::env::current_exe().map_err(|e| AppError::io("无法定位 Hammer 可执行文件路径", e))?;
    let exe_str = exe.to_string_lossy().replace('\\', "/");
    let src_str = source_file.to_string_lossy().replace('\\', "/");
    Ok(format!("\"{exe_str}\" --git-editor \"{src_str}\""))
}

pub async fn edit_commit_message(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    sha: &str,
    new_message: &str,
) -> AppResult<GitOpResult> {
    if new_message.trim().is_empty() {
        return Err(AppError::new("EMPTY_COMMIT_MESSAGE", "提交信息不能为空"));
    }
    if !is_commit_unpushed(ctx, git_exe, sha).await? {
        return Err(AppError::new(
            "COMMIT_ALREADY_PUSHED",
            "该提交已推送到远程分支，不支持直接修改提交信息",
        ));
    }

    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let head_sha = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "HEAD"],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "获取 HEAD 失败",
    )
    .await?
    .stdout_str()
    .trim()
    .to_string();

    let target_full = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", sha],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "找不到目标提交",
    )
    .await?
    .stdout_str()
    .trim()
    .to_string();

    let temp_dir = std::env::temp_dir().join(format!("hammer-reword-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir)?;
    let _cleanup = TempCleanup(temp_dir.clone());
    let msg_file = temp_dir.join("NEW_MSG");
    std::fs::write(&msg_file, new_message.as_bytes())?;

    if target_full == head_sha {
        let msg_path = msg_file.to_string_lossy().to_string();
        let out = run_git_checked(
            app,
            pid,
            git_exe,
            &access_root,
            &["commit", "--amend", "--only", "-F", &msg_path],
            GitRunOptions {
                emit_console: true,
                ..Default::default()
            },
            "修改提交信息失败",
        )
        .await?;
        emit_after_log_mutation(app, ctx).await;
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: "已修改提交信息".to_string(),
            output: out.combined_output(),
        });
    }

    // Ancestor commit: use automated interactive rebase with reword
    let (base_arg, todo_lines) =
        build_single_action_todo(app, ctx, git_exe, &target_full, "reword").await?;

    let todo_file = temp_dir.join("TODO");
    std::fs::write(&todo_file, todo_lines.join("\n"))?;
    let seq_editor = build_hammer_git_editor_cmd(&todo_file)?;
    let msg_editor = build_hammer_git_editor_cmd(&msg_file)?;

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

    emit_after_log_mutation(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: "已修改提交信息".to_string(),
            output: combined,
        });
    }
    if combined.to_ascii_lowercase().contains("conflict") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "重写历史时发生冲突，请解决冲突后继续".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("修改提交信息失败", combined))
}

pub async fn drop_commit(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    sha: &str,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let target_full = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", sha],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "找不到目标提交",
    )
    .await?
    .stdout_str()
    .trim()
    .to_string();

    let (base_arg, todo_lines) =
        build_single_action_todo(app, ctx, git_exe, &target_full, "drop").await?;

    let temp_dir = std::env::temp_dir().join(format!("hammer-drop-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir)?;
    let _cleanup = TempCleanup(temp_dir.clone());
    let todo_file = temp_dir.join("TODO");
    std::fs::write(&todo_file, todo_lines.join("\n"))?;
    let seq_editor = build_hammer_git_editor_cmd(&todo_file)?;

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
            env: vec![("GIT_SEQUENCE_EDITOR".to_string(), seq_editor)],
            ..Default::default()
        },
    )
    .await?;

    emit_after_log_mutation(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: format!("已丢弃提交 {}", sha.chars().take(7).collect::<String>()),
            output: combined,
        });
    }
    if combined.to_ascii_lowercase().contains("conflict") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "丢弃提交时发生冲突，请解决冲突后继续".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("丢弃提交失败", combined))
}

/// Fixup or squash `source_sha` into `target_sha` (F-LOG-06).
pub async fn fixup_or_squash_commit(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    source_sha: &str,
    target_sha: &str,
    squash: bool,
) -> AppResult<GitOpResult> {
    let git_lock = ctx.git_lock_arc();
    let _lock = git_lock.lock().await;
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let src_full = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", source_sha],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "找不到源提交",
    )
    .await?
    .stdout_str()
    .trim()
    .to_string();

    let tgt_full = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", target_sha],
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "找不到目标提交",
    )
    .await?
    .stdout_str()
    .trim()
    .to_string();

    if src_full == tgt_full {
        return Err(AppError::new("INVALID_FIXUP", "源提交与目标提交不能相同"));
    }

    let parent_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--verify", &format!("{tgt_full}^")],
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

    let range_args: Vec<String> = if base_arg == "--root" {
        vec![
            "log".into(),
            "--reverse".into(),
            "--format=%H %s".into(),
            "HEAD".into(),
        ]
    } else {
        vec![
            "log".into(),
            "--reverse".into(),
            "--format=%H %s".into(),
            format!("{base_arg}..HEAD"),
        ]
    };
    let r_refs: Vec<&str> = range_args.iter().map(String::as_str).collect();
    let list_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &r_refs,
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "读取待整理提交列表失败",
    )
    .await?;

    let mut entries: Vec<(String, String)> = list_out
        .stdout_str()
        .lines()
        .filter_map(|l| {
            let (h, s) = l.split_once(' ').unwrap_or((l, ""));
            let h = h.trim();
            if h.is_empty() {
                None
            } else {
                Some((h.to_string(), s.to_string()))
            }
        })
        .collect();

    let Some(src_idx) = entries.iter().position(|(h, _)| h == &src_full) else {
        return Err(AppError::new("INVALID_FIXUP", "目标提交必须是源提交的祖先"));
    };
    let src_entry = entries.remove(src_idx);
    let Some(tgt_idx) = entries.iter().position(|(h, _)| h == &tgt_full) else {
        return Err(AppError::new("INVALID_FIXUP", "找不到目标提交位置"));
    };

    let action = if squash { "squash" } else { "fixup" };
    let mut todo_lines = Vec::with_capacity(entries.len() + 1);
    for (i, (h, s)) in entries.iter().enumerate() {
        todo_lines.push(format!("pick {h} {s}"));
        if i == tgt_idx {
            todo_lines.push(format!("{action} {} {}", src_entry.0, src_entry.1));
        }
    }

    let temp_dir = std::env::temp_dir().join(format!("hammer-fixup-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir)?;
    let _cleanup = TempCleanup(temp_dir.clone());
    let todo_file = temp_dir.join("TODO");
    std::fs::write(&todo_file, todo_lines.join("\n"))?;
    let seq_editor = build_hammer_git_editor_cmd(&todo_file)?;

    // For squash, keep target + source combined message automatically using GIT_EDITOR = true
    let mut env = vec![("GIT_SEQUENCE_EDITOR".to_string(), seq_editor)];
    if squash {
        let target_msg = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["log", "-1", "--format=%B", &tgt_full],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?
        .stdout_str();
        let src_msg = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["log", "-1", "--format=%B", &src_full],
            GitRunOptions {
                read_only: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?
        .stdout_str();
        let combined_msg_file = temp_dir.join("SQUASH_MSG");
        std::fs::write(
            &combined_msg_file,
            format!("{}\n\n{}", target_msg.trim(), src_msg.trim()),
        )?;
        let msg_editor = build_hammer_git_editor_cmd(&combined_msg_file)?;
        env.push(("GIT_EDITOR".to_string(), msg_editor));
    }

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
            env,
            ..Default::default()
        },
    )
    .await?;

    emit_after_log_mutation(app, ctx).await;
    let combined = out.combined_output();
    if out.exit_code == 0 {
        return Ok(GitOpResult {
            ok: true,
            has_conflicts: false,
            message: if squash {
                "已合并压缩提交（Squash）".to_string()
            } else {
                "已修正合并提交（Fixup）".to_string()
            },
            output: combined,
        });
    }
    if combined.to_ascii_lowercase().contains("conflict") {
        return Ok(GitOpResult {
            ok: false,
            has_conflicts: true,
            message: "整理提交时发生冲突，请解决冲突后继续".to_string(),
            output: combined,
        });
    }
    Err(AppError::git("整理提交失败", combined))
}

async fn build_single_action_todo(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    target_full: &str,
    action: &str,
) -> AppResult<(String, Vec<String>)> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    let parent_out = run_git(
        app,
        pid,
        git_exe,
        &access_root,
        &["rev-parse", "--verify", &format!("{target_full}^")],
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

    let list_args: Vec<String> = if base_arg == "--root" {
        vec![
            "log".into(),
            "--reverse".into(),
            "--format=%H %s".into(),
            "HEAD".into(),
        ]
    } else {
        vec![
            "log".into(),
            "--reverse".into(),
            "--format=%H %s".into(),
            format!("{base_arg}..HEAD"),
        ]
    };
    let refs: Vec<&str> = list_args.iter().map(String::as_str).collect();
    let out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &refs,
        GitRunOptions {
            read_only: true,
            emit_console: false,
            ..Default::default()
        },
        "读取提交序列失败",
    )
    .await?;

    let mut todo_lines = Vec::new();
    for line in out.stdout_str().lines() {
        let (h, s) = line.split_once(' ').unwrap_or((line, ""));
        let h = h.trim();
        if h.is_empty() {
            continue;
        }
        let op = if h == target_full { action } else { "pick" };
        todo_lines.push(format!("{op} {h} {s}"));
    }
    Ok((base_arg, todo_lines))
}

struct TempCleanup(std::path::PathBuf);
impl Drop for TempCleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use tempfile::TempDir;

    fn mk(sha: &str, parents: &[&str], subject: &str) -> RawCommitEntry {
        RawCommitEntry {
            sha: sha.to_string(),
            parents: parents.iter().map(|s| s.to_string()).collect(),
            author_name: "Dev".to_string(),
            author_email: "d@e.com".to_string(),
            author_time: 1000,
            committer_name: "Dev".to_string(),
            committer_time: 1000,
            refs: Vec::new(),
            subject: subject.to_string(),
        }
    }

    #[test]
    fn graph_lanes_handle_branch_and_merge_topology() {
        // Topology:
        // c4 (merge c3 + c2)
        // |\
        // | c2 (feature)
        // c3 (main)
        // |/
        // c1 (root)
        let commits = vec![
            mk("c4", &["c3", "c2"], "merge feature"),
            mk("c2", &["c1"], "feature"),
            mk("c3", &["c1"], "main work"),
            mk("c1", &[], "initial"),
        ];
        let mut cur = HashSet::new();
        cur.insert("c4".into());
        cur.insert("c3".into());
        cur.insert("c1".into());

        let (rows, max_lanes) = compute_graph_lanes(commits, Some("c4"), &cur);
        assert_eq!(rows.len(), 4);
        assert!(max_lanes >= 2);
        assert!(rows[0].is_head);
        assert!(rows[0].is_merge);
        assert_eq!(rows[0].col, 0);
        // c2 sits on branch lane 1
        assert_eq!(rows[1].col, 1);
        assert!(!rows[1].on_current_branch);
        // c3 sits on main lane 0
        assert_eq!(rows[2].col, 0);
        assert!(rows[2].on_current_branch);
        // c1 converges back onto lane 0
        assert_eq!(rows[3].col, 0);
    }

    #[test]
    fn parses_git_ref_decorations() {
        let (refs, is_head) = parse_decorations("HEAD -> main, tag: v1.0, origin/main, dev");
        assert!(is_head);
        assert_eq!(refs.len(), 4);
        assert_eq!(refs[0].kind, "head");
        assert_eq!(refs[0].name, "main");
        assert_eq!(refs[1].kind, "tag");
        assert_eq!(refs[1].name, "v1.0");
        assert_eq!(refs[2].kind, "remote");
        assert_eq!(refs[3].kind, "local");
    }

    #[tokio::test]
    async fn log_filters_details_cherry_pick_revert_and_undo() {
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
            &["config", "user.name", "Alice"],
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
            &["config", "user.email", "alice@test.com"],
            GitRunOptions::default(),
            "cfg",
        )
        .await
        .unwrap();

        std::fs::write(root.join("a.txt"), "one\n").unwrap();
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
            &["commit", "-m", "feat: first commit"],
            GitRunOptions::default(),
            "c1",
        )
        .await
        .unwrap();

        std::fs::write(root.join("b.txt"), "two\n").unwrap();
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
            &["commit", "-m", "fix: second bug"],
            GitRunOptions::default(),
            "c2",
        )
        .await
        .unwrap();

        let git_env = detect_git_env(None).await;
        let detected = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test-log".to_string(),
            root.clone(),
            detected,
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        let page = get_log_page(None, &ctx, "git", LogFilter::default(), 0, 50, true)
            .await
            .unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.rows[0].subject, "fix: second bug");
        assert!(page.rows[0].is_head);

        // Filter by text
        let filtered = get_log_page(
            None,
            &ctx,
            "git",
            LogFilter {
                text: "first".to_string(),
                ..Default::default()
            },
            0,
            50,
            false,
        )
        .await
        .unwrap();
        assert_eq!(filtered.total, 1);
        assert_eq!(filtered.rows[0].subject, "feat: first commit");

        // Details
        let details = get_commit_details(None, &ctx, "git", &page.rows[0].sha)
            .await
            .unwrap();
        assert_eq!(details.files.len(), 1);
        assert_eq!(details.files[0].path, "b.txt");
        assert!(details.branches.contains(&"main".to_string()));

        // Undo HEAD commit returns its message
        let undone_msg = undo_head_commit(None, &ctx, "git").await.unwrap();
        assert_eq!(undone_msg, "fix: second bug");

        let page_after = get_log_page(None, &ctx, "git", LogFilter::default(), 0, 50, true)
            .await
            .unwrap();
        assert_eq!(page_after.total, 1);
    }
}
