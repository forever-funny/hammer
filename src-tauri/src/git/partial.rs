use crate::diff::{compute_diff, IgnoreWhitespace};
use crate::error::AppResult;
use crate::fs::encoding::{decode_bytes, encode_text};
use crate::git::runner::{run_git, run_git_checked, GitRunOptions};
use crate::project::context::ProjectContext;
use serde::Deserialize;
use std::collections::HashSet;
use tauri::AppHandle;

/// Partial line-level selection for a single file (Spec 7.2 & F-CMT-18).
/// - `included_left_lines`: 1-based line numbers in HEAD (left side) whose deletions ARE checked to commit.
/// - `included_right_lines`: 1-based line numbers in Worktree (right side) whose additions ARE checked to commit.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialFileSpec {
    pub path: String,
    pub orig_path: Option<String>,
    pub included_left_lines: Vec<usize>,
    pub included_right_lines: Vec<usize>,
}

fn split_lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect()
}

/// Reconstructs the exact file text to commit given HEAD text, Worktree text, and the checked lines (Spec 7.2).
/// - Unchanged lines are always kept.
/// - Deleted lines from HEAD are omitted iff their 1-based left line number is in `included_left_lines`.
/// - Added lines from Worktree are included iff their 1-based right line number is in `included_right_lines`.
pub fn reconstruct_partial_text(
    head_text: &str,
    worktree_text: &str,
    included_left_lines: &[usize],
    included_right_lines: &[usize],
) -> String {
    let head_lines = split_lines(head_text);
    let wt_lines = split_lines(worktree_text);
    let hunks = compute_diff(head_text, worktree_text, IgnoreWhitespace::None);

    let inc_left: HashSet<usize> = included_left_lines.iter().copied().collect();
    let inc_right: HashSet<usize> = included_right_lines.iter().copied().collect();

    let mut out_lines: Vec<&str> = Vec::with_capacity(wt_lines.len().max(head_lines.len()));
    let mut head_cursor = 0usize; // 0-based index into head_lines

    for h in hunks {
        let hunk_left_idx = if h.left_count > 0 {
            h.left_start.saturating_sub(1)
        } else {
            h.left_start
        };

        // Emit unchanged HEAD lines before this hunk
        let copy_end = hunk_left_idx.min(head_lines.len());
        while head_cursor < copy_end {
            out_lines.push(head_lines[head_cursor]);
            head_cursor += 1;
        }

        // For deleted/replaced HEAD lines: retain if NOT checked for deletion
        for offset in 0..h.left_count {
            let line_no = h.left_start + offset; // 1-based
            if !inc_left.contains(&line_no) && head_cursor < head_lines.len() {
                out_lines.push(head_lines[head_cursor]);
            }
            head_cursor += 1;
        }

        // For inserted/replaced Worktree lines: include if checked
        for offset in 0..h.right_count {
            let line_no = h.right_start + offset; // 1-based
            if inc_right.contains(&line_no) && line_no >= 1 && line_no <= wt_lines.len() {
                out_lines.push(wt_lines[line_no - 1]);
            }
        }
    }

    // Emit remaining unchanged HEAD lines
    while head_cursor < head_lines.len() {
        out_lines.push(head_lines[head_cursor]);
        head_cursor += 1;
    }

    out_lines.join("\n")
}

