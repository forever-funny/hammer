use imara_diff::intern::InternedInput;
use imara_diff::{diff, Algorithm, Sink};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum IgnoreWhitespace {
    #[default]
    None,
    Trim,
    All,
    AllAndBlankLines,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineRange {
    pub line: usize,      // 1-based line number in its side
    pub start_col: usize, // 1-based UTF-16/char column (inclusive)
    pub end_col: usize,   // 1-based column (exclusive)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub id: usize,
    pub kind: String,      // "insert" | "delete" | "modify"
    pub left_start: usize, // 1-based; when left_count == 0, anchor line after which insert occurs (0-based line count before)
    pub left_count: usize,
    pub right_start: usize,
    pub right_count: usize,
    pub left_word_ranges: Vec<InlineRange>,
    pub right_word_ranges: Vec<InlineRange>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineMarker {
    pub id: usize,
    pub kind: String,      // "added" | "modified" | "deleted"
    pub start_line: usize, // 1-based in current document
    pub end_line: usize,   // 1-based inclusive
    pub original_start: usize,
    pub original_count: usize,
    pub original_text: String,
}

fn split_lines_keep_empty(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect()
}

fn normalize_line(line: &str, ignore_ws: IgnoreWhitespace) -> String {
    match ignore_ws {
        IgnoreWhitespace::None => line.to_string(),
        IgnoreWhitespace::Trim => line.trim().to_string(),
        IgnoreWhitespace::All | IgnoreWhitespace::AllAndBlankLines => {
            line.chars().filter(|c| !c.is_whitespace()).collect()
        }
    }
}

struct HunkCollector {
    hunks: Vec<(usize, usize, usize, usize)>,
}

impl Sink for HunkCollector {
    type Out = Vec<(usize, usize, usize, usize)>;

    fn process_change(&mut self, before: std::ops::Range<u32>, after: std::ops::Range<u32>) {
        self.hunks.push((
            before.start as usize,
            (before.end - before.start) as usize,
            after.start as usize,
            (after.end - after.start) as usize,
        ));
    }

    fn finish(self) -> Self::Out {
        self.hunks
    }
}

pub fn compute_diff(
    left_text: &str,
    right_text: &str,
    ignore_ws: IgnoreWhitespace,
) -> Vec<DiffHunk> {
    let left_lines = split_lines_keep_empty(left_text);
    let right_lines = split_lines_keep_empty(right_text);

    // Filter indices if AllAndBlankLines is active
    let (left_map, left_norm): (Vec<usize>, Vec<String>) = left_lines
        .iter()
        .enumerate()
        .filter(|(_, l)| ignore_ws != IgnoreWhitespace::AllAndBlankLines || !l.trim().is_empty())
        .map(|(idx, l)| (idx, normalize_line(l, ignore_ws)))
        .unzip();

    let (right_map, right_norm): (Vec<usize>, Vec<String>) = right_lines
        .iter()
        .enumerate()
        .filter(|(_, l)| ignore_ws != IgnoreWhitespace::AllAndBlankLines || !l.trim().is_empty())
        .map(|(idx, l)| (idx, normalize_line(l, ignore_ws)))
        .unzip();

    let left_joined = left_norm.join("\n");
    let right_joined = right_norm.join("\n");

    let input = InternedInput::new(
        if left_norm.is_empty() {
            ""
        } else {
            &left_joined
        },
        if right_norm.is_empty() {
            ""
        } else {
            &right_joined
        },
    );
    let raw = diff(
        Algorithm::Histogram,
        &input,
        HunkCollector { hunks: Vec::new() },
    );

    let mut result = Vec::with_capacity(raw.len());
    for (id, (l_pos, l_cnt, r_pos, r_cnt)) in raw.into_iter().enumerate() {
        let (left_start, left_count) = map_range_back(&left_map, l_pos, l_cnt, left_lines.len());
        let (right_start, right_count) =
            map_range_back(&right_map, r_pos, r_cnt, right_lines.len());

        let kind = match (left_count, right_count) {
            (0, _) => "insert",
            (_, 0) => "delete",
            _ => "modify",
        }
        .to_string();

        let (left_word_ranges, right_word_ranges) = if kind == "modify"
            && left_count <= 200
            && right_count <= 200
            && left_start >= 1
            && right_start >= 1
            && left_start - 1 + left_count <= left_lines.len()
            && right_start - 1 + right_count <= right_lines.len()
        {
            compute_word_diffs(
                &left_lines[left_start - 1..left_start - 1 + left_count],
                left_start,
                &right_lines[right_start - 1..right_start - 1 + right_count],
                right_start,
            )
        } else {
            (Vec::new(), Vec::new())
        };

        result.push(DiffHunk {
            id,
            kind,
            left_start,
            left_count,
            right_start,
            right_count,
            left_word_ranges,
            right_word_ranges,
        });
    }

    result
}

fn map_range_back(
    index_map: &[usize],
    pos: usize,
    cnt: usize,
    total_orig: usize,
) -> (usize, usize) {
    if cnt == 0 || index_map.is_empty() || total_orig == 0 {
        if index_map.is_empty() || pos == 0 {
            return (0, 0);
        }
        let prev_orig = index_map[(pos - 1).min(index_map.len() - 1)];
        return (prev_orig + 1, 0);
    }
    let first = index_map[pos.min(index_map.len() - 1)].min(total_orig - 1);
    let last = index_map[(pos + cnt - 1).min(index_map.len() - 1)];
    let clamped_last = last.min(total_orig - 1).max(first);
    (first + 1, clamped_last - first + 1)
}

#[derive(Debug, Clone)]
struct WordToken<'a> {
    text: &'a str,
    line: usize,      // 1-based
    start_col: usize, // 1-based UTF-16 offset for Monaco compatibility
    end_col: usize,
}

fn tokenize_block<'a>(lines: &[&'a str], start_line: usize) -> Vec<WordToken<'a>> {
    let mut tokens = Vec::new();
    for (offset, line) in lines.iter().enumerate() {
        let line_no = start_line + offset;
        let mut col = 1usize;
        let bytes = line.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            let slice = &line[i..];
            let Some(first) = slice.chars().next() else {
                break;
            };
            let start_i = i;
            let start_col = col;

            if first.is_alphanumeric() || first == '_' {
                for ch in slice.chars() {
                    if ch.is_alphanumeric() || ch == '_' {
                        i += ch.len_utf8();
                        col += ch.len_utf16();
                    } else {
                        break;
                    }
                }
            } else if first.is_whitespace() {
                for ch in slice.chars() {
                    if ch.is_whitespace() {
                        i += ch.len_utf8();
                        col += ch.len_utf16();
                    } else {
                        break;
                    }
                }
            } else {
                i += first.len_utf8();
                col += first.len_utf16();
            }

            tokens.push(WordToken {
                text: &line[start_i..i],
                line: line_no,
                start_col,
                end_col: col,
            });
        }
        // Represent newline separator so token diff stays aligned across lines
        tokens.push(WordToken {
            text: "\n",
            line: line_no,
            start_col: col,
            end_col: col,
        });
    }
    tokens
}

