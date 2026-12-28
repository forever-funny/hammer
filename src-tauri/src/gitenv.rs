use crate::platform::configure_no_window_async;
#[cfg(windows)]
use crate::platform::configure_no_window_sync;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitEnv {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub too_old: bool,
    pub checked: bool,
}

impl GitEnv {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            path: None,
            version: None,
            too_old: false,
            checked: true,
        }
    }
}

/// Parses `git version X.Y.Z...` into `(major, minor, patch, "X.Y.Z")`.
pub fn parse_git_version(stdout: &str) -> Option<(u32, u32, u32, String)> {
    let trimmed = stdout.trim();
    // Look for first token starting with a digit containing at least one dot (e.g. `2.55.0.windows.1`)
    for token in trimmed.split_whitespace() {
        let mut nums = token.split('.').take(3);
        let major = nums.next().and_then(|s| s.parse::<u32>().ok());
        let minor = nums.next().and_then(|s| s.parse::<u32>().ok());
        if let (Some(maj), Some(min)) = (major, minor) {
            let patch = nums
                .next()
                .and_then(|s| {
                    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
                    digits.parse::<u32>().ok()
                })
                .unwrap_or(0);
            return Some((maj, min, patch, format!("{maj}.{min}.{patch}")));
        }
    }
    None
}

/// Minimum supported Git version is 2.26 (uses `--pathspec-from-file`, `switch`, `restore`).
pub fn is_version_too_old(major: u32, minor: u32) -> bool {
    (major, minor) < (2, 26)
}

/// Checks whether a parsed Git version supports `git init -b <branch>` (>= 2.28).
pub fn supports_init_dash_b(version: Option<&str>) -> bool {
    let Some(v) = version else {
        return false;
    };
    let mut parts = v.split('.');
    let maj = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let min = parts
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    (maj, min) >= (2, 28)
}

fn find_git_in_path_str(path_str: &std::ffi::OsStr) -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    let names = ["git.exe", "git.cmd"];
    #[cfg(not(windows))]
    let names = ["git"];

    for dir in std::env::split_paths(path_str) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for name in &names {
            let cand = dir.join(name);
            if cand.is_file() {
                out.push(cand);
            }
        }
    }
    out
}

#[cfg(windows)]
fn expand_win_env_vars(raw: &str) -> String {
    let mut result = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end_rel) = chars[i + 1..].iter().position(|&c| c == '%') {
                let var_name: String = chars[i + 1..i + 1 + end_rel].iter().collect();
                if !var_name.is_empty() {
                    if let Ok(val) = std::env::var(&var_name) {
                        result.push_str(&val);
                        i = i + 2 + end_rel;
                        continue;
                    }
                }
            }
        }
        result.push(chars[i]);
        i += 1;
    }
    result
}

