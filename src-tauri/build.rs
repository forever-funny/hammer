fn main() {
    println!("cargo:rerun-if-changed=icons");
    if let Ok(entries) = std::fs::read_dir("icons") {
        let mut paths: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
        paths.sort();
        for path in paths {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
    tauri_build::build()
}
