use crate::error::{AppError, AppResult};
use std::path::Path;
use tokio::process::Command as AsyncCommand;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Ensures child processes on Windows never flash a console window.
pub fn configure_no_window_async(cmd: &mut AsyncCommand) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// Ensures sync child processes on Windows never flash a console window.
pub fn configure_no_window_sync(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// Checks whether a directory entry should be considered hidden on the current OS.
pub fn is_hidden(path: &Path, name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if let Ok(meta) = std::fs::metadata(path) {
            const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
            return (meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN) != 0;
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
    false
}

/// Opens an external terminal at the given directory.
pub fn open_external_terminal(dir: &Path) -> AppResult<()> {
    let dir_str = dir.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        // Try Windows Terminal first
        if std::process::Command::new("wt.exe")
            .args(["-d", &dir_str])
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        // Fallback to PowerShell
        std::process::Command::new("powershell.exe")
            .args([
                "-NoExit",
                "-Command",
                &format!(
                    "Set-Location -LiteralPath '{}'",
                    dir_str.replace('\'', "''")
                ),
            ])
            .spawn()
            .map_err(|e| AppError::io("无法启动外部终端", e))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-a", "Terminal", &dir_str])
            .spawn()
            .map_err(|e| AppError::io("无法启动外部终端", e))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for (bin, args) in [
            ("x-terminal-emulator", vec!["--working-directory", &dir_str]),
            ("gnome-terminal", vec!["--working-directory", &dir_str]),
            ("konsole", vec!["--workdir", &dir_str]),
        ] {
            if std::process::Command::new(bin).args(&args).spawn().is_ok() {
                return Ok(());
            }
        }
        Err(AppError::new("TERMINAL_NOT_FOUND", "未找到可用的系统终端"))
    }
}

/// Reveals a file or folder in the OS file explorer.
pub fn reveal_in_explorer(path: &Path) -> AppResult<()> {
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("explorer.exe");
        if path.is_file() {
            cmd.arg(format!("/select,{}", path.to_string_lossy()));
        } else {
            cmd.arg(path);
        }
        cmd.spawn()
            .map_err(|e| AppError::io("无法在资源管理器中显示", e))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if path.is_file() {
            cmd.arg("-R");
        }
        cmd.arg(path);
        cmd.spawn()
            .map_err(|e| AppError::io("无法在访达中显示", e))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = if path.is_file() {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| AppError::io("无法在文件管理器中显示", e))?;
        Ok(())
    }
}