#[cfg(windows)]
fn parse_reg_query_value(stdout: &str, value_name: &str) -> Option<String> {
    let target_lower = value_name.to_ascii_lowercase();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Format: `<ValueName>    REG_SZ|REG_EXPAND_SZ    <Data>`
        for reg_type in ["REG_EXPAND_SZ", "REG_SZ"] {
            if let Some(pos) = trimmed.find(reg_type) {
                let name_part = trimmed[..pos].trim();
                if name_part.to_ascii_lowercase() == target_lower {
                    let data = trimmed[pos + reg_type.len()..].trim();
                    if !data.is_empty() {
                        return Some(data.to_string());
                    }
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn query_windows_registry_string(key: &str, value_name: &str) -> Option<String> {
    let mut cmd = std::process::Command::new("reg.exe");
    configure_no_window_sync(&mut cmd);
    cmd.args(["query", key, "/v", value_name])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_reg_query_value(&stdout, value_name)
}

#[cfg(windows)]
fn read_refreshed_registry_path() -> Option<std::ffi::OsString> {
    let mut combined = Vec::new();
    if let Some(val) = query_windows_registry_string(
        r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        "Path",
    ) {
        let expanded = expand_win_env_vars(&val);
        if !expanded.is_empty() {
            combined.push(expanded);
        }
    }
    if let Some(val) = query_windows_registry_string(r"HKCU\Environment", "Path") {
        let expanded = expand_win_env_vars(&val);
        if !expanded.is_empty() {
            combined.push(expanded);
        }
    }
    if combined.is_empty() {
        None
    } else {
        Some(std::ffi::OsString::from(combined.join(";")))
    }
}

#[cfg(windows)]
fn read_git_for_windows_registry_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let keys = [
        r"HKLM\SOFTWARE\GitForWindows",
        r"HKCU\SOFTWARE\GitForWindows",
        r"HKLM\SOFTWARE\WOW6432Node\GitForWindows",
    ];
    for subkey in keys {
        if let Some(install_path) = query_windows_registry_string(subkey, "InstallPath") {
            let base = PathBuf::from(install_path.trim());
            for rel in [r"cmd\git.exe", r"bin\git.exe"] {
                let cand = base.join(rel);
                if cand.is_file() {
                    out.push(cand);
                }
            }
        }
    }
    out
}

fn common_git_locations() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        if let Ok(pf) = std::env::var("ProgramFiles") {
            out.push(PathBuf::from(pf).join(r"Git\cmd\git.exe"));
        }
        if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
            out.push(PathBuf::from(pf86).join(r"Git\cmd\git.exe"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            out.push(PathBuf::from(local).join(r"Programs\Git\cmd\git.exe"));
        }
    }
    #[cfg(not(windows))]
    {
        out.push(PathBuf::from("/usr/bin/git"));
        out.push(PathBuf::from("/usr/local/bin/git"));
        out.push(PathBuf::from("/opt/homebrew/bin/git"));
    }
    out.into_iter().filter(|p| p.is_file()).collect()
}

fn collect_candidates(configured_path: Option<&str>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();

    let mut push_unique = |p: PathBuf| {
        let key = p.to_string_lossy().to_ascii_lowercase();
        if seen.insert(key) {
            candidates.push(p);
        }
    };

    // 1. Explicit user-configured gitPath
    if let Some(cfg) = configured_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(cfg);
        if p.is_file() {
            push_unique(p);
        } else if cfg.eq_ignore_ascii_case("git") || cfg.eq_ignore_ascii_case("git.exe") {
            // Fall through to PATH search below
        } else {
            // Still try spawning the user's explicit path directly
            push_unique(p);
        }
    }

    // 2. Process PATH
    if let Some(path_os) = std::env::var_os("PATH") {
        for p in find_git_in_path_str(&path_os) {
            push_unique(p);
        }
    }

    // 3. Refreshed registry PATH (Windows: catches Git installed while Hammer is running)
    #[cfg(windows)]
    {
        if let Some(reg_path) = read_refreshed_registry_path() {
            for p in find_git_in_path_str(&reg_path) {
                push_unique(p);
            }
        }
        // 4. GitForWindows registry InstallPath
        for p in read_git_for_windows_registry_paths() {
            push_unique(p);
        }
    }

    // 5. Common installation locations
    for p in common_git_locations() {
        push_unique(p);
    }

    candidates
}

async fn probe_git_binary(candidate: &Path) -> Option<GitEnv> {
    let mut cmd = Command::new(candidate);
    cmd.kill_on_drop(true);
    configure_no_window_async(&mut cmd);
    cmd.arg("--version")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let child = cmd.spawn().ok()?;
    let output = tokio::time::timeout(Duration::from_secs(2), child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let (maj, min, _patch, version) = parse_git_version(&stdout)?;
    let canon = dunce::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    Some(GitEnv {
        available: true,
        path: Some(canon.to_string_lossy().to_string()),
        version: Some(version),
        too_old: is_version_too_old(maj, min),
        checked: true,
    })
}

/// Detects Git availability, executable path, and version according to Spec 7.8.
pub async fn detect_git_env(configured_path: Option<&str>) -> GitEnv {
    let candidates = collect_candidates(configured_path);
    for cand in candidates {
        if let Some(env) = probe_git_binary(&cand).await {
            return env;
        }
    }
    GitEnv::unavailable()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_and_unix_git_versions() {
        let (maj, min, patch, s) = parse_git_version("git version 2.55.0.windows.1\n").unwrap();
        assert_eq!((maj, min, patch, s), (2, 55, 0, "2.55.0".to_string()));
        assert!(!is_version_too_old(maj, min));

        let (maj2, min2, patch2, s2) =
            parse_git_version("git version 2.25.4 (Apple Git-128)").unwrap();
        assert_eq!((maj2, min2, patch2, s2), (2, 25, 4, "2.25.4".to_string()));
        assert!(is_version_too_old(maj2, min2));

        let (maj3, min3, _, _) = parse_git_version("git version 2.26.0").unwrap();
        assert!(!is_version_too_old(maj3, min3));

        assert!(parse_git_version("not a git binary").is_none());
    }

    #[test]
    fn checks_init_dash_b_support() {
        assert!(!supports_init_dash_b(Some("2.26.0")));
        assert!(!supports_init_dash_b(Some("2.27.1")));
        assert!(supports_init_dash_b(Some("2.28.0")));
        assert!(supports_init_dash_b(Some("2.55.0")));
        assert!(!supports_init_dash_b(None));
    }

    #[tokio::test]
    async fn detects_local_git_binary() {
        let env = detect_git_env(None).await;
        assert!(env.checked);
        // Dev machine has git installed
        assert!(env.available);
        assert!(env.path.is_some());
        assert!(env.version.is_some());
    }
}
