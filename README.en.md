<div align="center">

# Hammer

**A lightweight, cross-project visual Git manager & simple file preview/viewer for the AI era**

Built with **Tauri 2 + Rust + React + TypeScript + Monaco Editor**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-orange?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6?logo=windows&logoColor=white)](#installation)
[![CI](https://github.com/forever-funny/hammer/actions/workflows/ci.yml/badge.svg)](https://github.com/forever-funny/hammer/actions/workflows/ci.yml)

[简体中文](README.md) | **English**

</div>

---

## Why Hammer?

In the AI coding era, developers frequently switch across multiple repositories, subdirectories, config files, and docs — reviewing changes produced by AI tools (Cursor, Claude Code, Antigravity, etc.), deciding what to commit, checking branch history, or quickly inspecting a JSON, YAML, Markdown, or log file.

Launching a heavy full IDE for every project just to review diffs, commit changes, or view a file is slow, noisy, and memory-hungry.

**Hammer** brings **cross-project management, visual Git workflows, and simple file preview/viewing** together in one lightweight single-window app:

- **Cross-Project Unified Workspace**: Manage Git repositories, plain folders, standalone loose files, and temporary scratch files in one place with effortless switching.
- **Fast & Lightweight**: Native Rust backend via Tauri 2 — cold starts quickly, embeds frontend assets into a single executable, and never writes config files into your project directories.
- **Visual Git Management**: Skip repetitive CLI boilerplate with checkbox commits (file/hunk/line level), side-by-side curved diffs, branch lane graphs, and a three-way merge tool.
- **Simple Preview & Viewing**: Built-in Markdown preview (with Mermaid), image viewer, read-only hex viewer, chunked viewer for >20 MB files, encoding auto-detection, and one-click formatting.
- **No Forced Git Dependency & 100% Local**: Plain folders and loose files work even without Git installed. Zero telemetry, no accounts, no cloud sync, and no password storage.

---

## Highlights

- **Cross-Project Single Window + Accordion Sidebar** — Manage Git repositories, plain folders, standalone loose files, and temporary scratch files from one unified window. Only the active project expands its file tree; inactive clean projects are automatically evicted via LRU (default cap: 4 loaded projects).
- **Safe Non-Staging Commits for AI Workflows** — Commit exactly the files, hunks, or individual lines you check using an isolated temporary `GIT_INDEX_FILE`. Files already `git add`ed by an external terminal or AI agent are never committed by accident.
- **Visual Side-by-Side Diff Viewer with Live Editing** — Dual Monaco editors connected by smooth SVG curved ribbons, word-level highlights, `>>` per-hunk rollback arrows, editable right pane, unified view with unchanged-line collapsing, standalone diff windows, and image/clipboard comparison.
- **Simple Multi-View Preview & Smart Formatting** — Built-in Markdown preview (GFM, Mermaid diagrams, YAML frontmatter, local relative images), image viewer, read-only hex viewer for binaries, chunked viewer for >20 MB files, CJK/GBK/UTF-16 encoding detection, and one-click formatting with `.editorconfig` support.
- **Zero Pollution & Portable Ready** — Never writes config files into your repositories. Supports OS config directory storage, portable mode (`<exe>/data/`), or custom `HAMMER_DATA_DIR`.

---

## Feature Overview

### 1. Cross-Project Workspace & Standalone Files
- **Accordion Sidebar**: Two collapsible groups — **Projects** and **Files** — with drag-and-drop reordering, missing-path detection/relocation, and `Ctrl+Alt+]` / `Ctrl+Alt+[` quick cycling.
- **Smart Folder Detection**:
  - **Plain folders** automatically hide all Git UI and expose only *Initialize Git Repository…* (supporting Git 2.26+ including fallback for `< 2.28` without `init -b`).
  - **Git repository subdirectories** operate cleanly on repository coordinates, show a banner to switch to the repo root, and auto-uncheck changes outside the opened subdirectory to prevent accidental commits.
- **Standalone & Temporary Scratch Files**: Open arbitrary text, config, Markdown, or image files (`Ctrl+O`, drag-and-drop, or CLI `hammer <path>`) or create unsaved scratch tabs. Office documents, PDFs, archives, and media files are safely delegated to your system default application (executables are never auto-launched).
- **Single Instance & Explorer Integration**: Re-running `hammer.exe <path>` routes paths into the existing window and focuses it. NSIS installer registers the *"Open with Hammer"* Explorer context menu and removes it cleanly on uninstall.
- **Optional Git Detection**: Checks user-configured path, process `PATH`, refreshed Windows registry `PATH`, `GitForWindows` registry keys, and standard install paths. Gracefully degrades to plain folder mode when missing and auto-redetects on window focus.

### 2. File Explorer, Preview, Editor & Search
- **Full Project File Tree**: Displays all files including hidden and `.gitignore`d entries (hiding only `.git`), lazy-loaded with virtual scrolling, Git status coloring, and CRUD operations (delete moves to OS Recycle Bin).
- **Single-Instance Monaco Editor**: Reuses one Monaco editor instance with isolated `hammer://project/...` and `hammer://loose/...` URIs, per-project isolated tabs, automatic encoding detection (`BOM` → `UTF-8` → `chardetng` with GBK/UTF-16 support), CRLF/LF switching, external change reload/conflict handling, inline Git gutter change markers, Blame annotation, and recent files (`Ctrl+E`).
- **Context-Aware Saving & Drafts**:
  - **Git repositories** auto-save edits after a short debounce (450 ms) so Git status and diffs update immediately.
  - **Plain folders & loose files** preserve local drafts in Hammer's data directory without silently overwriting disk files until you save (`Ctrl+S`).
- **Rich Viewers**:
  - **Markdown**: Source / Split / Preview modes (defaults to Preview), GFM tables, task lists, `highlight.js` code highlighting, themed Mermaid diagrams, collapsible YAML frontmatter, relative local image resolution, and `DOMPurify` sanitization.
  - **Images** (with SVG source toggle), **Binary Hex** (read-only), and **Large Files** (>20 MB read-only chunked view).
- **Formatting (`Ctrl+Alt+L`)**: Supports JSON, JSONC, YAML, TOML (via Rust `taplo`), XML, Markdown, HTML, CSS/SCSS/LESS, and JS/TS/JSX/TSX while preserving comments where supported. Includes `.editorconfig` indentation resolution, minified JSON/XML banner detection, content sniffing for `.txt`/`.log`/extensionless files, syntax error squiggles, minify (JSON/XML), and single-step `Ctrl+Z` undo.
- **Fast Search**: Fuzzy filename lookup (`Ctrl+Shift+N`) and streaming full-text regex search (`Ctrl+Shift+F`) powered by `ignore`, `grep-searcher`, and `grep-regex`.

### 3. Visual Git Management
- **Commit Panel (`Ctrl+K` / `Alt+0`)**: Overlayable Directory & Module grouping with single-child folder compaction, tri-state checkboxes, Amend (including unchecking files from the previous commit), commit message history (last 50), Rollback dialog, Stash tab, and hunk/line-level **partial commits**.
- **Diff Viewer**: Side-by-side (dual Monaco + SVG ribbons) and Unified views, ignore-whitespace modes, word/line/none highlight levels, sync scroll, `F7`/`Shift+F7` cross-file navigation, detachable standalone diff window, image comparison, and diff with clipboard.
- **Branches, Tags & Remotes**: Searchable branch popup with favorites (★) and recent branches, Smart Checkout (auto stash → checkout → unstash), `check-ref-format` validation, rename, delete with one-click restore, merge/rebase/compare, tag management, and remote CRUD.
- **Git Log (`Alt+9`) & File History**: Canvas 8-color branch lane graph with virtual scrolling, combined text/regex/branch/author/date/path filtering, SHA/ref jump, commit details tree, Cherry-Pick, Revert, Reset, Undo Commit, Edit Commit Message, Fixup/Squash, Drop, and rename-tracking file history (`git log --follow`).
- **Conflict Resolution & Advanced Ops**: In-progress operation banner (Continue / Skip / Abort), Conflicts dialog, **Three-Way Merge Tool** (Yours / Result / Theirs + auto-apply non-conflicting magic wand), drag-to-reorder **Interactive Rebase**, and **Git Blame** annotations.
- **Remote Sync & Diagnostics**: Push preview (`--force-with-lease`, new branch `-u`, non-fast-forward prompt to Update first), Update Project (Merge / Rebase with auto-stash), Pull, Fetch, optional periodic auto-fetch, Clone dialog, streaming progress with cancel, VCS Quick Popup (`` Alt+` ``), Git Console, and daily rolling logs.

### 4. Themes & Updates
- **Dual Themes**: Crisp **Light** (default) and **Dark** themes synced across UI, Monaco, Diff ribbons, syntax highlighting, and Mermaid diagrams.
- **Manual In-App Updater**: Checks GitHub Releases only when you explicitly click *Check for Updates* in Settings (verified via minisign public key).

---

## Keyboard Shortcuts (Windows)

| Shortcut | Action |
|---|---|
| `Ctrl+K` / `Alt+0` | Open / toggle Commit panel |
| `Ctrl+Shift+K` | Push |
| `Ctrl+T` | Update Project |
| `Ctrl+Alt+Z` | Rollback changes |
| `` Alt+` `` | VCS Operations popup |
| `Alt+1` / `Alt+9` | Toggle Sidebar / Git Log & Console |
| `Ctrl+Shift+N` | Find file by name |
| `Ctrl+Shift+F` | Find in files (full-text search) |
| `Ctrl+E` | Recent files |
| `Ctrl+O` | Open standalone file |
| `Ctrl+Alt+]` / `Ctrl+Alt+[` | Next / Previous sidebar entry |
| `Ctrl+Alt+L` | Format document |
| `Ctrl+S` / `Ctrl+Shift+S` | Save current / Save all |
| `F7` / `Shift+F7` | Next / Previous diff hunk (cross-file) |
| `Alt+F1` | Locate current file in tree |
| `Ctrl+Alt+S` | Settings |

> **Note**: Currently, the UI translation bundle ships in Simplified Chinese (`zh-CN`). English UI localization is welcome via contributions.

---

## Installation

### Windows 10/11 (x64)
1. Download the latest NSIS installer (`Hammer_<version>_x64-setup.exe`) from [GitHub Releases](https://github.com/forever-funny/hammer/releases).
2. Run the installer. WebView2 uses Tauri's `downloadBootstrapper` if not already installed.
3. **Git (optional)**: Git **2.26+** is recommended for Git features. If Git is missing during setup, Hammer prompts optionally (skipped in silent `/S` installs).

### Portable Mode & Data Directory
Hammer resolves its data directory in the following priority order:
1. Environment variable `HAMMER_DATA_DIR` (if set and non-empty).
2. A `data/` folder placed right next to `hammer.exe` (enables portable mode).
3. OS default config directory (`%APPDATA%\com.hammer.app` on Windows).

### CLI Usage
```powershell
hammer D:\path\to\repo D:\path\to\notes.md
```

---

## Development & Build

### Prerequisites
- [Node.js](https://nodejs.org/) (v22+ / CI uses v24) & npm
- [Rust](https://www.rust-lang.org/tools/install) (stable, MSVC toolchain on Windows)
- Visual Studio C++ Build Tools (Windows) & WebView2 Runtime
- Git 2.26+ (for running Git integration tests)

> On Windows PowerShell where script execution policy blocks `npm.ps1`, use `npm.cmd`.

### Commands
```powershell
# Install frontend dependencies
npm.cmd install

# Start Tauri development app
npm.cmd run tauri dev

# Frontend checks & unit tests
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd run build

# Rust checks & tests
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml

# Build release executable (hammer.exe) and NSIS installer
npm.cmd run tauri build
```

---

## Architecture & Contributor Docs

- **[Architecture Design](docs/architecture.md)** ([简体中文](docs/architecture.zh-CN.md)) — Complete system architecture, state management, Git runner, IPC contract, path coordinates, and security model.
- **[AGENTS.md](AGENTS.md)** — Constraints, invariants, coding guidelines, and verification checklists for developers and AI coding agents.

---

## Security & Privacy

- **Zero Telemetry**: Hammer does not collect analytics, usage metrics, or crash reports remotely.
- **No Credential Storage**: HTTPS auth is delegated to Git Credential Manager; SSH auth is delegated to `ssh-agent` / Pageant. Hammer never stores passwords or tokens.
- **Manual Network Access**: The only built-in non-Git network call is the update check against GitHub Releases, triggered solely by user action in Settings (and opening external URLs when you click a link).
- **Local Diagnostics & Drafts**: Logs are written strictly to `<data_dir>/logs/hammer-YYYY-MM-DD[.N].log` (daily rotation, 7-day retention, 10 MB per file, 50 MB total cap). Note that unsaved drafts for plain folders and loose files are stored in plaintext under `<data_dir>/drafts/` so work survives crashes/restarts and are cleaned up when saved or when the entry/project is removed.

---

## License

Licensed under the [MIT License](LICENSE).
