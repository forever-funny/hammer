use crate::error::AppResult;
use crate::platform::is_hidden;
use crate::project::context::ProjectContext;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::WalkBuilder;
use serde::Serialize;
use std::cmp::Ordering;
use std::collections::BTreeSet;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub mtime_ms: u64,
    pub ignored: bool,
    pub hidden: bool,
}

pub fn list_dir(ctx: &ProjectContext, rel_path: &str) -> AppResult<Vec<FsEntry>> {
    let dir_path = ctx.resolve_safe_path(rel_path)?;
    if !dir_path.is_dir() {
        return Ok(Vec::new());
    }

    // Spec 4.11: Plain folders / Git-unavailable folders do not dim gitignored files.
    let access_root = ctx.access_root();
    let gitignore = if ctx.is_git_repo() {
        build_gitignore_chain(&access_root, ctx.git_dir().as_deref(), &dir_path)
    } else {
        None
    };

    let mut entries = Vec::new();
    let read_dir = std::fs::read_dir(&dir_path)?;
    let clean_rel = rel_path.replace('\\', "/");
    let clean_rel = clean_rel.trim_matches('/');

    for entry_res in read_dir {
        let Ok(entry) = entry_res else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().to_string();
        // F-FS-01: show all files and folders except `.git` itself
        if name == ".git" {
            continue;
        }
        let abs = entry.path();
        let Ok(symlink_meta) = std::fs::symlink_metadata(&abs) else {
            continue;
        };
        let is_symlink = symlink_meta.file_type().is_symlink();
        let meta = std::fs::metadata(&abs).unwrap_or(symlink_meta);
        let is_dir = meta.is_dir();
        let size = if is_dir { 0 } else { meta.len() };
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let entry_rel = if clean_rel.is_empty() {
            name.clone()
        } else {
            format!("{clean_rel}/{name}")
        };

        let ignored = gitignore
            .as_ref()
            .map(|gi| gi.matched_path_or_any_parents(&abs, is_dir).is_ignore())
            .unwrap_or(false);
        let hidden = is_hidden(&abs, &name);

        entries.push(FsEntry {
            name,
            rel_path: entry_rel,
            is_dir,
            is_symlink,
            size,
            mtime_ms,
            ignored,
            hidden,
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => natural_cmp_ignore_case(&a.name, &b.name),
    });

    Ok(entries)
}

fn build_gitignore_chain(
    access_root: &Path,
    git_dir: Option<&Path>,
    dir: &Path,
) -> Option<Gitignore> {
    let mut builder = GitignoreBuilder::new(access_root);
    let mut chain = Vec::new();
    let mut cur = Some(dir);
    while let Some(p) = cur {
        chain.push(p.to_path_buf());
        if p == access_root {
            break;
        }
        cur = p.parent();
    }
    chain.reverse();

    let mut added_any = false;
    if let Some(gd) = git_dir {
        let exclude = gd.join("info").join("exclude");
        if exclude.is_file() {
            let _ = builder.add(&exclude);
            added_any = true;
        }
    }

    for folder in chain {
        let gi = folder.join(".gitignore");
        if gi.is_file() {
            let _ = builder.add(&gi);
            added_any = true;
        }
    }

    if !added_any {
        return None;
    }
    builder.build().ok()
}

pub fn is_module_marker_file(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "pom.xml"
            | "build.gradle"
            | "build.gradle.kts"
            | "settings.gradle"
            | "settings.gradle.kts"
            | "package.json"
            | "cargo.toml"
            | "go.mod"
            | "pyproject.toml"
            | "setup.py"
            | "composer.json"
            | "gemfile"
            | "pubspec.yaml"
    ) || lower.ends_with(".csproj")
        || lower.ends_with(".sln")
}

/// Scans `root` up to depth 8 (respecting .gitignore) for module roots containing build files.
pub fn scan_modules(root: &Path) -> Vec<String> {
    let mut modules = BTreeSet::new();
    let walker = WalkBuilder::new(root)
        .max_depth(Some(8))
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .filter_entry(|entry| {
            entry
                .file_name()
                .to_str()
                .map(|n| n != ".git" && n != "node_modules" && n != "target")
                .unwrap_or(true)
        })
        .build();

    for dent in walker.flatten() {
        if dent.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            if let Some(name) = dent.file_name().to_str() {
                if is_module_marker_file(name) {
                    if let Some(parent) = dent.path().parent() {
                        if let Ok(rel) = parent.strip_prefix(root) {
                            let rel_str = rel
                                .components()
                                .map(|c| c.as_os_str().to_string_lossy().to_string())
                                .collect::<Vec<_>>()
                                .join("/");
                            modules.insert(rel_str);
                        }
                    }
                }
            }
        }
    }

    modules.into_iter().collect()
}

fn natural_cmp_ignore_case(a: &str, b: &str) -> Ordering {
    let al = a.to_ascii_lowercase();
    let bl = b.to_ascii_lowercase();
    al.cmp(&bl).then_with(|| a.cmp(b))
}