fn compute_word_diffs(
    left_lines: &[&str],
    left_start_line: usize,
    right_lines: &[&str],
    right_start_line: usize,
) -> (Vec<InlineRange>, Vec<InlineRange>) {
    let l_tokens = tokenize_block(left_lines, left_start_line);
    let r_tokens = tokenize_block(right_lines, right_start_line);

    let mut input = InternedInput::default();
    input.update_before(l_tokens.iter().map(|t| t.text));
    input.update_after(r_tokens.iter().map(|t| t.text));

    let changes = diff(
        Algorithm::Histogram,
        &input,
        HunkCollector { hunks: Vec::new() },
    );

    let mut left_ranges = Vec::new();
    let mut right_ranges = Vec::new();

    for (ls, lc, rs, rc) in changes {
        let l_start = ls.min(l_tokens.len());
        let l_end = (ls + lc).min(l_tokens.len());
        let r_start = rs.min(r_tokens.len());
        let r_end = (rs + rc).min(r_tokens.len());
        collect_merged_ranges(&l_tokens[l_start..l_end], &mut left_ranges);
        collect_merged_ranges(&r_tokens[r_start..r_end], &mut right_ranges);
    }

    (left_ranges, right_ranges)
}

fn collect_merged_ranges(tokens: &[WordToken<'_>], out: &mut Vec<InlineRange>) {
    for tok in tokens {
        if tok.text == "\n" || tok.start_col == tok.end_col {
            continue;
        }
        if let Some(last) = out.last_mut() {
            if last.line == tok.line && last.end_col == tok.start_col {
                last.end_col = tok.end_col;
                continue;
            }
        }
        out.push(InlineRange {
            line: tok.line,
            start_col: tok.start_col,
            end_col: tok.end_col,
        });
    }
}

pub fn compute_line_markers(head_text: &str, current_text: &str) -> Vec<LineMarker> {
    let head_lines = split_lines_keep_empty(head_text);
    let hunks = compute_diff(head_text, current_text, IgnoreWhitespace::None);

    hunks
        .into_iter()
        .map(|h| {
            let original_text = if h.left_count > 0 && h.left_start >= 1 {
                let s = (h.left_start - 1).min(head_lines.len());
                let e = (s + h.left_count).min(head_lines.len());
                head_lines[s..e].join("\n")
            } else {
                String::new()
            };

            match h.kind.as_str() {
                "insert" => LineMarker {
                    id: h.id,
                    kind: "added".to_string(),
                    start_line: h.right_start.max(1),
                    end_line: (h.right_start + h.right_count.saturating_sub(1)).max(1),
                    original_start: h.left_start,
                    original_count: 0,
                    original_text,
                },
                "delete" => LineMarker {
                    id: h.id,
                    kind: "deleted".to_string(),
                    start_line: h.right_start.max(1),
                    end_line: h.right_start.max(1),
                    original_start: h.left_start,
                    original_count: h.left_count,
                    original_text,
                },
                _ => LineMarker {
                    id: h.id,
                    kind: "modified".to_string(),
                    start_line: h.right_start.max(1),
                    end_line: (h.right_start + h.right_count.saturating_sub(1)).max(1),
                    original_start: h.left_start,
                    original_count: h.left_count,
                    original_text,
                },
            }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeChunk {
    pub id: usize,
    /// "common" | "ours" | "theirs" | "both-same" | "conflict"
    pub kind: String,
    pub base_start: usize,
    pub base_count: usize,
    pub ours_start: usize,
    pub ours_count: usize,
    pub theirs_start: usize,
    pub theirs_count: usize,
    pub base_text: String,
    pub ours_text: String,
    pub theirs_text: String,
}

/// Computes structured 3-way merge chunks aligned against `base` (F-ADV-03).
pub fn compute_three_way_merge(base: &str, ours: &str, theirs: &str) -> Vec<MergeChunk> {
    let base_lines = split_lines_keep_empty(base);
    let ours_lines = split_lines_keep_empty(ours);
    let theirs_lines = split_lines_keep_empty(theirs);

    let ours_hunks = compute_diff(base, ours, IgnoreWhitespace::None);
    let theirs_hunks = compute_diff(base, theirs, IgnoreWhitespace::None);

    // Map each hunk to a 0-based [start, end) interval in base + side range [s, e)
    #[derive(Clone, Debug)]
    struct SideEdit {
        b_start: usize,
        b_end: usize,
        s_start: usize,
        s_end: usize,
    }

    let to_edits = |hunks: Vec<DiffHunk>| -> Vec<SideEdit> {
        hunks
            .into_iter()
            .map(|h| {
                let b_start = if h.left_count > 0 {
                    h.left_start.saturating_sub(1)
                } else {
                    h.left_start
                };
                let b_end = b_start + h.left_count;
                let s_start = if h.right_count > 0 {
                    h.right_start.saturating_sub(1)
                } else {
                    h.right_start
                };
                let s_end = s_start + h.right_count;
                SideEdit {
                    b_start,
                    b_end,
                    s_start,
                    s_end,
                }
            })
            .collect()
    };

    let o_edits = to_edits(ours_hunks);
    let t_edits = to_edits(theirs_hunks);

    // Collect merged base intervals where either side has edits
    let mut regions: Vec<(usize, usize)> = Vec::new();
    let mut all_spans: Vec<(usize, usize)> = Vec::new();
    for e in &o_edits {
        all_spans.push((e.b_start, e.b_end));
    }
    for e in &t_edits {
        all_spans.push((e.b_start, e.b_end));
    }
    all_spans.sort_by_key(|&(s, e)| (s, e));

    for (s, e) in all_spans {
        if let Some(last) = regions.last_mut() {
            let overlaps = if last.0 == last.1 && s == e {
                s == last.1
            } else {
                s < last.1
            };
            if overlaps {
                if e > last.1 {
                    last.1 = e;
                }
                continue;
            }
        }
        regions.push((s, e));
    }

    // Helper: reconstruct side slice corresponding to base [bs, be)
    let slice_side =
        |edits: &[SideEdit], side_lines: &[&str], bs: usize, be: usize| -> (usize, usize, String) {
            let mut delta: isize = 0;
            for e in edits {
                let before_start = if be > bs {
                    e.b_end <= bs
                } else {
                    e.b_end < bs || (e.b_end == bs && e.b_start < bs)
                };
                if before_start {
                    delta += (e.s_end as isize - e.s_start as isize)
                        - (e.b_end as isize - e.b_start as isize);
                }
            }
            let start_s = (bs as isize + delta).max(0) as usize;
            let mut delta_end: isize = 0;
            for e in edits {
                if e.b_end <= be {
                    delta_end += (e.s_end as isize - e.s_start as isize)
                        - (e.b_end as isize - e.b_start as isize);
                }
            }
            let end_s =
                ((be as isize + delta_end).max(start_s as isize) as usize).min(side_lines.len());
            let start_clamped = start_s.min(end_s);
            let text = side_lines[start_clamped..end_s].join("\n");
            (start_clamped, end_s - start_clamped, text)
        };

    let mut chunks = Vec::new();
    let mut cursor = 0usize;
    let mut id = 0usize;

    for (rs, re) in regions {
        if rs > cursor {
            let b_text = base_lines[cursor..rs].join("\n");
            let (os, oc, o_text) = slice_side(&o_edits, &ours_lines, cursor, rs);
            let (ts, tc, t_text) = slice_side(&t_edits, &theirs_lines, cursor, rs);
            chunks.push(MergeChunk {
                id,
                kind: "common".to_string(),
                base_start: cursor + 1,
                base_count: rs - cursor,
                ours_start: os + 1,
                ours_count: oc,
                theirs_start: ts + 1,
                theirs_count: tc,
                base_text: b_text,
                ours_text: o_text,
                theirs_text: t_text,
            });
            id += 1;
        }

        let b_text = base_lines[rs.min(base_lines.len())..re.min(base_lines.len())].join("\n");
        let (os, oc, o_text) = slice_side(&o_edits, &ours_lines, rs, re);
        let (ts, tc, t_text) = slice_side(&t_edits, &theirs_lines, rs, re);

        let o_changed = o_text != b_text || oc != (re - rs);
        let t_changed = t_text != b_text || tc != (re - rs);

        let kind = match (o_changed, t_changed) {
            (false, false) => "common",
            (true, false) => "ours",
            (false, true) => "theirs",
            (true, true) if o_text == t_text => "both-same",
            (true, true) => "conflict",
        };

        chunks.push(MergeChunk {
            id,
            kind: kind.to_string(),
            base_start: if re > rs { rs + 1 } else { rs },
            base_count: re - rs,
            ours_start: if oc > 0 { os + 1 } else { os },
            ours_count: oc,
            theirs_start: if tc > 0 { ts + 1 } else { ts },
            theirs_count: tc,
            base_text: b_text,
            ours_text: o_text,
            theirs_text: t_text,
        });
        id += 1;
        cursor = re;
    }

    if cursor < base_lines.len() {
        let re = base_lines.len();
        let b_text = base_lines[cursor..re].join("\n");
        let (os, oc, o_text) = slice_side(&o_edits, &ours_lines, cursor, re);
        let (ts, tc, t_text) = slice_side(&t_edits, &theirs_lines, cursor, re);
        chunks.push(MergeChunk {
            id,
            kind: "common".to_string(),
            base_start: cursor + 1,
            base_count: re - cursor,
            ours_start: os + 1,
            ours_count: oc,
            theirs_start: ts + 1,
            theirs_count: tc,
            base_text: b_text,
            ours_text: o_text,
            theirs_text: t_text,
        });
    }

    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_insert_modify_delete_and_word_ranges() {
        let left = "line1\nlet x = foo(1);\nold_line\nline4";
        let right = "line1\nlet x = bar(1);\nnew_line\nadded_line\nline4";
        let hunks = compute_diff(left, right, IgnoreWhitespace::None);
        assert_eq!(hunks.len(), 1);
        assert_eq!(hunks[0].kind, "modify");
        assert_eq!(hunks[0].left_start, 2);
        assert_eq!(hunks[0].left_count, 2);
        assert_eq!(hunks[0].right_start, 2);
        assert_eq!(hunks[0].right_count, 3);
        assert!(!hunks[0].left_word_ranges.is_empty());
        assert!(!hunks[0].right_word_ranges.is_empty());
    }

    #[test]
    fn ignore_whitespace_modes_work() {
        let left = "  hello  world\n\nfoo";
        let right = "hello world\nfoo";
        assert!(!compute_diff(left, right, IgnoreWhitespace::None).is_empty());
        assert!(compute_diff(left, right, IgnoreWhitespace::AllAndBlankLines).is_empty());
    }

    #[test]
    fn line_markers_capture_original_text() {
        let head = "a\nb\nc\nd";
        let cur = "a\nB\nd\ne";
        let markers = compute_line_markers(head, cur);
        assert_eq!(markers.len(), 2);
        assert_eq!(markers[0].kind, "modified");
        assert_eq!(markers[0].original_text, "b\nc");
        assert_eq!(markers[1].kind, "added");
        assert_eq!(markers[1].start_line, 4);
    }

    #[test]
    fn three_way_merge_identifies_ours_theirs_both_and_conflict() {
        let base = "a\nb\nx\nc\nd\ne";
        let ours = "a_ours\nb\nx\nc_conflict_o\nd\ne_same";
        let theirs = "a\nb_theirs\nx\nc_conflict_t\nd\ne_same";
        let chunks = compute_three_way_merge(base, ours, theirs);
        assert!(chunks
            .iter()
            .any(|c| c.kind == "ours" && c.ours_text == "a_ours"));
        assert!(chunks
            .iter()
            .any(|c| c.kind == "theirs" && c.theirs_text == "b_theirs"));
        assert!(chunks.iter().any(|c| c.kind == "conflict"
            && c.ours_text == "c_conflict_o"
            && c.theirs_text == "c_conflict_t"));
        assert!(chunks
            .iter()
            .any(|c| c.kind == "both-same" && c.ours_text == "e_same"));
    }
}