/// Applies a single partial file selection into the temporary `GIT_INDEX_FILE` via `git hash-object` + `update-index --cacheinfo`.
pub async fn stage_partial_file_into_temp_index(
    app: Option<&AppHandle>,
    ctx: &ProjectContext,
    git_exe: &str,
    base_rev: Option<&str>,
    index_env: &[(String, String)],
    spec: &PartialFileSpec,
) -> AppResult<()> {
    let access_root = ctx.access_root();
    let pid = Some(ctx.id.as_str());

    // 1. Read HEAD/base content (if any)
    let head_path = spec.orig_path.as_deref().unwrap_or(&spec.path);
    let head_bytes = if let Some(rev) = base_rev {
        let out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["show", &format!("{rev}:{head_path}")],
            GitRunOptions {
                read_only: true,
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?;
        if out.exit_code == 0 {
            Some(out.stdout)
        } else {
            None
        }
    } else {
        None
    };

    // 2. Read worktree file bytes (preserving original encoding, BOM, EOL)
    let abs = ctx.resolve_safe_path(&spec.path)?;
    let wt_bytes = if abs.exists() {
        std::fs::read(&abs)?
    } else {
        Vec::new()
    };

    let wt_decoded = if !wt_bytes.is_empty() {
        Some(decode_bytes(&wt_bytes, None)?)
    } else {
        None
    };
    let head_decoded = if let Some(ref hb) = head_bytes {
        Some(decode_bytes(hb, None)?)
    } else {
        None
    };

    let (encoding, has_bom, eol) = wt_decoded
        .as_ref()
        .or(head_decoded.as_ref())
        .map(|d| (d.encoding.clone(), d.has_bom, d.eol.clone()))
        .unwrap_or_else(|| ("UTF-8".to_string(), false, "LF".to_string()));

    let head_text = head_decoded.as_ref().map(|d| d.text.as_str()).unwrap_or("");
    let wt_text = wt_decoded.as_ref().map(|d| d.text.as_str()).unwrap_or("");

    let reconstructed = reconstruct_partial_text(
        head_text,
        wt_text,
        &spec.included_left_lines,
        &spec.included_right_lines,
    );
    let blob_bytes = encode_text(&reconstructed, &encoding, has_bom, &eol)?;

    // 3. Determine file mode from base tree (default 100644)
    let mut mode = "100644".to_string();
    if let Some(rev) = base_rev {
        let ls_out = run_git(
            app,
            pid,
            git_exe,
            &access_root,
            &["ls-tree", rev, "--", head_path],
            GitRunOptions {
                read_only: true,
                force_c_locale: true,
                emit_console: false,
                ..Default::default()
            },
        )
        .await?;
        if ls_out.exit_code == 0 {
            if let Some(m) = ls_out.stdout_str().split_whitespace().next() {
                if m == "100755" || m == "100644" {
                    mode = m.to_string();
                }
            }
        }
    }

    // 4. Hash object into git object DB
    let hash_out = run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["hash-object", "-w", "--stdin"],
        GitRunOptions {
            stdin: Some(blob_bytes),
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "写入部分提交对象失败",
    )
    .await?;
    let blob_sha = hash_out.stdout_str().trim().to_string();

    // 5. Update temporary index entry
    if let Some(orig) = &spec.orig_path {
        if orig != &spec.path {
            let _ = run_git(
                app,
                pid,
                git_exe,
                &access_root,
                &["update-index", "--force-remove", "--", orig],
                GitRunOptions {
                    env: index_env.to_vec(),
                    force_c_locale: true,
                    emit_console: false,
                    ..Default::default()
                },
            )
            .await;
        }
    }

    let cacheinfo = format!("{mode},{blob_sha},{}", spec.path);
    run_git_checked(
        app,
        pid,
        git_exe,
        &access_root,
        &["update-index", "--add", "--cacheinfo", &cacheinfo],
        GitRunOptions {
            env: index_env.to_vec(),
            force_c_locale: true,
            emit_console: false,
            ..Default::default()
        },
        "更新部分提交临时索引失败",
    )
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::commit::{commit_selected, CommitRequest};
    use crate::gitenv::detect_git_env;
    use crate::project::kind::detect_project_kind;
    use std::sync::Arc;
    use tempfile::TempDir;

    #[test]
    fn reconstructs_partial_hunks_and_lines_precisely() {
        let head = "line1\nline2\nline3\nline4\nline5";
        let wt = "line1\nline2_mod\nline3\nline4_mod\nline4_extra\nline5";
        // Hunk 1: left 2..=2 -> right 2..=2 (line2 -> line2_mod)
        // Hunk 2: left 4..=4 -> right 4..=5 (line4 -> line4_mod, line4_extra)
        // Commit ONLY hunk 1 (delete left 2, insert right 2) and ONLY line4_extra from hunk 2 (keep left 4!)
        let out = reconstruct_partial_text(head, wt, &[2], &[2, 5]);
        assert_eq!(out, "line1\nline2_mod\nline3\nline4\nline4_extra\nline5");
    }

    #[tokio::test]
    async fn partial_line_commit_preserves_crlf_gbk_and_leaves_unchecked_in_worktree() {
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

        // Write GBK + CRLF file
        let initial_bytes =
            encode_text("第一行\n第二行\n第三行\n第四行", "GBK", false, "CRLF").unwrap();
        std::fs::write(root.join("doc.txt"), &initial_bytes).unwrap();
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

        // Modify line 2 and line 4 in worktree
        let modified_bytes = encode_text(
            "第一行\n第二行已改\n第三行\n第四行已改",
            "GBK",
            false,
            "CRLF",
        )
        .unwrap();
        std::fs::write(root.join("doc.txt"), &modified_bytes).unwrap();

        let git_env = detect_git_env(None).await;
        let detected = detect_project_kind(&root, &git_env);
        let ctx = Arc::new(ProjectContext::new(
            "test-partial".to_string(),
            root.clone(),
            detected,
            Arc::new(tokio::sync::Mutex::new(())),
        ));

        // Commit ONLY line 2 change (left 2 deleted, right 2 inserted), leaving line 4 uncommitted
        commit_selected(
            None,
            None,
            &ctx,
            "git",
            CommitRequest {
                message: "partial: update line 2 only".to_string(),
                amend: false,
                files: vec![],
                unchecked_amend_files: vec![],
                partial_files: vec![PartialFileSpec {
                    path: "doc.txt".to_string(),
                    orig_path: None,
                    included_left_lines: vec![2],
                    included_right_lines: vec![2],
                }],
            },
        )
        .await
        .unwrap();

        // Verify HEAD contains line 2 modified, line 4 original, still GBK + CRLF!
        let head_out = run_git_checked(
            None,
            None,
            "git",
            &root,
            &["show", "HEAD:doc.txt"],
            GitRunOptions::default(),
            "show",
        )
        .await
        .unwrap();
        let decoded = decode_bytes(&head_out.stdout, None).unwrap();
        assert_eq!(decoded.encoding, "GBK");
        assert_eq!(decoded.eol, "CRLF");
        assert_eq!(decoded.text, "第一行\n第二行已改\n第三行\n第四行");

        // Worktree still has BOTH modifications intact
        let wt_raw = std::fs::read(root.join("doc.txt")).unwrap();
        assert_eq!(wt_raw, modified_bytes);
    }
}
