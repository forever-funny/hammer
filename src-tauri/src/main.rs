#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = hammer_lib::maybe_run_git_editor_mode() {
        std::process::exit(code);
    }
    hammer_lib::run();
}
