use crate::error::{AppError, AppResult};
use crate::project::context::ProjectContext;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::SearcherBuilder;
use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMatch {
    pub rel_path: String,
    pub name: String,
    pub score: i32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSearchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub use_regex: bool,
    pub include_ignored: bool,
    pub file_glob: Option<String>,
    pub max_results: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextMatch {
    pub rel_path: String,
    pub line_number: u64,
    pub column: usize,
    pub match_len: usize,
    pub line_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultEvent {
    pub project_id: String,
    pub search_id: String,
    pub matches: Vec<TextMatch>,
    pub done: bool,
    pub truncated: bool,
    pub total_found: usize,
}

/// Searches filenames inside `ctx.root` (Spec 7.9 #5), returning paths relative to `access_root`.
pub fn search_files(
    ctx: &ProjectContext,
    query: &str,
    include_ignored: bool,
    limit: usize,
) -> Vec<FileMatch> {
    let q = query.trim().to_ascii_lowercase();
    let respect_gitignore = ctx.is_git_repo() && !include_ignored;
    let walker = WalkBuilder::new(&ctx.root)
        .hidden(false)
        .git_ignore(respect_gitignore)
        .git_global(respect_gitignore)
        .git_exclude(respect_gitignore)
        .filter_entry(|e| e.file_name().to_str().map(|n| n != ".git").unwrap_or(true))
        .build();

    let mut matches = Vec::new();
    let mut visited = 0usize;
    for dent in walker.flatten() {
        if !dent.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        visited += 1;
        if visited > 150_000 {
            break;
        }
        let Some(rel_path) = ctx.to_rel_path(dent.path()) else {
            continue;
        };
        let name = dent.file_name().to_string_lossy().to_string();
        if q.is_empty() {
            matches.push(FileMatch {
                rel_path,
                name,
                score: 0,
            });
            if matches.len() >= limit {
                break;
            }
            continue;
        }

        if let Some(score) = fuzzy_score(&q, &name, &rel_path) {
            matches.push(FileMatch {
                rel_path,
                name,
                score,
            });
        }
    }

    matches.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.rel_path.len().cmp(&b.rel_path.len()))
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });
    matches.truncate(limit);
    matches
}

fn fuzzy_score(query_lower: &str, name: &str, rel_path: &str) -> Option<i32> {
    let name_lower = name.to_ascii_lowercase();
    let path_lower = rel_path.to_ascii_lowercase();

    if let Some(pos) = name_lower.find(query_lower) {
        let mut score = 2000 - (pos as i32) * 5 - (name.len() as i32);
        if pos == 0 {
            score += 500;
        }
        if name_lower == query_lower {
            score += 1000;
        }
        return Some(score);
    }

    if let Some(pos) = path_lower.find(query_lower) {
        return Some(1000 - (pos as i32) - (rel_path.len() as i32));
    }

    if let Some(s) = subsequence_score(query_lower, &name_lower) {
        return Some(800 + s);
    }
    subsequence_score(query_lower, &path_lower).map(|s| 300 + s - (rel_path.len() as i32))
}

fn subsequence_score(query: &str, target: &str) -> Option<i32> {
    let q_chars: Vec<char> = query.chars().collect();
    let mut qi = 0usize;
    let mut score = 0i32;
    let mut consecutive = 0i32;
    let mut prev_sep = true;

    for ch in target.chars() {
        if qi < q_chars.len() && ch == q_chars[qi] {
            qi += 1;
            consecutive += 1;
            score += 10 + consecutive * 6;
            if prev_sep {
                score += 15;
            }
        } else {
            consecutive = 0;
        }
        prev_sep = matches!(ch, '/' | '\\' | '_' | '-' | '.');
    }

    if qi == q_chars.len() {
        Some(score)
    } else {
        None
    }
}

