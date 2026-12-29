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
    #[serde(default = "default_ui_font_size")]
    pub ui_font_size: u32,
    pub tab_size: u32,
    pub word_wrap: bool,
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
    #[serde(default)]
    pub highlight_ambiguous_characters: bool,
}

fn default_ui_font_size() -> u32 {
    13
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
            ui_font_size: default_ui_font_size(),
            tab_size: 4,
            word_wrap: false,
            git_path: None,
            update_method: "merge".to_string(),
            show_unformatted_banner: true,
            max_loaded_projects: default_max_loaded_projects(),
            show_git_missing_notice: true,
            show_subdir_repo_banner: true,
            auto_fetch_minutes: 0,
            highlight_ambiguous_characters: false,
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
                settings.ui_font_size = settings.ui_font_size.clamp(11, 18);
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn default_ui_font_size_is_13() {
        let s = AppSettings::default();
        assert_eq!(s.ui_font_size, 13);
        assert_eq!(s.tab_size, 4);
        assert!(!s.highlight_ambiguous_characters);
    }

    #[test]
    fn load_settings_defaults_missing_ui_font_size_and_clamps() {
        let dir = TempDir::new().unwrap();
        let legacy_json = r#"{
            "version": 3,
            "theme": "light",
            "language": "zh-CN",
            "fontFamily": "Consolas, monospace",
            "fontSize": 15,
            "tabSize": 2,
            "wordWrap": false,
            "autoSave": false,
            "gitPath": null,
            "updateMethod": "merge",
            "showUnformattedBanner": true,
            "maxLoadedProjects": 4
        }"#;
        std::fs::write(settings_path(dir.path()), legacy_json).unwrap();
        let loaded = load_settings(dir.path());
        assert_eq!(loaded.ui_font_size, 13);
        assert!(!loaded.highlight_ambiguous_characters);

        let too_large =
            legacy_json.replace(r#""fontSize": 15,"#, r#""fontSize": 15, "uiFontSize": 99,"#);
        std::fs::write(settings_path(dir.path()), too_large).unwrap();
        assert_eq!(load_settings(dir.path()).ui_font_size, 18);

        let too_small =
            legacy_json.replace(r#""fontSize": 15,"#, r#""fontSize": 15, "uiFontSize": 4,"#);
        std::fs::write(settings_path(dir.path()), too_small).unwrap();
        assert_eq!(load_settings(dir.path()).ui_font_size, 11);
    }
}
