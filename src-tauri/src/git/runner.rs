use crate::error::{AppError, AppResult};
use crate::platform::{configure_no_window_async, ProcessTreeGuard};
use chrono::Utc;
use serde::Serialize;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitConsoleEvent {
    pub project_id: String,
    pub id: String,
    pub timestamp: String,
    pub command: String,
    pub duration_ms: u64,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitProgressEvent {
    pub project_id: String,
    pub task_id: String,
    pub phase: String,
    pub percent: Option<u32>,
    pub line: String,
}

#[derive(Debug, Clone)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: i32,
    pub duration_ms: u64,
}

impl GitOutput {
    pub fn stdout_str(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn stderr_str(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    pub fn combined_output(&self) -> String {
        let out = self.stdout_str();
        let err = self.stderr_str();
        match (out.trim().is_empty(), err.trim().is_empty()) {
            (true, true) => String::new(),
            (false, true) => out,
            (true, false) => err,
            (false, false) => format!("{out}\n{err}"),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct GitRunOptions {
    pub read_only: bool,
    pub force_c_locale: bool,
    pub env: Vec<(String, String)>,
    pub stdin: Option<Vec<u8>>,
    pub timeout_secs: Option<u64>,
    pub emit_console: bool,
}

pub async fn run_git(
    app: Option<&AppHandle>,
    project_id: Option<&str>,
    git_exe: &str,
    cwd: &Path,
    args: &[&str],
    opts: GitRunOptions,
) -> AppResult<GitOutput> {
    if git_exe.trim().is_empty() {
        return Err(AppError::git_unavailable());
    }

    let started = Instant::now();
    let mut cmd = Command::new(git_exe);
    cmd.kill_on_drop(true);
    configure_no_window_async(&mut cmd);

    cmd.current_dir(cwd)
        .args([
            "-c",
            "core.quotepath=false",
            "-c",
            "color.ui=never",
            "--no-pager",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if opts.read_only {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    if opts.force_c_locale {
        cmd.env("LC_ALL", "C");
    }
    for (k, v) in &opts.env {
        cmd.env(k, v);
    }
    if opts.stdin.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    let mut child = cmd.spawn().map_err(|e| {
        AppError::with_detail(
            "GIT_SPAWN_ERROR",
            format!("无法启动 Git 命令（{git_exe}），请确认系统已安装 Git"),
            e.to_string(),
        )
    })?;
    let mut tree_guard = ProcessTreeGuard::attach_child(&child);

    if let Some(input) = opts.stdin {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(&input).await;
            let _ = stdin.shutdown().await;
        }
    }

    let timeout = Duration::from_secs(opts.timeout_secs.unwrap_or(120));
    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(res) => {
            tree_guard.disarm();
            res.map_err(|e| AppError::git("等待 Git 进程失败", e.to_string()))?
        }
        Err(_) => {
            tree_guard.terminate();
            return Err(AppError::new(
                "GIT_TIMEOUT",
                format!("Git 命令执行超时（超过 {} 秒）", timeout.as_secs()),
            ));
        }
    };

    let duration_ms = started.elapsed().as_millis() as u64;
    let exit_code = output.status.code().unwrap_or(-1);
    let result = GitOutput {
        stdout: output.stdout,
        stderr: output.stderr,
        exit_code,
        duration_ms,
    };

    if opts.emit_console {
        emit_console_entry(app, project_id, args, &result);
    }

    Ok(result)
}

pub async fn run_git_checked(
    app: Option<&AppHandle>,
    project_id: Option<&str>,
    git_exe: &str,
    cwd: &Path,
    args: &[&str],
    opts: GitRunOptions,
    err_title: &str,
) -> AppResult<GitOutput> {
    let out = run_git(app, project_id, git_exe, cwd, args, opts).await?;
    if out.exit_code != 0 {
        return Err(AppError::git(err_title, out.combined_output()));
    }
    Ok(out)
}

#[derive(Debug, Clone, Default)]
pub struct GitStreamingOptions {
    pub force_c_locale: bool,
    pub emit_console: bool,
}

pub async fn run_git_streaming(
    app: &AppHandle,
    project_id: &str,
    task_id: &str,
    git_exe: &str,
    cwd: &Path,
    args: &[&str],
    cancel_rx: oneshot::Receiver<()>,
) -> AppResult<GitOutput> {
    run_git_streaming_with_opts(
        app,
        project_id,
        task_id,
        git_exe,
        cwd,
        args,
        GitStreamingOptions {
            force_c_locale: false,
            emit_console: true,
        },
        cancel_rx,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn run_git_streaming_with_opts(
    app: &AppHandle,
    project_id: &str,
    task_id: &str,
    git_exe: &str,
    cwd: &Path,
    args: &[&str],
    opts: GitStreamingOptions,
    mut cancel_rx: oneshot::Receiver<()>,
) -> AppResult<GitOutput> {
    if git_exe.trim().is_empty() {
        return Err(AppError::git_unavailable());
    }

    let started = Instant::now();
    let mut cmd = Command::new(git_exe);
    cmd.kill_on_drop(true);
    configure_no_window_async(&mut cmd);

    cmd.current_dir(cwd)
        .args([
            "-c",
            "core.quotepath=false",
            "-c",
            "color.ui=never",
            "--no-pager",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if opts.force_c_locale {
        cmd.env("LC_ALL", "C");
    }

    let mut child = cmd.spawn().map_err(|e| {
        AppError::with_detail("GIT_SPAWN_ERROR", "无法启动 Git 进程", e.to_string())
    })?;
    let mut tree_guard = ProcessTreeGuard::attach_child(&child);

    let mut stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(ref mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf).await;
        }
        buf
    });

    let app_clone = app.clone();
    let pid_clone = project_id.to_string();
    let tid_clone = task_id.to_string();
    let stderr_task = tokio::spawn(async move {
        let mut full_stderr = Vec::new();
        let mut last_emit: Option<Instant> = None;
        let mut last_phase = String::new();
        if let Some(err_stream) = stderr_pipe {
            let mut reader = BufReader::new(err_stream);
            let mut line_buf = Vec::new();
            loop {
                line_buf.clear();
                match read_until_cr_or_lf(&mut reader, &mut line_buf).await {
                    Ok(0) => break,
                    Ok(_) => {
                        full_stderr.extend_from_slice(&line_buf);
                        let text = String::from_utf8_lossy(&line_buf).trim().to_string();
                        if !text.is_empty() {
                            let (phase, percent) = parse_progress_line(&text);
                            let should_emit = phase != last_phase
                                || percent == Some(100)
                                || last_emit
                                    .map(|t| t.elapsed() >= Duration::from_millis(60))
                                    .unwrap_or(true);
                            if should_emit {
                                last_emit = Some(Instant::now());
                                last_phase = phase.clone();
                                let _ = app_clone.emit_to(
                                    "main",
                                    "git://progress",
                                    GitProgressEvent {
                                        project_id: pid_clone.clone(),
                                        task_id: tid_clone.clone(),
                                        phase,
                                        percent,
                                        line: text,
                                    },
                                );
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        full_stderr
    });

    let exit_status = tokio::select! {
        res = child.wait() => {
            tree_guard.disarm();
            res.map_err(|e| AppError::git("等待 Git 进程失败", e.to_string()))?
        }
        _ = &mut cancel_rx => {
            tree_guard.terminate();
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(AppError::new("GIT_CANCELLED", "操作已取消"));
        }
    };

    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();
    let duration_ms = started.elapsed().as_millis() as u64;
    let exit_code = exit_status.code().unwrap_or(-1);

    let result = GitOutput {
        stdout,
        stderr,
        exit_code,
        duration_ms,
    };

    if opts.emit_console {
        emit_console_entry(Some(app), Some(project_id), args, &result);
    }
    Ok(result)
}

async fn read_until_cr_or_lf<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<usize> {
    let mut total = 0;
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(total);
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n' || b == b'\r') {
            buf.extend_from_slice(&available[..=pos]);
            let consumed = pos + 1;
            reader.consume(consumed);
            total += consumed;
            return Ok(total);
        }
        buf.extend_from_slice(available);
        let len = available.len();
        reader.consume(len);
        total += len;
    }
}

pub fn parse_progress_line(line: &str) -> (String, Option<u32>) {
    let phase = line.split(':').next().unwrap_or(line).trim().to_string();
    let percent = line.split_once('%').and_then(|(prefix, _)| {
        prefix
            .split(|c: char| !c.is_ascii_digit())
            .rfind(|s| !s.is_empty())
            .and_then(|num| num.parse::<u32>().ok())
            .filter(|&n| n <= 100)
    });
    (phase, percent)
}

fn emit_console_entry(
    app: Option<&AppHandle>,
    project_id: Option<&str>,
    args: &[&str],
    out: &GitOutput,
) {
    let (Some(app), Some(pid)) = (app, project_id) else {
        return;
    };
    let display_cmd = format!("git {}", args.join(" "));
    let stdout_preview = truncate_console(&out.stdout_str(), 4000);
    let stderr_preview = truncate_console(&out.stderr_str(), 4000);

    let _ = app.emit_to(
        "main",
        "git://console",
        GitConsoleEvent {
            project_id: pid.to_string(),
            id: uuid::Uuid::new_v4().to_string(),
            timestamp: Utc::now().format("%H:%M:%S").to_string(),
            command: display_cmd,
            duration_ms: out.duration_ms,
            exit_code: out.exit_code,
            stdout: stdout_preview,
            stderr: stderr_preview,
        },
    );
}

fn truncate_console(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push_str("\n…（输出过长已截断）");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::parse_progress_line;

    #[test]
    fn parses_checkout_updating_files_progress() {
        let (phase, pct) = parse_progress_line("Updating files:  42% (20624/49107)");
        assert_eq!(phase, "Updating files");
        assert_eq!(pct, Some(42));

        let (phase2, pct2) = parse_progress_line("Updating files: 100% (49107/49107), done.");
        assert_eq!(phase2, "Updating files");
        assert_eq!(pct2, Some(100));

        let (phase3, pct3) = parse_progress_line("Switched to branch 'release-4.0.0.5'");
        assert_eq!(phase3, "Switched to branch 'release-4.0.0.5'");
        assert_eq!(pct3, None);
    }
}
