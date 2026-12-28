use chrono::{Duration, Local, NaiveDate};
use parking_lot::Mutex;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tracing_subscriber::fmt::MakeWriter;

const LOG_RETENTION_DAYS: i64 = 7;
const MAX_LOG_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10 MB per log file
const MAX_DAILY_LOG_SHARDS: usize = 5;
const MAX_TOTAL_LOG_BYTES: u64 = 50 * 1024 * 1024; // 50 MB total cap across logs/

struct LogInner {
    date: String,
    shard: usize,
    size: u64,
    file: Option<File>,
}

#[derive(Clone)]
pub struct DailyRollingLogWriter {
    logs_dir: PathBuf,
    inner: Arc<Mutex<LogInner>>,
}

fn shard_file_name(date: &str, shard: usize) -> String {
    if shard == 0 {
        format!("hammer-{date}.log")
    } else {
        format!("hammer-{date}.{shard}.log")
    }
}

impl DailyRollingLogWriter {
    pub fn new(data_dir: &Path) -> Self {
        let logs_dir = data_dir.join("logs");
        let _ = fs::create_dir_all(&logs_dir);
        prune_old_logs(&logs_dir, LOG_RETENTION_DAYS);
        Self {
            logs_dir,
            inner: Arc::new(Mutex::new(LogInner {
                date: String::new(),
                shard: 0,
                size: 0,
                file: None,
            })),
        }
    }

    fn open_shard(&self, date: &str, shard: usize) -> (Option<File>, u64) {
        let _ = fs::create_dir_all(&self.logs_dir);
        let file_path = self.logs_dir.join(shard_file_name(date, shard));
        let size = fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(file_path)
            .ok();
        (file, size)
    }

    fn write_bytes(&self, buf: &[u8]) -> io::Result<usize> {
        let today = Local::now().format("%Y-%m-%d").to_string();
        let mut guard = self.inner.lock();

        if guard.date != today || guard.file.is_none() {
            let date_changed = guard.date != today;
            if date_changed {
                // Prune expired logs & enforce total size cap on midnight rollover as well
                prune_old_logs(&self.logs_dir, LOG_RETENTION_DAYS);
            }
            let mut chosen_shard = 0;
            for s in 0..MAX_DAILY_LOG_SHARDS {
                let p = self.logs_dir.join(shard_file_name(&today, s));
                let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                chosen_shard = s;
                if sz < MAX_LOG_FILE_BYTES {
                    break;
                }
            }
            let (file, size) = self.open_shard(&today, chosen_shard);
            guard.date = today.clone();
            guard.shard = chosen_shard;
            guard.size = size;
            guard.file = file;
        }

        if guard.size.saturating_add(buf.len() as u64) > MAX_LOG_FILE_BYTES {
            let next_shard = guard.shard + 1;
            if next_shard >= MAX_DAILY_LOG_SHARDS {
                // Daily shard cap reached: drop further writes until next day so disk cannot fill up
                return Ok(buf.len());
            }
            drop(guard.file.take());
            let (file, size) = self.open_shard(&today, next_shard);
            guard.shard = next_shard;
            guard.size = size;
            guard.file = file;
            prune_total_size(&self.logs_dir, MAX_TOTAL_LOG_BYTES);
        }

        if let Some(ref mut f) = guard.file {
            if f.write_all(buf).is_ok() {
                guard.size = guard.size.saturating_add(buf.len() as u64);
            }
        }
        Ok(buf.len())
    }
}

pub struct LogLineWriter(DailyRollingLogWriter);

impl Write for LogLineWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let _ = self.0.write_bytes(buf);
        let _ = io::stderr().write_all(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        let _ = io::stderr().flush();
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for DailyRollingLogWriter {
    type Writer = LogLineWriter;

    fn make_writer(&'a self) -> Self::Writer {
        LogLineWriter(self.clone())
    }
}

fn parse_log_date_and_shard(name: &str) -> Option<(NaiveDate, usize)> {
    let rest = name
        .strip_prefix("hammer-")
        .and_then(|s| s.strip_suffix(".log"))?;
    if let Some((date_part, shard_part)) = rest.split_once('.') {
        let date = NaiveDate::parse_from_str(date_part, "%Y-%m-%d").ok()?;
        let shard = shard_part.parse::<usize>().ok()?;
        Some((date, shard))
    } else {
        let date = NaiveDate::parse_from_str(rest, "%Y-%m-%d").ok()?;
        Some((date, 0))
    }
}

/// Removes `hammer-YYYY-MM-DD[.N].log` files older than `keep_days` and enforces `MAX_TOTAL_LOG_BYTES`.
pub fn prune_old_logs(logs_dir: &Path, keep_days: i64) {
    let cutoff = Local::now().date_naive() - Duration::days(keep_days);
    let Ok(entries) = fs::read_dir(logs_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some((file_date, _)) = parse_log_date_and_shard(name) {
            if file_date < cutoff {
                let _ = fs::remove_file(&path);
            }
        }
    }
    prune_total_size(logs_dir, MAX_TOTAL_LOG_BYTES);
}

fn prune_total_size(logs_dir: &Path, max_bytes: u64) {
    let Ok(entries) = fs::read_dir(logs_dir) else {
        return;
    };
    let mut files: Vec<(NaiveDate, usize, u64, PathBuf)> = Vec::new();
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some((date, shard)) = parse_log_date_and_shard(name) {
            let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
            total = total.saturating_add(sz);
            files.push((date, shard, sz, path));
        }
    }
    if total <= max_bytes {
        return;
    }
    // Delete oldest date & lowest shard first
    files.sort_by_key(|(date, shard, _, _)| (*date, *shard));
    for (_, _, sz, path) in files {
        if total <= max_bytes {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(sz);
        }
    }
}

pub fn init_logging(data_dir: &Path) {
    let writer = DailyRollingLogWriter::new(data_dir);
    let panic_writer = writer.clone();
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("hammer_lib=info")),
        )
        .with_ansi(false)
        .with_writer(writer)
        .try_init();

    // Persist panic diagnostics to daily log file so crashes are never silent
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let thread_name = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string();
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        let bt = std::backtrace::Backtrace::force_capture();
        let msg = format!(
            "[{ts}] [PANIC] thread={thread_name} location={location} message={payload}\n{bt}\n"
        );
        let _ = panic_writer.write_bytes(msg.as_bytes());
        default_hook(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn daily_log_creates_today_file_and_prunes_old_logs() {
        let dir = TempDir::new().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir_all(&logs).unwrap();

        let old_file = logs.join("hammer-2020-01-01.log");
        fs::write(&old_file, "old log\n").unwrap();

        let writer = DailyRollingLogWriter::new(dir.path());
        assert!(!old_file.exists());

        writer.write_bytes(b"hello hammer log\n").unwrap();
        let today = Local::now().format("%Y-%m-%d").to_string();
        let today_file = logs.join(format!("hammer-{today}.log"));
        assert!(today_file.is_file());
        assert!(fs::read_to_string(today_file)
            .unwrap()
            .contains("hello hammer log"));
    }
}
