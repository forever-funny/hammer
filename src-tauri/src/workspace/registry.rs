use crate::error::{AppError, AppResult};
use crate::project::context::starts_with_path;
use crate::project::ui_state::path_id;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EntryRef {
    Project(String),
    File(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Project(String),
    File(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEntry {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: String, // "git" | "folder"
    #[serde(default)]
    pub missing: bool,
    #[serde(default)]
    pub loaded: bool,
    pub cached_branch: Option<String>,
    pub cached_ahead: Option<u32>,
    pub cached_behind: Option<u32>,
    pub cached_changes: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LooseFileEntry {
    pub id: String,
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub missing: bool,
    #[serde(default)]
    pub temporary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    pub version: u32,
    pub projects: Vec<ProjectEntry>,
    pub files: Vec<LooseFileEntry>,
    pub active: Option<EntryRef>,
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: u32,
    #[serde(default)]
    pub projects_collapsed: bool,
    #[serde(default)]
    pub files_collapsed: bool,
    #[serde(default)]
    pub files_first: bool,
}

fn default_sidebar_width() -> u32 {
    280
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            version: 1,
            projects: Vec::new(),
            files: Vec::new(),
            active: None,
            sidebar_width: default_sidebar_width(),
            projects_collapsed: false,
            files_collapsed: false,
            files_first: false,
        }
    }
}

pub struct WorkspaceRegistry {
    data_dir: PathBuf,
    state: RwLock<WorkspaceState>,
}

fn display_name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

fn paths_equal(a: &str, b: &Path) -> bool {
    let ap = Path::new(a);
    #[cfg(windows)]
    {
        ap.to_string_lossy()
            .replace('\\', "/")
            .eq_ignore_ascii_case(&b.to_string_lossy().replace('\\', "/"))
    }
    #[cfg(not(windows))]
    {
        ap == b
    }
}

impl WorkspaceRegistry {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("workspaces.json");
        let mut ws = std::fs::read_to_string(&file_path)
            .ok()
            .and_then(|txt| serde_json::from_str::<WorkspaceState>(&txt).ok())
            .filter(|w| w.version == 1)
            .unwrap_or_default();

        // Refresh missing flags on startup and reset loaded flags
        for p in &mut ws.projects {
            p.loaded = false;
            p.missing = !Path::new(&p.path).is_dir();
        }
        for f in &mut ws.files {
            f.missing = if f.temporary {
                false
            } else {
                !Path::new(&f.path).is_file()
            };
        }
        ws.sidebar_width = ws.sidebar_width.clamp(200, 480);

        // Validate active still points to an existing entry
        if let Some(ref active) = ws.active {
            let valid = match active {
                EntryRef::Project(id) => ws.projects.iter().any(|p| &p.id == id),
                EntryRef::File(id) => ws.files.iter().any(|f| &f.id == id),
            };
            if !valid {
                ws.active = ws
                    .projects
                    .first()
                    .map(|p| EntryRef::Project(p.id.clone()))
                    .or_else(|| ws.files.first().map(|f| EntryRef::File(f.id.clone())));
            }
        }

        let reg = Self {
            data_dir,
            state: RwLock::new(ws),
        };
        let _ = reg.persist();
        reg
    }

    pub fn persist(&self) -> AppResult<()> {
        let mut snap = self.state.read().clone();
        for p in &mut snap.projects {
            p.loaded = false;
        }
        std::fs::create_dir_all(&self.data_dir)?;
        let p = self.data_dir.join("workspaces.json");
        std::fs::write(p, serde_json::to_string_pretty(&snap)?)?;
        Ok(())
    }

    pub fn snapshot(&self, loaded_project_ids: &HashSet<String>) -> WorkspaceState {
        let mut snap = self.state.read().clone();
        for p in &mut snap.projects {
            p.loaded = loaded_project_ids.contains(&p.id);
        }
        snap
    }

    pub fn active(&self) -> Option<EntryRef> {
        self.state.read().active.clone()
    }

    pub fn get_project(&self, id: &str) -> Option<ProjectEntry> {
        self.state
            .read()
            .projects
            .iter()
            .find(|p| p.id == id)
            .cloned()
    }

    pub fn get_file(&self, id: &str) -> Option<LooseFileEntry> {
        self.state.read().files.iter().find(|f| f.id == id).cloned()
    }

    pub fn list_files(&self) -> Vec<LooseFileEntry> {
        self.state.read().files.clone()
    }

    pub fn list_projects(&self) -> Vec<ProjectEntry> {
        self.state.read().projects.clone()
    }

    /// Adds a project folder if not already present (dedup by canonical path), returning `(entry, was_added)`.
    pub fn add_or_find_project(
        &self,
        canonical_dir: &Path,
        kind: &str,
    ) -> AppResult<(ProjectEntry, bool)> {
        let id = path_id(canonical_dir);
        let path_str = canonical_dir.to_string_lossy().to_string();
        let mut guard = self.state.write();

        if let Some(existing) = guard
            .projects
            .iter_mut()
            .find(|p| p.id == id || paths_equal(&p.path, canonical_dir))
        {
            existing.path = path_str;
            existing.name = display_name_of(canonical_dir);
            existing.kind = kind.to_string();
            existing.missing = false;
            let cloned = existing.clone();
            drop(guard);
            self.persist()?;
            return Ok((cloned, false));
        }

        let entry = ProjectEntry {
            id,
            path: path_str,
            name: display_name_of(canonical_dir),
            kind: kind.to_string(),
            missing: false,
            loaded: false,
            cached_branch: None,
            cached_ahead: None,
            cached_behind: None,
            cached_changes: None,
        };
        guard.projects.push(entry.clone());
        drop(guard);
        self.persist()?;
        Ok((entry, true))
    }

    /// Adds a loose file if not already present (dedup by canonical path), returning `(entry, was_added)`.
    pub fn add_or_find_file(&self, canonical_file: &Path) -> AppResult<(LooseFileEntry, bool)> {
        let id = path_id(canonical_file);
        let path_str = canonical_file.to_string_lossy().to_string();
        let mut guard = self.state.write();

        if let Some(existing) = guard
            .files
            .iter_mut()
            .find(|f| !f.temporary && (f.id == id || paths_equal(&f.path, canonical_file)))
        {
            existing.path = path_str;
            existing.name = display_name_of(canonical_file);
            existing.missing = false;
            existing.temporary = false;
            let cloned = existing.clone();
            drop(guard);
            self.persist()?;
            return Ok((cloned, false));
        }

        let entry = LooseFileEntry {
            id,
            path: path_str,
            name: display_name_of(canonical_file),
            missing: false,
            temporary: false,
        };
        guard.files.push(entry.clone());
        drop(guard);
        self.persist()?;
        Ok((entry, true))
    }

    /// Creates a new Notepad++-style temporary (scratch) file entry not yet backed by a disk path.
    pub fn create_temp_file(&self) -> AppResult<LooseFileEntry> {
        let mut guard = self.state.write();
        let mut n = 1usize;
        let name = loop {
            let candidate = format!("未命名 {n}");
            let taken = guard
                .files
                .iter()
                .any(|f| f.name.eq_ignore_ascii_case(&candidate));
            if !taken {
                break candidate;
            }
            n += 1;
        };
        let id = format!("temp-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        let entry = LooseFileEntry {
            id: id.clone(),
            path: String::new(),
            name,
            missing: false,
            temporary: true,
        };
        guard.files.push(entry.clone());
        guard.active = Some(EntryRef::File(id));
        guard.files_collapsed = false;
        drop(guard);
        self.persist()?;
        Ok(entry)
    }

    /// Renames a temporary scratch file entry (e.g. to `notes.json` for syntax highlighting).
    pub fn rename_temp_file(&self, file_id: &str, new_name: &str) -> AppResult<LooseFileEntry> {
        let trimmed = new_name.trim();
        if trimmed.is_empty()
            || trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed == "."
            || trimmed == ".."
            || trimmed.chars().any(|c| c.is_control())
        {
            return Err(AppError::invalid_path(
                "文件名无效，不能包含路径分隔符或空名称",
            ));
        }
        let mut guard = self.state.write();
        let Some(entry) = guard.files.iter_mut().find(|f| f.id == file_id) else {
            return Err(AppError::not_found("临时文件不存在"));
        };
        if !entry.temporary {
            return Err(AppError::forbidden("仅支持重命名临时文件"));
        }
        entry.name = trimmed.to_string();
        let cloned = entry.clone();
        drop(guard);
        self.persist()?;
        Ok(cloned)
    }

    /// Promotes a temporary scratch file into a regular disk-backed loose file after Save As.
    pub fn promote_temp_file(
        &self,
        file_id: &str,
        canonical_file: &Path,
    ) -> AppResult<LooseFileEntry> {
        let path_str = canonical_file.to_string_lossy().to_string();
        let name = display_name_of(canonical_file);
        let mut guard = self.state.write();

        // Remove any other existing non-temporary loose file entry pointing to the same path to avoid duplicates
        guard
            .files
            .retain(|f| f.id == file_id || f.temporary || !paths_equal(&f.path, canonical_file));

        let Some(entry) = guard.files.iter_mut().find(|f| f.id == file_id) else {
            return Err(AppError::not_found("临时文件不存在"));
        };
        entry.path = path_str;
        entry.name = name;
        entry.temporary = false;
        entry.missing = false;
        let cloned = entry.clone();
        guard.active = Some(EntryRef::File(cloned.id.clone()));
        drop(guard);
        self.persist()?;
        Ok(cloned)
    }

    pub fn set_active(&self, entry: Option<EntryRef>) -> AppResult<()> {
        {
            let mut guard = self.state.write();
            if let Some(ref e) = entry {
                let exists = match e {
                    EntryRef::Project(id) => guard.projects.iter().any(|p| &p.id == id),
                    EntryRef::File(id) => guard.files.iter().any(|f| &f.id == id),
                };
                if !exists {
                    return Err(AppError::not_found("目标侧栏条目不存在"));
                }
            }
            guard.active = entry;
        }
        self.persist()
    }

    pub fn remove(&self, entry: &EntryRef) -> AppResult<()> {
        {
            let mut guard = self.state.write();
            match entry {
                EntryRef::Project(id) => guard.projects.retain(|p| &p.id != id),
                EntryRef::File(id) => guard.files.retain(|f| &f.id != id),
            }
            if guard.active.as_ref() == Some(entry) {
                guard.active = guard
                    .projects
                    .first()
                    .map(|p| EntryRef::Project(p.id.clone()))
                    .or_else(|| guard.files.first().map(|f| EntryRef::File(f.id.clone())));
            }
        }
        self.persist()
    }

    pub fn reorder(&self, group: &str, ids: &[String]) -> AppResult<()> {
        {
            let mut guard = self.state.write();
            match group {
                "projects" => {
                    let mut next = Vec::with_capacity(guard.projects.len());
                    for id in ids {
                        if let Some(pos) = guard.projects.iter().position(|p| &p.id == id) {
                            next.push(guard.projects.remove(pos));
                        }
                    }
                    next.append(&mut guard.projects);
                    guard.projects = next;
                }
                "files" => {
                    let mut next = Vec::with_capacity(guard.files.len());
                    for id in ids {
                        if let Some(pos) = guard.files.iter().position(|f| &f.id == id) {
                            next.push(guard.files.remove(pos));
                        }
                    }
                    next.append(&mut guard.files);
                    guard.files = next;
                }
                _ => {
                    return Err(AppError::new("INVALID_GROUP", format!("未知分组: {group}")));
                }
            }
        }
        self.persist()
    }

    /// Relocates a missing or moved entry to `new_canonical_path`, keeping its original ID (Spec 6.4).
    pub fn relocate(
        &self,
        entry: &EntryRef,
        new_canonical_path: &Path,
        new_kind: Option<&str>,
    ) -> AppResult<()> {
        let new_path_str = new_canonical_path.to_string_lossy().to_string();
        let new_name = display_name_of(new_canonical_path);
        {
            let mut guard = self.state.write();
            match entry {
                EntryRef::Project(id) => {
                    // Prevent duplicating another existing project path
                    if guard
                        .projects
                        .iter()
                        .any(|p| &p.id != id && paths_equal(&p.path, new_canonical_path))
                    {
                        return Err(AppError::new("ALREADY_EXISTS", "该文件夹已经在项目列表中"));
                    }
                    let Some(proj) = guard.projects.iter_mut().find(|p| &p.id == id) else {
                        return Err(AppError::not_found("项目不存在"));
                    };
                    proj.path = new_path_str;
                    proj.name = new_name;
                    proj.missing = false;
                    if let Some(k) = new_kind {
                        proj.kind = k.to_string();
                    }
                }
                EntryRef::File(id) => {
                    if guard.files.iter().any(|f| {
                        !f.temporary && &f.id != id && paths_equal(&f.path, new_canonical_path)
                    }) {
                        return Err(AppError::new(
                            "ALREADY_EXISTS",
                            "该文件已经在独立文件列表中",
                        ));
                    }
                    let Some(file) = guard.files.iter_mut().find(|f| &f.id == id) else {
                        return Err(AppError::not_found("文件条目不存在"));
                    };
                    file.path = new_path_str;
                    file.name = new_name;
                    file.missing = false;
                    file.temporary = false;
                }
            }
        }
        self.persist()
    }

    /// Replaces a repo-subdirectory project with its repository root (F-PRJ-12).
    /// If the repo root already exists in the list, removes the old subdirectory entry and activates the existing repo root.
    pub fn replace_with_repo_root(
        &self,
        old_project_id: &str,
        repo_root: &Path,
    ) -> AppResult<ProjectEntry> {
        let repo_id = path_id(repo_root);
        let repo_path_str = repo_root.to_string_lossy().to_string();
        let repo_name = display_name_of(repo_root);

        let result_entry = {
            let mut guard = self.state.write();
            if let Some(existing_pos) = guard.projects.iter().position(|p| {
                p.id != old_project_id && (p.id == repo_id || paths_equal(&p.path, repo_root))
            }) {
                let target_id = guard.projects[existing_pos].id.clone();
                guard.projects.retain(|p| p.id != old_project_id);
                guard.active = Some(EntryRef::Project(target_id.clone()));
                guard
                    .projects
                    .iter()
                    .find(|p| p.id == target_id)
                    .cloned()
                    .ok_or_else(|| AppError::not_found("项目不存在"))?
            } else {
                let Some(pos) = guard.projects.iter().position(|p| p.id == old_project_id) else {
                    return Err(AppError::not_found("项目不存在"));
                };
                let entry = ProjectEntry {
                    id: repo_id.clone(),
                    path: repo_path_str,
                    name: repo_name,
                    kind: "git".to_string(),
                    missing: false,
                    loaded: false,
                    cached_branch: guard.projects[pos].cached_branch.clone(),
                    cached_ahead: guard.projects[pos].cached_ahead,
                    cached_behind: guard.projects[pos].cached_behind,
                    cached_changes: guard.projects[pos].cached_changes,
                };
                guard.projects[pos] = entry.clone();
                if guard.active.as_ref() == Some(&EntryRef::Project(old_project_id.to_string())) {
                    guard.active = Some(EntryRef::Project(repo_id));
                }
                entry
            }
        };

        self.persist()?;
        Ok(result_entry)
    }

    pub fn mark_project_missing(&self, project_id: &str, missing: bool) -> bool {
        let mut changed = false;
        {
            let mut guard = self.state.write();
            if let Some(p) = guard.projects.iter_mut().find(|p| p.id == project_id) {
                if p.missing != missing {
                    p.missing = missing;
                    changed = true;
                }
            }
        }
        if changed {
            let _ = self.persist();
        }
        changed
    }

    pub fn mark_file_missing(&self, file_id: &str, missing: bool) -> bool {
        let mut changed = false;
        {
            let mut guard = self.state.write();
            if let Some(f) = guard.files.iter_mut().find(|f| f.id == file_id) {
                if f.missing != missing {
                    f.missing = missing;
                    changed = true;
                }
            }
        }
        if changed {
            let _ = self.persist();
        }
        changed
    }

    pub fn update_project_kind(&self, project_id: &str, kind: &str) -> bool {
        let mut changed = false;
        {
            let mut guard = self.state.write();
            if let Some(p) = guard.projects.iter_mut().find(|p| p.id == project_id) {
                if p.kind != kind {
                    p.kind = kind.to_string();
                    if kind == "folder" {
                        p.cached_branch = None;
                        p.cached_ahead = None;
                        p.cached_behind = None;
                        p.cached_changes = None;
                    }
                    changed = true;
                }
            }
        }
        if changed {
            let _ = self.persist();
        }
        changed
    }

    pub fn update_project_git_cache(
        &self,
        project_id: &str,
        branch: Option<String>,
        ahead: Option<u32>,
        behind: Option<u32>,
        changes: Option<usize>,
    ) -> bool {
        let mut changed = false;
        {
            let mut guard = self.state.write();
            if let Some(p) = guard.projects.iter_mut().find(|p| p.id == project_id) {
                if p.cached_branch != branch
                    || p.cached_ahead != ahead
                    || p.cached_behind != behind
                    || p.cached_changes != changes
                {
                    p.cached_branch = branch;
                    p.cached_ahead = ahead;
                    p.cached_behind = behind;
                    p.cached_changes = changes;
                    changed = true;
                }
            }
        }
        if changed {
            let _ = self.persist();
        }
        changed
    }

    pub fn set_sidebar_ui(
        &self,
        sidebar_width: Option<u32>,
        projects_collapsed: Option<bool>,
        files_collapsed: Option<bool>,
        files_first: Option<bool>,
    ) -> AppResult<()> {
        {
            let mut guard = self.state.write();
            if let Some(w) = sidebar_width {
                guard.sidebar_width = w.clamp(200, 480);
            }
            if let Some(pc) = projects_collapsed {
                guard.projects_collapsed = pc;
            }
            if let Some(fc) = files_collapsed {
                guard.files_collapsed = fc;
            }
            if let Some(ff) = files_first {
                guard.files_first = ff;
            }
        }
        self.persist()
    }

    /// Finds the sidebar project whose `root` contains `canonical_file`.
    /// When multiple projects match (nested folders), picks the one with the longest path (Spec 7.10 #3).
    pub fn find_owning_project(&self, canonical_file: &Path) -> Option<ProjectEntry> {
        let guard = self.state.read();
        let mut best: Option<(usize, ProjectEntry)> = None;
        for proj in &guard.projects {
            if proj.missing {
                continue;
            }
            let proj_path = PathBuf::from(&proj.path);
            let canon_proj = dunce::canonicalize(&proj_path).unwrap_or(proj_path);
            if starts_with_path(canonical_file, &canon_proj) {
                let len = canon_proj.to_string_lossy().len();
                if best.as_ref().map(|(bl, _)| len > *bl).unwrap_or(true) {
                    best = Some((len, proj.clone()));
                }
            }
        }
        best.map(|(_, p)| p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn dedup_reorder_relocate_and_missing_paths() {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        let dir_a = dunce::canonicalize(work.path()).unwrap().join("alpha");
        let dir_b = dunce::canonicalize(work.path()).unwrap().join("beta");
        let dir_c = dunce::canonicalize(work.path()).unwrap().join("gamma");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        std::fs::create_dir_all(&dir_c).unwrap();

        let reg = WorkspaceRegistry::load(data.path().to_path_buf());
        let (pa, added_a) = reg.add_or_find_project(&dir_a, "folder").unwrap();
        assert!(added_a);
        let (pa2, added_a2) = reg.add_or_find_project(&dir_a, "git").unwrap();
        assert!(!added_a2);
        assert_eq!(pa.id, pa2.id);
        assert_eq!(pa2.kind, "git");

        let (pb, _) = reg.add_or_find_project(&dir_b, "folder").unwrap();
        reg.reorder("projects", &[pb.id.clone(), pa.id.clone()])
            .unwrap();
        let snap = reg.snapshot(&HashSet::new());
        assert_eq!(snap.projects[0].id, pb.id);
        assert_eq!(snap.projects[1].id, pa.id);

        // Relocate preserves ID
        let old_id = pb.id.clone();
        reg.relocate(&EntryRef::Project(old_id.clone()), &dir_c, Some("folder"))
            .unwrap();
        let relocated = reg.get_project(&old_id).unwrap();
        assert_eq!(relocated.id, old_id);
        assert_eq!(relocated.name, "gamma");
        assert!(!relocated.missing);

        // Reload detects missing directory
        std::fs::remove_dir_all(&dir_a).unwrap();
        let reloaded = WorkspaceRegistry::load(data.path().to_path_buf());
        assert!(reloaded.get_project(&pa.id).unwrap().missing);
        assert!(!reloaded.get_project(&old_id).unwrap().missing);
    }

    #[test]
    fn temp_file_lifecycle_create_rename_persist_and_promote() {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        let reg = WorkspaceRegistry::load(data.path().to_path_buf());

        let t1 = reg.create_temp_file().unwrap();
        assert!(t1.temporary);
        assert!(!t1.missing);
        assert_eq!(t1.name, "未命名 1");
        assert_eq!(t1.path, "");

        let t2 = reg.create_temp_file().unwrap();
        assert_eq!(t2.name, "未命名 2");

        // Rename t1 -> notes.json, next created temp file should reuse "未命名 1"
        let renamed = reg.rename_temp_file(&t1.id, "notes.json").unwrap();
        assert_eq!(renamed.name, "notes.json");
        let t3 = reg.create_temp_file().unwrap();
        assert_eq!(t3.name, "未命名 1");

        // Reloading from disk keeps temporary entries non-missing
        let reloaded = WorkspaceRegistry::load(data.path().to_path_buf());
        let r1 = reloaded.get_file(&t1.id).unwrap();
        assert!(r1.temporary);
        assert!(!r1.missing);
        assert_eq!(r1.name, "notes.json");

        // Promote t1 to a real disk file
        let saved_path = dunce::canonicalize(work.path()).unwrap().join("saved.json");
        std::fs::write(&saved_path, "{}").unwrap();
        let promoted = reloaded.promote_temp_file(&t1.id, &saved_path).unwrap();
        assert!(!promoted.temporary);
        assert!(!promoted.missing);
        assert_eq!(promoted.name, "saved.json");
        assert_eq!(promoted.path, saved_path.to_string_lossy().to_string());
    }

    #[test]
    fn sidebar_files_first_persists_across_reload() {
        let data = TempDir::new().unwrap();
        let reg = WorkspaceRegistry::load(data.path().to_path_buf());
        assert!(!reg.snapshot(&HashSet::new()).files_first);

        reg.set_sidebar_ui(None, None, None, Some(true)).unwrap();
        assert!(reg.snapshot(&HashSet::new()).files_first);

        let reloaded = WorkspaceRegistry::load(data.path().to_path_buf());
        assert!(reloaded.snapshot(&HashSet::new()).files_first);

        reloaded
            .set_sidebar_ui(Some(320), None, None, Some(false))
            .unwrap();
        let reloaded2 = WorkspaceRegistry::load(data.path().to_path_buf());
        let snap = reloaded2.snapshot(&HashSet::new());
        assert!(!snap.files_first);
        assert_eq!(snap.sidebar_width, 320);
    }
}
