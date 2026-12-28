use crate::error::{AppError, AppResult};
use crate::git::log::{parse_decorations, RefBadge};
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::git::status::refresh_status_and_emit;
use crate::project::context::ProjectContext;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub line_number: usize,
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub author_mail: String,
    pub author_time: i64,
    pub summary: String,
    pub is_uncommitted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryEntry {
    pub sha: String,
    pub short_sha: String,
    pub parent_sha: Option<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub subject: String,
    pub path_at_commit: String,
    pub orig_path: Option<String>,
    pub status: String,
}

fn default_true() -> bool {
    true
}

fn default_history_limit() -> usize {
    200
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathHistoryRequest {
    pub rel_path: String,
    #[serde(default)]
    pub is_dir: bool,
    #[serde(default)]
    pub all_branches: bool,
    #[serde(default = "default_true")]
    pub follow_renames: bool,
    #[serde(default)]
    pub no_merges: bool,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub date_from: Option<String>,
    #[serde(default)]
    pub skip: usize,
    #[serde(default = "default_history_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathHistoryEntry {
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
    pub is_merge: bool,
    pub path_at_commit: Option<String>,
    pub orig_path: Option<String>,
    pub file_status: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathHistoryPage {
    pub entries: Vec<PathHistoryEntry>,
    pub has_more: bool,
    pub target_path: String,
    pub is_dir: bool,
}

#[derive(Default, Clone)]
struct CommitMeta {
    author: String,
    author_mail: String,
    author_time: i64,
    summary: String,
}

pub fn parse_blame_porcelain(raw: &str) -> Vec<BlameLine> {
    let mut cache: HashMap<String, CommitMeta> = HashMap::new();
    let mut lines_out = Vec::new();
    let all_lines: Vec<&str> = raw.lines().collect();
    let mut i = 0usize;

    while i < all_lines.len() {
        let header = all_lines[i];
        let parts: Vec<&str> = header.split_whitespace().collect();
        if parts.len() < 3 || parts[0].len() < 40 {
            i += 1;
            continue;
        }
        let sha = parts[0].to_string();
        let final_line: usize = parts[2].parse().unwrap_or(lines_out.len() + 1);
        i += 1;

        let mut meta = cache.get(&sha).cloned().unwrap_or_default();
        while i < all_lines.len() {
            let l = all_lines[i];
            i += 1;
            if l.starts_with('\t') {
                break;
            }
            if let Some(v) = l.strip_prefix("author ") {
                meta.author = v.to_string();
            } else if let Some(v) = l.strip_prefix("author-mail ") {
                meta.author_mail = v.trim_matches(|c| c == '<' || c == '>').to_string();
            } else if let Some(v) = l.strip_prefix("author-time ") {
                meta.author_time = v.trim().parse().unwrap_or(0);
            } else if let Some(v) = l.strip_prefix("summary ") {
                meta.summary = v.to_string();
            }
        }
        cache.insert(sha.clone(), meta.clone());

        let is_uncommitted = sha.chars().all(|c| c == '0');
        let short_sha: String = if is_uncommitted {
            "未提交".to_string()
        } else {
            sha.chars().take(7).collect()
        };

        lines_out.push(BlameLine {
            line_number: final_line,
            sha,
            short_sha,
            author: if is_uncommitted {
                "本地修改".to_string()
            } else {
                meta.author
            },
            author_mail: meta.author_mail,
            author_time: meta.author_time,
            summary: if is_uncommitted {
                "尚未提交的本地修改".to_string()
            } else {
                meta.summary
            },
            is_uncommitted,
        });
    }

    lines_out
}

pub async fn get_blame(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    rel_path: &str,
) -> AppResult<Vec<BlameLine>> {
    let access_root = ctx.access_root();
    let out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["blame", "--porcelain", "-w", "--", rel_path],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "获取 Git 追溯信息（Annotate）失败",
    )
    .await?;

    Ok(parse_blame_porcelain(&out.stdout_str()))
}

/// Gets file history tracking renames via `git log --follow` (F-ADV-06).
pub async fn get_file_history(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    rel_path: &str,
    limit: usize,
) -> AppResult<Vec<FileHistoryEntry>> {
    let access_root = ctx.access_root();
    let max_arg = format!("-n{}", limit.clamp(1, 2000));
    let out = run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &[
            "log",
            &max_arg,
            "--follow",
            "--name-status",
            "-z",
            "--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x00",
            "--",
            rel_path,
        ],
        GitRunOptions {
            read_only: true,
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "获取文件历史失败",
    )
    .await?;

    let mut entries = Vec::new();
    let raw = &out.stdout;
    let chunks: Vec<&[u8]> = raw.split(|&b| b == 0x1e).collect();
    for chunk in chunks {
        if chunk.is_empty() {
            continue;
        }
        let parts: Vec<&[u8]> = chunk.split(|&b| b == 0).collect();
        let header_str = String::from_utf8_lossy(parts[0]);
        let cols: Vec<&str> = header_str.split('\x1f').collect();
        if cols.len() < 7 {
            continue;
        }
        let sha = cols[0].trim().to_string();
        let short_sha = cols[1].trim().to_string();
        let parent_sha = cols[2].split_whitespace().next().map(ToString::to_string);
        let author_name = cols[3].to_string();
        let author_email = cols[4].to_string();
        let author_time = cols[5].trim().parse::<i64>().unwrap_or(0);
        let subject = cols[6].trim_end_matches(['\r', '\n']).to_string();

        // Find the status + path fields after the header
        let mut status = "modified".to_string();
        let mut path_at_commit = rel_path.to_string();
        let mut orig_path: Option<String> = None;

        let mut idx = 1usize;
        while idx < parts.len() {
            let s = String::from_utf8_lossy(parts[idx]).trim().to_string();
            idx += 1;
            if s.is_empty() {
                continue;
            }
            let first = s.chars().next().unwrap_or('M');
            if first == 'R' || first == 'C' {
                if idx + 1 < parts.len() {
                    let old_p = String::from_utf8_lossy(parts[idx]).trim().to_string();
                    let new_p = String::from_utf8_lossy(parts[idx + 1]).trim().to_string();
                    orig_path = Some(old_p);
                    path_at_commit = new_p;
                    status = if first == 'C' { "copied" } else { "renamed" }.to_string();
                    break;
                }
            } else if idx < parts.len() {
                let p = String::from_utf8_lossy(parts[idx]).trim().to_string();
                if !p.is_empty() {
                    path_at_commit = p;
                }
                status = match first {
                    'A' => "added",
                    'D' => "deleted",
                    _ => "modified",
                }
                .to_string();
                break;
            }
        }

        entries.push(FileHistoryEntry {
            sha,
            short_sha,
            parent_sha,
            author_name,
            author_email,
            author_time,
            subject,
            path_at_commit,
            orig_path,
            status,
        });
    }

    Ok(entries)
}

async fn resolve_author_filter(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    raw: Option<&str>,
) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed != "__ME__" {
        return Some(trimmed.to_string());
    }
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());
    let me_email = run_git(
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

    if me_email.is_some() {
        return me_email;
    }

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

/// Gets JetBrains-style Git history for either a single file (with optional `--follow`)
/// or a directory / repository root, supporting branch scope, author/date/text/merge filters and pagination.
pub async fn get_path_history(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    req: PathHistoryRequest,
) -> AppResult<PathHistoryPage> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());
    let clean_path = req
        .rel_path
        .replace('\\', "/")
        .trim_matches('/')
        .to_string();

    // Auto-detect directory when path is empty or exists as a directory on disk
    let effective_is_dir =
        clean_path.is_empty() || req.is_dir || access_root.join(&clean_path).is_dir();

    // Unborn repository (no commits on HEAD yet) -> return empty history cleanly
    if !req.all_branches {
        let head_check = run_git(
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
        if head_check.exit_code != 0 {
            return Ok(PathHistoryPage {
                entries: Vec::new(),
                has_more: false,
                target_path: clean_path,
                is_dir: effective_is_dir,
            });
        }
    }

    let limit = req.limit.clamp(1, 1000);
    let fetch_limit = limit + 1;
    let resolved_author = resolve_author_filter(app, ctx, git_exe, req.author.as_deref()).await;
    let text_trimmed = req.text.as_deref().map(str::trim).unwrap_or("");

    let is_single_file = !effective_is_dir && !clean_path.is_empty();
    let mut args: Vec<String> = vec!["log".to_string()];

    // Check if search text is a commit hash prefix that resolves in this repo
    let mut exact_hash_target: Option<String> = None;
    if text_trimmed.len() >= 4
        && text_trimmed.len() <= 40
        && text_trimmed.chars().all(|c| c.is_ascii_hexdigit())
    {
        if let Ok(rev_out) = run_git(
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
        .await
        {
            if rev_out.exit_code == 0 {
                let s = rev_out.stdout_str().trim().to_string();
                if !s.is_empty() {
                    exact_hash_target = Some(s);
                }
            }
        }
    }

    if let Some(ref target_sha) = exact_hash_target {
        args.push("-n".to_string());
        args.push("1".to_string());
        args.push(target_sha.clone());
    } else {
        if req.all_branches {
            args.push("--all".to_string());
        }
        args.push(format!("--max-count={fetch_limit}"));
        if req.skip > 0 {
            args.push(format!("--skip={}", req.skip));
        }
        if req.no_merges {
            args.push("--no-merges".to_string());
        }
        if !text_trimmed.is_empty() {
            args.push("--regexp-ignore-case".to_string());
            args.push("--fixed-strings".to_string());
            args.push(format!("--grep={text_trimmed}"));
        }
        if let Some(ref u) = resolved_author {
            args.push(format!("--author={u}"));
        }
        if let Some(ref df) = req.date_from {
            let trimmed = df.trim();
            if !trimmed.is_empty() {
                args.push(format!("--since={trimmed}"));
            }
        }
    }

    if is_single_file {
        if req.follow_renames && exact_hash_target.is_none() {
            args.push("--follow".to_string());
        }
        args.push("--name-status".to_string());
        args.push("-z".to_string());
        args.push(
            "--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%D%x1f%s%x00"
                .to_string(),
        );
    } else {
        args.push("-z".to_string());
        args.push(
            "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%D%x1f%s".to_string(),
        );
    }

    if !clean_path.is_empty() {
        args.push("--".to_string());
        args.push(clean_path.clone());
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
        return Err(AppError::git(
            "获取 Git 历史记录失败",
            out.combined_output(),
        ));
    }

    let mut entries = Vec::new();

    if is_single_file {
        let mut last_known_path = clean_path.clone();
        for chunk in out.stdout.split(|&b| b == 0x1e) {
            if chunk.is_empty() {
                continue;
            }
            let parts: Vec<&[u8]> = chunk.split(|&b| b == 0).collect();
            let header_str = String::from_utf8_lossy(parts[0]);
            let cols: Vec<&str> = header_str.split('\x1f').collect();
            if cols.len() < 10 {
                continue;
            }
            let sha = cols[0].trim().to_string();
            if sha.is_empty() {
                continue;
            }
            let short_sha = cols[1].trim().to_string();
            let parents: Vec<String> = cols[2]
                .split_whitespace()
                .map(ToString::to_string)
                .collect();
            let is_merge = parents.len() > 1;
            let author_name = cols[3].to_string();
            let author_email = cols[4].to_string();
            let author_time = cols[5].trim().parse::<i64>().unwrap_or(0);
            let committer_name = cols[6].to_string();
            let committer_time = cols[7].trim().parse::<i64>().unwrap_or(0);
            let (refs, _) = parse_decorations(cols[8]);
            let subject = cols[9].trim_end_matches(['\r', '\n']).to_string();

            let mut file_status = "modified".to_string();
            let mut path_at_commit = last_known_path.clone();
            let mut orig_path: Option<String> = None;

            let mut idx = 1usize;
            while idx < parts.len() {
                let s = String::from_utf8_lossy(parts[idx]).trim().to_string();
                idx += 1;
                if s.is_empty() {
                    continue;
                }
                let first = s.chars().next().unwrap_or('M');
                if first == 'R' || first == 'C' {
                    if idx + 1 < parts.len() {
                        let old_p = String::from_utf8_lossy(parts[idx]).trim().to_string();
                        let new_p = String::from_utf8_lossy(parts[idx + 1]).trim().to_string();
                        orig_path = Some(old_p.clone());
                        path_at_commit = new_p;
                        last_known_path = old_p;
                        file_status = if first == 'C' { "copied" } else { "renamed" }.to_string();
                        break;
                    }
                } else if idx < parts.len() {
                    let p = String::from_utf8_lossy(parts[idx]).trim().to_string();
                    if !p.is_empty() {
                        path_at_commit = p.clone();
                        last_known_path = p;
                    }
                    file_status = match first {
                        'A' => "added",
                        'D' => "deleted",
                        'T' => "typechanged",
                        _ => "modified",
                    }
                    .to_string();
                    break;
                }
            }

            entries.push(PathHistoryEntry {
                sha,
                short_sha,
                parents,
                author_name,
                author_email,
                author_time,
                committer_name,
                committer_time,
                refs,
                subject,
                is_merge,
                path_at_commit: Some(path_at_commit),
                orig_path,
                file_status: Some(file_status),
            });
        }
    } else {
        for rec in out.stdout.split(|&b| b == 0) {
            if rec.is_empty() {
                continue;
            }
            let text = String::from_utf8_lossy(rec);
            let cols: Vec<&str> = text.split('\x1f').collect();
            if cols.len() < 10 {
                continue;
            }
            let sha = cols[0].trim().to_string();
            if sha.is_empty() {
                continue;
            }
            let short_sha = cols[1].trim().to_string();
            let parents: Vec<String> = cols[2]
                .split_whitespace()
                .map(ToString::to_string)
                .collect();
            let is_merge = parents.len() > 1;
            let author_name = cols[3].to_string();
            let author_email = cols[4].to_string();
            let author_time = cols[5].trim().parse::<i64>().unwrap_or(0);
            let committer_name = cols[6].to_string();
            let committer_time = cols[7].trim().parse::<i64>().unwrap_or(0);
            let (refs, _) = parse_decorations(cols[8]);
            let subject = cols[9].trim_end_matches(['\r', '\n']).to_string();

            entries.push(PathHistoryEntry {
                sha,
                short_sha,
                parents,
                author_name,
                author_email,
                author_time,
                committer_name,
                committer_time,
                refs,
                subject,
                is_merge,
                path_at_commit: None,
                orig_path: None,
                file_status: None,
            });
        }
    }

    let has_more = entries.len() > limit;
    if has_more {
        entries.truncate(limit);
    }

    Ok(PathHistoryPage {
        entries,
        has_more,
        target_path: clean_path,
        is_dir: effective_is_dir,
    })
}

/// JetBrains-style "Get" action: restores a file or folder in the working tree to a historical revision.
pub async fn checkout_path_from_rev(
    app: Option<&AppHandle>,
    ctx: &Arc<ProjectContext>,
    git_exe: &str,
    rev: &str,
    source_path: &str,
    target_path: Option<&str>,
) -> AppResult<()> {
    let access_root = ctx.access_root();
    let clean_source = source_path.replace('\\', "/").trim_matches('/').to_string();
    let clean_target = target_path
        .map(|s| s.replace('\\', "/").trim_matches('/').to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref dest) = clean_target {
        if dest != &clean_source && !clean_source.is_empty() {
            // File was renamed between `rev` and working tree: fetch bytes at `rev:source` and write to `dest`.
            let spec = format!("{rev}:{clean_source}");
            let out = run_git_checked(
                app,
                Some(&ctx.id),
                git_exe,
                &access_root,
                &["show", &spec],
                GitRunOptions {
                    read_only: true,
                    emit_console: false,
                    ..Default::default()
                },
                "读取历史版本内容失败",
            )
            .await?;
            let dest_abs = ctx.resolve_safe_path(dest)?;
            if let Some(parent) = dest_abs.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&dest_abs, &out.stdout)?;
            if let Some(app_handle) = app {
                let _ = refresh_status_and_emit(app_handle, ctx).await;
            }
            return Ok(());
        }
    }

    let pathspec = if clean_source.is_empty() {
        "."
    } else {
        clean_source.as_str()
    };
    run_git_checked(
        app,
        Some(&ctx.id),
        git_exe,
        &access_root,
        &["checkout", rev, "--", pathspec],
        GitRunOptions {
            read_only: false,
            emit_console: true,
            ..Default::default()
        },
        "从历史提交恢复内容失败",
    )
    .await?;

    if let Some(app_handle) = app {
        let _ = refresh_status_and_emit(app_handle, ctx).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use std::sync::Arc;
    use tempfile::TempDir;

    #[tokio::test]
    async fn blame_and_file_history_track_renames() {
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
            &["config", "user.name", "Bob"],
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
            &["config", "user.email", "bob@test.com"],
            GitRunOptions::default(),
            "cfg",
        )
        .await
        .unwrap();

        std::fs::write(root.join("old.txt"), "hello\nworld\n").unwrap();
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
            &["commit", "-m", "add old.txt"],
            GitRunOptions::default(),
            "c1",
        )
        .await
        .unwrap();

        run_git_checked(
            None,
            None,
            "git",
            &root,
            &["mv", "old.txt", "new.txt"],
            GitRunOptions::default(),
            "mv",
        )
        .await
        .unwrap();
        std::fs::write(root.join("new.txt"), "hello\nworld\nline3\n").unwrap();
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
            &["commit", "-m", "rename to new.txt"],
            GitRunOptions::default(),
            "c2",
        )
        .await
        .unwrap();

        let git_env = detect_git_env(None).await;
        let detected = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test-hist".to_string(),
            root.clone(),
            detected,
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        let blame = get_blame(None, &ctx, "git", "new.txt").await.unwrap();
        assert_eq!(blame.len(), 3);
        assert_eq!(blame[0].author, "Bob");
        assert_eq!(blame[0].summary, "add old.txt");
        assert_eq!(blame[2].summary, "rename to new.txt");

        let history = get_file_history(None, &ctx, "git", "new.txt", 50)
            .await
            .unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].status, "renamed");
        assert_eq!(history[0].path_at_commit, "new.txt");
        assert_eq!(history[0].orig_path.as_deref(), Some("old.txt"));
        assert_eq!(history[1].path_at_commit, "old.txt");

        // Now add a folder `sub/` with its own commit and test unified path history for files, folders, and checkout
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/a.txt"), "sub content\n").unwrap();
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
            &["commit", "-m", "add sub/a.txt"],
            GitRunOptions::default(),
            "c3",
        )
        .await
        .unwrap();

        // Single file path history with follow_renames = true
        let file_page = get_path_history(
            None,
            &ctx,
            "git",
            PathHistoryRequest {
                rel_path: "new.txt".to_string(),
                is_dir: false,
                all_branches: false,
                follow_renames: true,
                no_merges: false,
                text: None,
                author: None,
                date_from: None,
                skip: 0,
                limit: 50,
            },
        )
        .await
        .unwrap();
        assert!(!file_page.is_dir);
        assert_eq!(file_page.entries.len(), 2);
        assert_eq!(file_page.entries[0].orig_path.as_deref(), Some("old.txt"));
        assert_eq!(
            file_page.entries[1].path_at_commit.as_deref(),
            Some("old.txt")
        );

        // Folder path history only includes commits touching `sub/`
        let dir_page = get_path_history(
            None,
            &ctx,
            "git",
            PathHistoryRequest {
                rel_path: "sub".to_string(),
                is_dir: true,
                all_branches: false,
                follow_renames: true,
                no_merges: false,
                text: None,
                author: None,
                date_from: None,
                skip: 0,
                limit: 50,
            },
        )
        .await
        .unwrap();
        assert!(dir_page.is_dir);
        assert_eq!(dir_page.entries.len(), 1);
        assert_eq!(dir_page.entries[0].subject, "add sub/a.txt");

        // Repo root history (`rel_path: ""`) includes all 3 commits, with pagination check
        let root_page = get_path_history(
            None,
            &ctx,
            "git",
            PathHistoryRequest {
                rel_path: String::new(),
                is_dir: true,
                all_branches: false,
                follow_renames: true,
                no_merges: false,
                text: None,
                author: None,
                date_from: None,
                skip: 0,
                limit: 2,
            },
        )
        .await
        .unwrap();
        assert!(root_page.is_dir);
        assert_eq!(root_page.entries.len(), 2);
        assert!(root_page.has_more);

        // Restore renamed file from oldest commit into current path `new.txt`
        let oldest_sha = &file_page.entries[1].sha;
        checkout_path_from_rev(None, &ctx, "git", oldest_sha, "old.txt", Some("new.txt"))
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("new.txt")).unwrap(),
            "hello\nworld\n"
        );
    }
}
