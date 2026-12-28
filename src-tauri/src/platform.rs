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

/// Guards a spawned child process tree so timeouts, cancellations, or abrupt drops
/// terminate both the direct child (e.g. Git for Windows `cmd\git.exe` wrapper)
/// and any descendant processes (e.g. `mingw64\bin\git.exe`, `git-lfs.exe`).
pub struct ProcessTreeGuard {
    #[cfg(windows)]
    job_handle: usize,
    #[cfg(windows)]
    disarmed: bool,
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;

    pub type Handle = *mut c_void;
    pub const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    pub const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[repr(C)]
    #[derive(Default)]
    pub struct IoCounters {
        pub read_operation_count: u64,
        pub write_operation_count: u64,
        pub other_operation_count: u64,
        pub read_transfer_count: u64,
        pub write_transfer_count: u64,
        pub other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct JobObjectBasicLimitInformation {
        pub per_process_user_time_limit: i64,
        pub per_job_user_time_limit: i64,
        pub limit_flags: u32,
        pub minimum_working_set_size: usize,
        pub maximum_working_set_size: usize,
        pub active_process_limit: u32,
        pub affinity: usize,
        pub priority_class: u32,
        pub scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct JobObjectExtendedLimitInformation {
        pub basic_limit_information: JobObjectBasicLimitInformation,
        pub io_info: IoCounters,
        pub process_memory_limit: usize,
        pub job_memory_limit: usize,
        pub peak_process_memory_used: usize,
        pub peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> Handle;
        pub fn SetInformationJobObject(
            h_job: Handle,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        pub fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> i32;
        pub fn TerminateJobObject(h_job: Handle, u_exit_code: u32) -> i32;
        pub fn CloseHandle(h_object: Handle) -> i32;
    }

    pub fn set_kill_on_close(job: Handle, enabled: bool) -> bool {
        let mut info = JobObjectExtendedLimitInformation::default();
        if enabled {
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        }
        unsafe {
            SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                (&info as *const JobObjectExtendedLimitInformation).cast::<c_void>(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            ) != 0
        }
    }
}

impl ProcessTreeGuard {
    /// Attaches a spawned `tokio::process::Child` to a Windows Job Object.
    /// On non-Windows platforms or if Job assignment fails, returns an inert guard.
    pub fn attach_child(child: &tokio::process::Child) -> Self {
        #[cfg(windows)]
        {
            let Some(proc_handle) = child.raw_handle() else {
                return Self {
                    job_handle: 0,
                    disarmed: true,
                };
            };
            unsafe {
                let job = win_job::CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if job.is_null() {
                    return Self {
                        job_handle: 0,
                        disarmed: true,
                    };
                }
                if !win_job::set_kill_on_close(job, true) {
                    win_job::CloseHandle(job);
                    return Self {
                        job_handle: 0,
                        disarmed: true,
                    };
                }
                if win_job::AssignProcessToJobObject(job, proc_handle) == 0 {
                    win_job::CloseHandle(job);
                    return Self {
                        job_handle: 0,
                        disarmed: true,
                    };
                }
                Self {
                    job_handle: job as usize,
                    disarmed: false,
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = child;
            Self {}
        }
    }

    /// Marks the child as cleanly completed so dropping the guard closes the job
    /// without terminating legitimately detached helper daemons.
    pub fn disarm(&mut self) {
        #[cfg(windows)]
        {
            if self.job_handle != 0 && !self.disarmed {
                self.disarmed = true;
                let _ = win_job::set_kill_on_close(self.job_handle as win_job::Handle, false);
            }
        }
    }

    /// Immediately terminates the entire process tree associated with this guard.
    pub fn terminate(&mut self) {
        #[cfg(windows)]
        {
            if self.job_handle != 0 {
                self.disarmed = true;
                unsafe {
                    win_job::TerminateJobObject(self.job_handle as win_job::Handle, 1);
                }
            }
        }
    }
}

impl Drop for ProcessTreeGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            if self.job_handle != 0 {
                let handle = self.job_handle as win_job::Handle;
                if !self.disarmed {
                    unsafe {
                        win_job::TerminateJobObject(handle, 1);
                    }
                }
                unsafe {
                    win_job::CloseHandle(handle);
                }
                self.job_handle = 0;
            }
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(all(windows, target_pointer_width = "64"))]
    #[test]
    fn win_job_extended_limit_struct_size_matches_winnt_abi() {
        assert_eq!(
            std::mem::size_of::<win_job::JobObjectBasicLimitInformation>(),
            64
        );
        assert_eq!(
            std::mem::size_of::<win_job::JobObjectExtendedLimitInformation>(),
            144
        );
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn process_tree_guard_attaches_and_terminates_child() {
        let mut cmd = AsyncCommand::new("cmd.exe");
        configure_no_window_async(&mut cmd);
        cmd.args(["/C", "ping -n 10 127.0.0.1 >nul"]);
        let mut child = cmd.spawn().expect("spawn cmd.exe");
        let mut guard = ProcessTreeGuard::attach_child(&child);
        assert_ne!(guard.job_handle, 0);
        guard.terminate();
        let status = tokio::time::timeout(std::time::Duration::from_secs(3), child.wait())
            .await
            .expect("child should exit promptly after job termination")
            .expect("wait child");
        assert!(!status.success());
    }
}