/// Full-text search inside `ctx.root` (Spec 7.9 #5), emitting matches relative to `access_root`.
pub fn start_text_search(
    app: AppHandle,
    ctx: Arc<ProjectContext>,
    query: String,
    options: TextSearchOptions,
) -> AppResult<String> {
    if query.is_empty() {
        return Err(AppError::new("INVALID_QUERY", "搜索内容不能为空"));
    }

    let pattern = if options.use_regex {
        query.clone()
    } else {
        regex_escape(&query)
    };
    let final_pattern = if options.whole_word {
        format!(r"\b(?:{pattern})\b")
    } else {
        pattern
    };

    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(!options.case_sensitive)
        .build(&final_pattern)
        .map_err(|e| AppError::with_detail("INVALID_REGEX", "正则表达式语法错误", e.to_string()))?;

    let search_id = uuid::Uuid::new_v4().to_string();
    let cancel_flag = Arc::new(AtomicBool::new(false));
    ctx.active_searches
        .insert(search_id.clone(), Arc::clone(&cancel_flag));

    let sid = search_id.clone();
    let project_id = ctx.id.clone();
    let max_results = options.max_results.unwrap_or(2000).min(10_000);
    let respect_gitignore = ctx.is_git_repo() && !options.include_ignored;
    let glob_patterns: Vec<String> = options
        .file_glob
        .as_deref()
        .unwrap_or("")
        .split([',', ';', ' '])
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    tauri::async_runtime::spawn_blocking(move || {
        let walker = WalkBuilder::new(&ctx.root)
            .hidden(false)
            .git_ignore(respect_gitignore)
            .git_global(respect_gitignore)
            .git_exclude(respect_gitignore)
            .filter_entry(|e| e.file_name().to_str().map(|n| n != ".git").unwrap_or(true))
            .build();

        let mut searcher = SearcherBuilder::new()
            .binary_detection(grep_searcher::BinaryDetection::quit(b'\x00'))
            .line_number(true)
            .build();

        let mut batch: Vec<TextMatch> = Vec::with_capacity(64);
        let mut total_found = 0usize;
        let mut visited_files = 0usize;
        let mut truncated = false;
        const MAX_VISITED_FILES: usize = 150_000;
        const MAX_SEARCH_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10 MB

        'walk: for dent in walker.flatten() {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            if !dent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            visited_files += 1;
            if visited_files > MAX_VISITED_FILES {
                truncated = true;
                break;
            }
            if let Ok(meta) = dent.metadata() {
                if meta.len() > MAX_SEARCH_FILE_BYTES {
                    continue;
                }
            }
            let Some(rel_path) = ctx.to_rel_path(dent.path()) else {
                continue;
            };
            if !glob_patterns.is_empty() && !matches_simple_globs(&rel_path, &glob_patterns) {
                continue;
            }

            let mut file_matches = Vec::new();
            let _ = searcher.search_path(
                &matcher,
                dent.path(),
                UTF8(|line_num, line| {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return Ok(false);
                    }
                    let trimmed_line = line.trim_end_matches(['\r', '\n']);
                    let (col, mlen) = find_first_match_in_line(
                        trimmed_line,
                        &query,
                        options.case_sensitive,
                        options.use_regex,
                    );
                    file_matches.push(TextMatch {
                        rel_path: rel_path.clone(),
                        line_number: line_num,
                        column: col,
                        match_len: mlen,
                        line_text: truncate_line(trimmed_line, 300),
                    });
                    Ok(total_found + file_matches.len() < max_results)
                }),
            );

            for m in file_matches {
                batch.push(m);
                total_found += 1;
                if batch.len() >= 50 {
                    let send_batch = std::mem::take(&mut batch);
                    let _ = app.emit_to(
                        "main",
                        "search://result",
                        SearchResultEvent {
                            project_id: project_id.clone(),
                            search_id: sid.clone(),
                            matches: send_batch,
                            done: false,
                            truncated: false,
                            total_found,
                        },
                    );
                }
                if total_found >= max_results {
                    truncated = true;
                    break 'walk;
                }
            }
        }

        let _ = app.emit_to(
            "main",
            "search://result",
            SearchResultEvent {
                project_id,
                search_id: sid.clone(),
                matches: batch,
                done: true,
                truncated,
                total_found,
            },
        );
        ctx.active_searches.remove(&sid);
    });

    Ok(search_id)
}

fn regex_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        if matches!(
            ch,
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn matches_simple_globs(rel_path: &str, patterns: &[String]) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    let fname = lower.rsplit('/').next().unwrap_or(&lower);
    for pat in patterns {
        if let Some(ext) = pat.strip_prefix("*.") {
            if fname.ends_with(&format!(".{ext}")) {
                return true;
            }
        } else if fname.contains(pat) || lower.contains(pat) {
            return true;
        }
    }
    false
}

fn find_first_match_in_line(
    line: &str,
    query: &str,
    case_sensitive: bool,
    use_regex: bool,
) -> (usize, usize) {
    if !use_regex {
        if case_sensitive {
            if let Some(byte_idx) = line.find(query) {
                return (line[..byte_idx].chars().count() + 1, query.chars().count());
            }
        } else {
            let ll = line.to_ascii_lowercase();
            let ql = query.to_ascii_lowercase();
            if let Some(byte_idx) = ll.find(&ql) {
                return (ll[..byte_idx].chars().count() + 1, query.chars().count());
            }
        }
    }
    (1, query.chars().count().max(1))
}

fn truncate_line(line: &str, max_chars: usize) -> String {
    if line.chars().count() <= max_chars {
        line.to_string()
    } else {
        let mut s: String = line.chars().take(max_chars).collect();
        s.push('…');
        s
    }
}
