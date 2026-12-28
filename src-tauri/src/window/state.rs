use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

const SAVE_DEBOUNCE_MS: u64 = 400;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// Debounces window move/resize persistence so dragging never hammers the disk on every pixel.
pub struct WindowStateManager {
    data_dir: PathBuf,
    pending: Arc<Mutex<Option<SavedWindowState>>>,
    generation: Arc<AtomicU64>,
    flush_scheduled: Arc<AtomicBool>,
}

impl WindowStateManager {
    pub fn new(data_dir: PathBuf) -> Self {
        let initial = load_window_state(&data_dir);
        Self {
            data_dir,
            pending: Arc::new(Mutex::new(initial)),
            generation: Arc::new(AtomicU64::new(0)),
            flush_scheduled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn capture_debounced(&self, window: &WebviewWindow) {
        if window.is_minimized().unwrap_or(false) {
            return;
        }
        let maximized = window.is_maximized().unwrap_or(false);
        let next_state = if maximized {
            let mut guard = self.pending.lock();
            if let Some(ref mut prev) = *guard {
                prev.maximized = true;
                Some(prev.clone())
            } else {
                None
            }
        } else {
            let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
                return;
            };
            let st = SavedWindowState {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: false,
            };
            if !is_valid_geometry(&st) {
                return;
            }
            *self.pending.lock() = Some(st.clone());
            Some(st)
        };

        if next_state.is_none() {
            return;
        }

        let target_gen = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        if self
            .flush_scheduled
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
        {
            let data_dir = self.data_dir.clone();
            let pending = Arc::clone(&self.pending);
            let generation = Arc::clone(&self.generation);
            let flush_scheduled = Arc::clone(&self.flush_scheduled);
            std::thread::spawn(move || {
                loop {
                    let seen = generation.load(Ordering::Relaxed);
                    std::thread::sleep(Duration::from_millis(SAVE_DEBOUNCE_MS));
                    if generation.load(Ordering::Relaxed) == seen {
                        let snapshot = pending.lock().clone();
                        flush_scheduled.store(false, Ordering::Release);
                        // Re-check in case another event arrived right before clearing the flag
                        if generation.load(Ordering::Relaxed) == seen {
                            if let Some(st) = snapshot {
                                save_window_state(&data_dir, &st);
                            }
                            break;
                        }
                        if flush_scheduled
                            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
                            .is_err()
                        {
                            break;
                        }
                    }
                    let _ = target_gen;
                }
            });
        }
    }

    pub fn flush(&self) {
        self.generation.fetch_add(1, Ordering::Relaxed);
        if let Some(st) = self.pending.lock().clone() {
            save_window_state(&self.data_dir, &st);
        }
    }
}

fn is_valid_geometry(st: &SavedWindowState) -> bool {
    st.width >= 900 && st.height >= 600 && st.x >= -16000 && st.y >= -16000
}

fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("window-state.json")
}

pub fn load_window_state(data_dir: &Path) -> Option<SavedWindowState> {
    let text = std::fs::read_to_string(state_path(data_dir)).ok()?;
    let st = serde_json::from_str::<SavedWindowState>(&text).ok()?;
    if !is_valid_geometry(&st) {
        return None;
    }
    Some(st)
}

pub fn save_window_state(data_dir: &Path, state: &SavedWindowState) {
    if !is_valid_geometry(state) {
        return;
    }
    let _ = std::fs::create_dir_all(data_dir);
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(state_path(data_dir), json);
    }
}

pub fn restore_main_window_geometry(window: &WebviewWindow, data_dir: &Path) {
    let Some(st) = load_window_state(data_dir) else {
        return;
    };
    let _ = window.set_size(PhysicalSize::new(st.width, st.height));
    let _ = window.set_position(PhysicalPosition::new(st.x, st.y));
    if st.maximized {
        let _ = window.maximize();
    }
}

pub fn capture_and_save_window_geometry(window: &WebviewWindow, data_dir: &Path) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        if let Some(mut prev) = load_window_state(data_dir) {
            prev.maximized = true;
            save_window_state(data_dir, &prev);
            return;
        }
    }
    let Ok(pos) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.inner_size() else {
        return;
    };
    save_window_state(
        data_dir,
        &SavedWindowState {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn persists_and_validates_window_geometry() {
        let dir = TempDir::new().unwrap();
        let st = SavedWindowState {
            x: 120,
            y: 80,
            width: 1440,
            height: 900,
            maximized: false,
        };
        save_window_state(dir.path(), &st);
        assert_eq!(load_window_state(dir.path()), Some(st));

        // Reject minimized Windows sentinel coords (-32000)
        save_window_state(
            dir.path(),
            &SavedWindowState {
                x: -32000,
                y: -32000,
                width: 160,
                height: 28,
                maximized: false,
            },
        );
        // Previous valid state must remain intact
        assert_eq!(load_window_state(dir.path()).unwrap().width, 1440);
    }
}
