use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub version: u32,
    pub theme: String,
    pub language: String,
    pub font_family: String,
    pub font_size: u32,
    pub tab_size: u32,
    pub word_wrap: bool,
    pub auto_save: bool,
    pub git_path: Option<String>,
    pub update_method: String,
    pub show_unformatted_banner: bool,
    #[serde(default = "default_max_loaded_projects")]
    pub max_loaded_projects: usize,
    #[serde(default = "default_true")]
    pub show_git_missing_notice: bool,
    #[serde(default = "default_true")]
    pub show_subdir_repo_banner: bool,
    #[serde(default)]
    pub auto_fetch_minutes: u32,
}

fn default_max_loaded_projects() -> usize {
    4
}

fn default_true() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            version: 3,
            theme: "light".to_string(),
            language: "zh-CN".to_string(),
            font_family: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace"
                .to_string(),
            font_size: 15,
            tab_size: 2,
            word_wrap: false,
            auto_save: false,
            git_path: None,
            update_method: "merge".to_string(),
            show_unformatted_banner: true,
            max_loaded_projects: default_max_loaded_projects(),
            show_git_missing_notice: true,
            show_subdir_repo_banner: true,
            auto_fetch_minutes: 0,
        }
    }
}

pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("settings.json")
}

pub fn commit_messages_path(data_dir: &Path) -> PathBuf {
    data_dir.join("commit-messages.json")
}

pub fn load_settings(data_dir: &Path) -> AppSettings {
    let p = settings_path(data_dir);
    if let Ok(content) = std::fs::read_to_string(&p) {
        if let Ok(mut settings) = serde_json::from_str::<AppSettings>(&content) {
            if settings.version == 3 {
                settings.max_loaded_projects = settings.max_loaded_projects.clamp(1, 20);
                return settings;
            }
        }
    }
    let defaults = AppSettings::default();
    let _ = save_settings(data_dir, &defaults);
    defaults
}

pub fn save_settings(data_dir: &Path, settings: &AppSettings) -> AppResult<()> {
    std::fs::create_dir_all(data_dir)?;
    let p = settings_path(data_dir);
    let json = serde_json::to_string_pretty(settings)?;
    std::fs::write(p, json)?;
    Ok(())
}

pub fn load_commit_messages(data_dir: &Path) -> Vec<String> {
    let p = commit_messages_path(data_dir);
    if let Ok(content) = std::fs::read_to_string(&p) {
        if let Ok(list) = serde_json::from_str::<Vec<String>>(&content) {
            return list;
        }
    }
    Vec::new()
}

pub fn push_commit_message(data_dir: &Path, message: &str) -> AppResult<Vec<String>> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Ok(load_commit_messages(data_dir));
    }
    let mut list = load_commit_messages(data_dir);
    list.retain(|item| item != trimmed);
    list.insert(0, trimmed.to_string());
    list.truncate(50);
    std::fs::create_dir_all(data_dir)?;
    std::fs::write(
        commit_messages_path(data_dir),
        serde_json::to_string_pretty(&list)?,
    )?;
    Ok(list)
}
