use crate::error::{AppError, AppResult};
use crate::gitenv::GitEnv;
use crate::project::context::ProjectContext;
use crate::settings::{load_settings, AppSettings};
use crate::window::state::WindowStateManager;
use crate::workspace::loose::{create_loose_watcher, LooseWatcherManager};
use crate::workspace::registry::{EntryRef, WorkspaceRegistry, WorkspaceState};
use crate::workspace::route::OpenResult;
use dashmap::{DashMap, DashSet};
use parking_lot::{Mutex, RwLock};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

pub struct AppState {
    pub data_dir: PathBuf,
    pub workspace: WorkspaceRegistry,
    pub projects: DashMap<String, Arc<ProjectContext>>,
    pub lru_order: Mutex<Vec<String>>,
    /// Shared per canonical `git_dir` so multiple projects pointing to the same repo serialize git writes.
    pub git_locks: DashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>,
    pub clone_tasks: Arc<DashMap<String, oneshot::Sender<()>>>,
    pub git_env: RwLock<GitEnv>,
    pub settings: RwLock<AppSettings>,
    pub loose_watcher: Arc<LooseWatcherManager>,
    pub window_state: WindowStateManager,
    pub allowed_external_opens: DashSet<String>,
    pub pending_open_results: Mutex<Vec<OpenResult>>,
}

impl AppState {
    pub fn new(data_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&data_dir);
        let settings = load_settings(&data_dir);
        let workspace = WorkspaceRegistry::load(data_dir.clone());
        let window_state = WindowStateManager::new(data_dir.clone());
        Self {
            data_dir,
            workspace,
            projects: DashMap::new(),
            lru_order: Mutex::new(Vec::new()),
            git_locks: DashMap::new(),
            clone_tasks: Arc::new(DashMap::new()),
            git_env: RwLock::new(GitEnv::default()),
            settings: RwLock::new(settings),
            loose_watcher: create_loose_watcher(),
            window_state,
            allowed_external_opens: DashSet::new(),
            pending_open_results: Mutex::new(Vec::new()),
        }
    }

    pub fn get_project(&self, project_id: &str) -> AppResult<Arc<ProjectContext>> {
        self.projects
            .get(project_id)
            .map(|entry| Arc::clone(entry.value()))
            .ok_or_else(|| AppError::project_not_loaded(project_id))
    }

    /// Returns the detected Git executable path, or `None` if Git is unavailable.
    pub fn git_executable(&self) -> Option<String> {
        let env = self.git_env.read();
        if env.available {
            env.path.clone()
        } else {
            None
        }
    }

    pub fn require_git_executable(&self) -> AppResult<String> {
        self.git_executable().ok_or_else(AppError::git_unavailable)
    }

    pub fn git_lock_for(&self, git_dir: Option<&Path>) -> Arc<tokio::sync::Mutex<()>> {
        if let Some(gd) = git_dir {
            let key = dunce::canonicalize(gd).unwrap_or_else(|_| gd.to_path_buf());
            return Arc::clone(
                self.git_locks
                    .entry(key)
                    .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                    .value(),
            );
        }
        Arc::new(tokio::sync::Mutex::new(()))
    }

    pub fn touch_lru(&self, project_id: &str) {
        let mut lru = self.lru_order.lock();
        lru.retain(|id| id != project_id);
        lru.push(project_id.to_string());
    }

    pub fn remove_from_lru(&self, project_id: &str) {
        let mut lru = self.lru_order.lock();
        lru.retain(|id| id != project_id);
    }

    pub fn loaded_project_ids(&self) -> HashSet<String> {
        self.projects.iter().map(|e| e.key().clone()).collect()
    }

    pub fn workspace_snapshot(&self) -> WorkspaceState {
        self.workspace.snapshot(&self.loaded_project_ids())
    }

    pub fn emit_workspace_changed(&self, app: &AppHandle) {
        let snap = self.workspace_snapshot();
        let _ = app.emit_to("main", "workspace://changed", snap);
    }

    pub fn set_active_ref(&self, entry: Option<EntryRef>) -> AppResult<()> {
        self.workspace.set_active(entry)
    }

    pub fn shutdown(&self) {
        self.window_state.flush();
        self.loose_watcher.stop();
        let clone_keys: Vec<String> = self.clone_tasks.iter().map(|e| e.key().clone()).collect();
        for key in clone_keys {
            if let Some((_, tx)) = self.clone_tasks.remove(&key) {
                let _ = tx.send(());
            }
        }
        for entry in self.projects.iter() {
            entry.value().stop_background_work();
        }
        self.projects.clear();
    }
}
