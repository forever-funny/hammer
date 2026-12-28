use crate::gitenv::GitEnv;
use crate::platform::configure_no_window_sync;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectKind {
    Git,
    Folder,
}

impl ProjectKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Git => "git",
            Self::Folder => "folder",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedProjectKind {
    pub kind: ProjectKind,
    /// Security & IPC coordinate root: `repo_root` for Git projects, `root` for plain folders.
    pub access_root: PathBuf,
    pub repo_root: Option<PathBuf>,
    pub git_dir: Option<PathBuf>,
    /// `/` separated path of `root` relative to `access_root` (empty if `root == access_root`).
    pub view_prefix: String,
}

impl DetectedProjectKind {
    pub fn folder(root: &Path) -> Self {
        Self {
            kind: ProjectKind::Folder,
            access_root: root.to_path_buf(),
            repo_root: None,
            git_dir: None,
            view_prefix: String::new(),
        }
    }
}

/// Computes `root` relative to `access_root` as a `/` separated string without leading/trailing slash.
pub fn compute_view_prefix(access_root: &Path, root: &Path) -> String {
    let rel = if let Ok(r) = root.strip_prefix(access_root) {
        Some(r.to_path_buf())
    } else {
        #[cfg(windows)]
        {
            let a_raw = access_root.to_string_lossy().replace('\\', "/");
            let r_raw = root.to_string_lossy().replace('\\', "/");
            let a_str = a_raw
                .strip_prefix("//?/")
                .unwrap_or(&a_raw)
                .trim_end_matches('/');
            let r_str = r_raw
                .strip_prefix("//?/")
                .unwrap_or(&r_raw)
                .trim_end_matches('/');
            let a_low = a_str.to_ascii_lowercase();
            let r_low = r_str.to_ascii_lowercase();
            if r_low == a_low {
                Some(PathBuf::new())
            } else if r_low.starts_with(&format!("{a_low}/")) {
                let prefix_len = a_str.len() + 1;
                r_str.get(prefix_len..).map(PathBuf::from)
            } else {
                None
            }
        }
        #[cfg(not(windows))]
        {
            None
        }
    };

    let Some(rel_path) = rel else {
        return String::new();
    };

    rel_path
        .components()
        .filter_map(|c| match c {
            Component::Normal(p) => Some(p.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Detects whether `root` is a Git repository (or subdirectory inside one) using `git rev-parse`
/// according to Spec 7.9.
pub fn detect_project_kind(root: &Path, git_env: &GitEnv) -> DetectedProjectKind {
    if !git_env.available {
        return DetectedProjectKind::folder(root);
    }
    let Some(git_exe) = git_env.path.as_deref() else {
        return DetectedProjectKind::folder(root);
    };
    if !root.is_dir() {
        return DetectedProjectKind::folder(root);
    }

    let mut cmd = std::process::Command::new(git_exe);
    configure_no_window_sync(&mut cmd);
    cmd.arg("-C")
        .arg(root)
        .args([
            "-c",
            "core.quotepath=false",
            "rev-parse",
            "--show-toplevel",
            "--absolute-git-dir",
        ])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let Ok(output) = cmd.output() else {
        return DetectedProjectKind::folder(root);
    };
    if !output.status.success() {
        return DetectedProjectKind::folder(root);
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let lines: Vec<&str> = stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.len() < 2 {
        return DetectedProjectKind::folder(root);
    }

    let raw_repo_root = PathBuf::from(lines[0]);
    let raw_git_dir = PathBuf::from(lines[1]);
    let repo_root = dunce::canonicalize(&raw_repo_root).unwrap_or(raw_repo_root);
    let git_dir = dunce::canonicalize(&raw_git_dir).unwrap_or(raw_git_dir);
    let canon_root = dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let view_prefix = compute_view_prefix(&repo_root, &canon_root);

    DetectedProjectKind {
        kind: ProjectKind::Git,
        access_root: repo_root.clone(),
        repo_root: Some(repo_root),
        git_dir: Some(git_dir),
        view_prefix,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitenv::detect_git_env;
    use tempfile::TempDir;

    #[tokio::test]
    async fn detects_folder_repo_root_and_repo_subdir() {
        let git_env = detect_git_env(None).await;
        assert!(git_env.available);

        let dir = TempDir::new().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();

        // 1. Plain folder
        let plain = detect_project_kind(&root, &git_env);
        assert_eq!(plain.kind, ProjectKind::Folder);
        assert_eq!(plain.access_root, root);
        assert_eq!(plain.view_prefix, "");

        // 2. When Git is unavailable, always Folder
        let no_git = GitEnv::unavailable();
        let forced_plain = detect_project_kind(&root, &no_git);
        assert_eq!(forced_plain.kind, ProjectKind::Folder);

        // 3. Initialize Git repo
        let mut cmd = std::process::Command::new(git_env.path.as_deref().unwrap());
        configure_no_window_sync(&mut cmd);
        let status = cmd
            .current_dir(&root)
            .args(["init", "-b", "main"])
            .status()
            .unwrap();
        assert!(status.success());

        let repo_det = detect_project_kind(&root, &git_env);
        assert_eq!(repo_det.kind, ProjectKind::Git);
        assert_eq!(repo_det.access_root, root);
        assert_eq!(repo_det.view_prefix, "");
        assert!(repo_det.git_dir.is_some());

        // 4. Subdirectory inside Git repo
        let sub = root.join("docs").join("nested");
        std::fs::create_dir_all(&sub).unwrap();
        let sub_canon = dunce::canonicalize(&sub).unwrap();
        let sub_det = detect_project_kind(&sub_canon, &git_env);
        assert_eq!(sub_det.kind, ProjectKind::Git);
        assert_eq!(sub_det.access_root, root);
        assert_eq!(sub_det.repo_root.as_deref(), Some(root.as_path()));
        assert_eq!(sub_det.view_prefix, "docs/nested");

        // 5. Git unavailable overrides even a real Git repo
        let degraded = detect_project_kind(&sub_canon, &no_git);
        assert_eq!(degraded.kind, ProjectKind::Folder);
        assert_eq!(degraded.access_root, sub_canon);
        assert_eq!(degraded.view_prefix, "");
    }
}
