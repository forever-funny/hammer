use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditorConfigIndent {
    pub indent_size: Option<usize>,
    pub use_tabs: Option<bool>,
}

/// Resolves `.editorconfig` `indent_size` / `tab_width` / `indent_style` for `target_file`,
/// walking up directories until `stop_dir` or `root = true` (F-FMT-12).
pub fn resolve_editorconfig(target_file: &Path, stop_dir: &Path) -> EditorConfigIndent {
    let mut configs = Vec::new();
    let mut cur = target_file.parent();

    while let Some(dir) = cur {
        let ec = dir.join(".editorconfig");
        if ec.is_file() {
            if let Ok(content) = std::fs::read_to_string(&ec) {
                let is_root = has_root_true(&content);
                configs.push((dir.to_path_buf(), content));
                if is_root {
                    break;
                }
            }
        }
        if dir == stop_dir {
            break;
        }
        cur = dir.parent();
    }

    // Apply from outermost to innermost so closer `.editorconfig` wins
    configs.reverse();

    let mut result = EditorConfigIndent::default();
    for (dir, content) in configs {
        let rel = target_file
            .strip_prefix(&dir)
            .unwrap_or(target_file)
            .to_string_lossy()
            .replace('\\', "/");
        apply_editorconfig_content(&content, &rel, &mut result);
    }
    result
}

fn has_root_true(content: &str) -> bool {
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            break;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim().eq_ignore_ascii_case("root") && v.trim().eq_ignore_ascii_case("true") {
                return true;
            }
        }
    }
    false
}

fn apply_editorconfig_content(content: &str, rel_path: &str, out: &mut EditorConfigIndent) {
    let mut active_match = false;
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);

    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let pattern = &line[1..line.len() - 1];
            active_match = match_ec_pattern(pattern, rel_path, file_name);
            continue;
        }
        if !active_match {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_ascii_lowercase();
            match key.as_str() {
                "indent_style" => {
                    if val == "tab" {
                        out.use_tabs = Some(true);
                    } else if val == "space" {
                        out.use_tabs = Some(false);
                    }
                }
                "indent_size" => {
                    if let Ok(n) = val.parse::<usize>() {
                        if (1..=16).contains(&n) {
                            out.indent_size = Some(n);
                        }
                    }
                }
                "tab_width" if out.indent_size.is_none() => {
                    if let Ok(n) = val.parse::<usize>() {
                        if (1..=16).contains(&n) {
                            out.indent_size = Some(n);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

fn match_ec_pattern(pattern: &str, rel_path: &str, file_name: &str) -> bool {
    let expanded = expand_braces(pattern);
    for pat in expanded {
        let target = if pat.contains('/') {
            rel_path
        } else {
            file_name
        };
        if simple_glob_match(&pat, target) {
            return true;
        }
    }
    false
}

fn expand_braces(pattern: &str) -> Vec<String> {
    if let (Some(open), Some(close)) = (pattern.find('{'), pattern.find('}')) {
        if open < close {
            let prefix = &pattern[..open];
            let suffix = &pattern[close + 1..];
            let inner = &pattern[open + 1..close];
            let mut res = Vec::new();
            for opt in inner.split(',') {
                for tail in expand_braces(&format!("{prefix}{opt}{suffix}")) {
                    res.push(tail);
                }
            }
            return res;
        }
    }
    vec![pattern.to_string()]
}

fn simple_glob_match(pat: &str, text: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_p: Option<usize> = None;
    let mut star_t: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn resolves_editorconfig_hierarchy_and_globs() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join(".editorconfig"),
            "root = true\n[*]\nindent_style = space\nindent_size = 2\n\n[*.{java,xml}]\nindent_size = 4\n",
        )
        .unwrap();
        let sub = root.join("src");
        std::fs::create_dir_all(&sub).unwrap();
        let ts_file = sub.join("app.ts");
        let xml_file = sub.join("pom.xml");
        std::fs::write(&ts_file, "").unwrap();
        std::fs::write(&xml_file, "").unwrap();

        let ts_cfg = resolve_editorconfig(&ts_file, root);
        assert_eq!(ts_cfg.indent_size, Some(2));
        assert_eq!(ts_cfg.use_tabs, Some(false));

        let xml_cfg = resolve_editorconfig(&xml_file, root);
        assert_eq!(xml_cfg.indent_size, Some(4));
    }
}
