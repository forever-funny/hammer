use crate::error::{AppError, AppResult};
use crate::git::log::CachedLogData;
use crate::git::status::StatusSnapshot;
use crate::project::kind::{DetectedProjectKind, ProjectKind};
use dashmap::DashMap;
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub id: String,
    pub root: String,
    pub name: String,
    pub kind: String, // "git" | "folder"
    pub repo_root: Option<String>,
    pub repo_name: Option<String>,
    pub view_prefix: String,
    pub modules: Vec<String>,
}

pub struct ProjectContext {
    pub id: String,
    /// The folder opened by the user (file tree starts here).
    pub root: PathBuf,
    pub name: String,
    pub kind_state: RwLock<DetectedProjectKind>,
    /// Shared per canonical `git_dir` so sibling projects in the same repo serialize git writes.
    pub git_lock: RwLock<Arc<tokio::sync::Mutex<()>>>,
    pub status_refresh_lock: Arc<tokio::sync::Mutex<()>>,
    pub status_cache: RwLock<Option<StatusSnapshot>>,
    pub log_cache: RwLock<Option<CachedLogData>>,
    pub modules: RwLock<Vec<String>>,
    pub active_tasks: DashMap<String, oneshot::Sender<()>>,
    pub active_searches: DashMap<String, Arc<AtomicBool>>,
    pub watcher_stop: Mutex<Option<oneshot::Sender<()>>>,
    pub dirty: AtomicBool,
}

impl ProjectContext {
    pub fn new(
        id: String,
        root: PathBuf,
        detected: DetectedProjectKind,
        git_lock: Arc<tokio::sync::Mutex<()>>,
    ) -> Self {
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| root.to_string_lossy().to_string());

        Self {
            id,
            root,
            name,
            kind_state: RwLock::new(detected),
            git_lock: RwLock::new(git_lock),
            status_refresh_lock: Arc::new(tokio::sync::Mutex::new(())),
            status_cache: RwLock::new(None),
            log_cache: RwLock::new(None),
            modules: RwLock::new(Vec::new()),
            active_tasks: DashMap::new(),
            active_searches: DashMap::new(),
            watcher_stop: Mutex::new(None),
            dirty: AtomicBool::new(false),
        }
    }

    pub fn info(&self) -> ProjectInfo {
        let ks = self.kind_state.read().clone();
        let repo_name = ks.repo_root.as_ref().map(|r| {
            r.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| r.to_string_lossy().to_string())
        });
        ProjectInfo {
            id: self.id.clone(),
            root: self.root.to_string_lossy().to_string(),
            name: self.name.clone(),
            kind: ks.kind.as_str().to_string(),
            repo_root: ks.repo_root.map(|p| p.to_string_lossy().to_string()),
            repo_name,
            view_prefix: ks.view_prefix,
            modules: self.modules.read().clone(),
        }
    }

    pub fn kind(&self) -> ProjectKind {
        self.kind_state.read().kind
    }

    pub fn is_git_repo(&self) -> bool {
        self.kind_state.read().kind == ProjectKind::Git
    }

    pub fn access_root(&self) -> PathBuf {
        self.kind_state.read().access_root.clone()
    }

    pub fn repo_root(&self) -> Option<PathBuf> {
        self.kind_state.read().repo_root.clone()
    }

    pub fn git_dir(&self) -> Option<PathBuf> {
        self.kind_state.read().git_dir.clone()
    }

    pub fn view_prefix(&self) -> String {
        self.kind_state.read().view_prefix.clone()
    }

    pub fn git_lock_arc(&self) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(&self.git_lock.read())
    }

    pub fn set_kind_state(
        &self,
        detected: DetectedProjectKind,
        git_lock: Arc<tokio::sync::Mutex<()>>,
    ) {
        *self.kind_state.write() = detected;
        *self.git_lock.write() = git_lock;
    }

    pub fn set_dirty(&self, dirty: bool) {
        self.dirty.store(dirty, Ordering::Relaxed);
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty.load(Ordering::Relaxed)
    }

    pub fn has_active_tasks(&self) -> bool {
        !self.active_tasks.is_empty()
    }

    pub fn invalidate_log_cache(&self) {
        *self.log_cache.write() = None;
    }

    pub fn stop_background_work(&self) {
        if let Some(tx) = self.watcher_stop.lock().take() {
            let _ = tx.send(());
        }
        for entry in self.active_searches.iter() {
            entry.value().store(true, Ordering::Relaxed);
        }
        self.active_searches.clear();
    }

    /// Resolves a `/` separated relative path safely within `self.access_root()` (Spec 7.9).
    pub fn resolve_safe_path(&self, rel_path: &str) -> AppResult<PathBuf> {
        let access_root = self.access_root();
        resolve_path_within(&access_root, rel_path)
    }

    /// Converts an absolute path inside `self.access_root()` into a `/` separated relative path.
    pub fn to_rel_path(&self, abs_path: &Path) -> Option<String> {
        let access_root = self.access_root();
        path_to_rel(&access_root, abs_path)
    }
}

/// Resolves a `/` separated relative path safely within `base_root`, preventing traversal or symlink escape.
pub fn resolve_path_within(base_root: &Path, rel_path: &str) -> AppResult<PathBuf> {
    let cleaned = rel_path.replace('\\', "/");
    let trimmed = cleaned.trim_start_matches('/');
    if trimmed.is_empty() {
        return Ok(base_root.to_path_buf());
    }

    let mut normalized = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::invalid_path(format!(
                    "非法路径（不允许越界访问）: {rel_path}"
                )));
            }
        }
    }

    let joined = base_root.join(&normalized);
    if joined.exists() {
        if let Ok(canon) = dunce::canonicalize(&joined) {
            let canon_base =
                dunce::canonicalize(base_root).unwrap_or_else(|_| base_root.to_path_buf());
            if !starts_with_path(&canon, &canon_base) {
                return Err(AppError::invalid_path(format!(
                    "路径指向允许根目录之外: {rel_path}"
                )));
            }
        }
    }
    Ok(joined)
}

#[cfg(windows)]
fn normalize_win_path_str(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    s.strip_prefix("//?/")
        .unwrap_or(&s)
        .trim_end_matches('/')
        .to_string()
}

pub fn path_to_rel(base_root: &Path, abs_path: &Path) -> Option<String> {
    if let Ok(rel) = abs_path.strip_prefix(base_root) {
        let s = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(p) => Some(p.to_string_lossy().to_string()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("/");
        return Some(s);
    }
    #[cfg(windows)]
    {
        let base_trim = normalize_win_path_str(base_root);
        let abs_trim = normalize_win_path_str(abs_path);
        let base_low = base_trim.to_ascii_lowercase();
        let abs_low = abs_trim.to_ascii_lowercase();
        if abs_low == base_low {
            return Some(String::new());
        }
        if abs_low.starts_with(&format!("{base_low}/")) {
            return abs_trim.get(base_trim.len() + 1..).map(ToString::to_string);
        }
    }
    None
}

pub fn starts_with_path(child: &Path, parent: &Path) -> bool {
    if child.starts_with(parent) {
        return true;
    }
    #[cfg(windows)]
    {
        let c = normalize_win_path_str(child).to_ascii_lowercase();
        let p = normalize_win_path_str(parent).to_ascii_lowercase();
        c == p || c.starts_with(&format!("{p}/"))
    }
    #[cfg(not(windows))]
    {
        false
    }
}
