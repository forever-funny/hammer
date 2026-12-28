# AGENTS.md

Guidelines, architectural invariants, and verification rules for developers and AI coding agents working on **Hammer**.

---

## 1. Project Overview

Hammer is a lightweight, IDEA-style desktop Git client and local file viewer/editor built with **Tauri 2 + Rust (2021) + React 19 + TypeScript 5 + Vite 6 + Monaco Editor + Zustand + i18next**.

Currently Windows 10/11 x64 is the primary target and CI platform, while platform-specific code is isolated in `src-tauri/src/platform.rs` for future macOS/Linux support.

For full system architecture, see [docs/architecture.md](docs/architecture.md).

---

## 2. Repository Map

```text
hammer/
├─ .github/workflows/       # ci.yml (Windows CI), release.yml (signed Tauri release)
├─ docs/
│  └─ architecture.md       # Current system architecture (single source of truth)
├─ src/                     # Frontend SPA (React + TypeScript + Vite)
│  ├─ components/           # Shared UI (ContextMenu, ErrorBoundary, NotificationCenter, AppUpdateSection)
│  ├─ features/             # Pure domain logic (change-tree, format, language)
│  ├─ i18n/                 # i18next setup and zh-CN.ts resources
│  ├─ ipc/                  # types.ts (Rust struct mirrors) & client.ts (invoke + event helpers)
│  ├─ keymap/               # IDEA Windows keymap registry & tests
│  ├─ stores/               # workspaceStore, projectStoreFactory, looseFileStore, appConfigStore, dirtyRegistry, notifications
│  ├─ theme/                # darcula.css (Light & Dark CSS vars), monacoTheme.ts, themeUtils.ts
│  └─ windows/
│     ├─ main/              # MainWindow, WorkspaceSidebar, LooseFileView, EmptyStateView, dialogs
│     ├─ diff/              # StandaloneDiffWindow (?view=diff)
│     └─ project/           # CommitPanel, IdeaDiffViewer, CodeEditorPane, ProjectTree, GitLogPanel, BranchesPopup, Merge, Remote, Search, History, Settings
└─ src-tauri/
   ├─ capabilities/         # Tauri 2 capability permissions (default.json)
   ├─ windows/hooks.nsh     # NSIS post-install / post-uninstall hooks (Explorer menu + Git check)
   └─ src/
      ├─ main.rs / lib.rs   # Entrypoint, --git-editor modes, data_dir resolution, plugin & command registration
      ├─ error.rs           # AppError { code, message, detail }
      ├─ state.rs           # AppState (workspace, loaded projects, LRU, per-git_dir locks, git_env, settings)
      ├─ gitenv.rs          # Git binary detection, Windows registry PATH refresh, version checks
      ├─ logging.rs         # Daily rolling log writer + panic hook
      ├─ platform.rs        # CREATE_NO_WINDOW, is_hidden, open_external_terminal, reveal_in_explorer
      ├─ settings.rs        # AppSettings & commit message history persistence
      ├─ commands/          # Thin Tauri IPC handlers (workspace, project, fs, format, search, settings, git)
      ├─ workspace/         # registry, loader (LRU), route, loose (whitelist & watcher)
      ├─ project/           # context, kind (access_root / view_prefix), ui_state
      ├─ fs/                # tree, io, encoding, kind, watch, drafts
      ├─ git/               # runner, status, init, commit, partial, branch, remote, log, ops, stash, history
      ├─ diff/              # imara-diff hunks, word ranges, line markers
      ├─ format/            # taplo TOML formatting & .editorconfig resolver
      └─ search/            # ignore + grep-searcher + grep-regex search
```

---

## 3. Non-Negotiable Architectural Invariants

1. **Single Window + Accordion Sidebar**
   - Main UI lives in the single `main` window. Only **one** sidebar project expands its file tree at a time.
   - Only the active project and up to `max_loaded_projects - 1` recently used projects stay loaded in `AppState.projects` (default `max_loaded_projects = 4`, clamped `1..=20`).
   - **Never** evict the active project, a project with unsaved files (`dirty == true`), or a project with active Git tasks (`active_tasks`).

2. **Explicit `projectId` / `Scope` Isolation**
   - Every project-scoped IPC command MUST accept `project_id: String` explicitly. Never store "current project" in a backend global or frontend module singleton.
   - Commands supporting both projects and loose files use `Scope = { project: ProjectId } | { file: FileId }`.
   - Every project-scoped backend event MUST carry `projectId` (loose file events carry `fileId`), and frontend listeners route strictly to the matching store.

3. **Path Coordinates (`root` vs `access_root` vs `view_prefix`)**
   - For plain folders: `access_root == root`, `view_prefix == ""`.
   - For Git repos (including repo subdirectories): `access_root == repo_root`, `view_prefix == path of root relative to repo_root`.
   - **All IPC `relPath` values for projects are relative to `access_root` and use `/` separators.**
   - Always resolve filesystem paths through `ctx.resolve_safe_path(&rel_path)` (which uses `resolve_path_within` + `dunce::canonicalize`) so `..`, root paths, and symlink escapes are rejected.

4. **Loose File Whitelist Security**
   - Never accept arbitrary absolute paths from the frontend to read/write files. The only commands taking raw absolute paths are opening/routing entrypoints (`workspace_open_paths`, `workspace_relocate`, `git_clone`, etc.).
   - `Scope::File(file_id)` MUST resolve strictly through `workspace::loose::resolve_loose_file` / `resolve_loose_asset`.
   - Executable extensions (`EXECUTABLE_EXTS`) MUST NEVER be launched via `workspace_open_external`.

5. **Single Git Availability Selector**
   - All Git UI visibility and shortcut gating MUST go through `computeGitAvailable()` / `useGitAvailable()` (`gitEnv.available && active is project && project.kind === "git"`). Do not duplicate ad-hoc checks inside components.

6. **Single-Instance Monaco & Model Isolation**
   - The main window mounts a single `CodeEditorPane` instance and swaps Monaco models via `src/windows/project/editor/monacoModels.ts`.
   - Always build model URIs with `buildProjectModelUri(projectId, relPath)` or `buildLooseModelUri(fileId, fileName)` to prevent collisions across projects.
   - Dispose models when closing tabs, removing loose files, or unloading projects.

7. **Save & Draft Semantics**
   - **Git repositories**: `updateTabText` debounces (450 ms) and auto-saves directly to disk so Git status and diffs stay live.
   - **Plain folders & loose files**: `updateTabText` MUST NOT silently overwrite disk files. It persists Notepad++-style drafts via `fs_draft_save` into `<data_dir>/drafts/`; only explicit save (`Ctrl+S` / `Ctrl+Shift+S`) writes to disk.
   - Temporary scratch files (`temporary: true`) have empty `path` and promote to regular loose files via `workspace_save_temp_file_as`.

---

## 4. Rust Backend Rules

- **All Git subprocess calls MUST go through `git/runner.rs` (`run_git`, `run_git_checked`, `run_git_streaming`)** — never construct raw `std::process::Command::new("git")` in feature modules (except the minimal read-only probe in `gitenv.rs` / `project/kind.rs`).
- **Arguments as arrays only**: never assemble shell command strings.
- **No console flashes on Windows**: every spawned process MUST call `configure_no_window_async` or `configure_no_window_sync` (`CREATE_NO_WINDOW = 0x0800_0000`).
- **Never block on interactive prompts**: keep `GIT_TERMINAL_PROMPT=0`, `-c core.quotepath=false`, `-c color.ui=never`, `--no-pager`. Use `-z` output parsing whenever filenames are involved.
- **Serialize writes per canonical `git_dir`**: acquire `ctx.git_lock_arc()` before any mutating Git command so sibling projects inside the same repo share one lock and avoid `index.lock` races.
- **Preserve non-staging commit semantics**: `git/commit.rs` and `git/partial.rs` MUST use an isolated temporary `GIT_INDEX_FILE` and only sync the real index for committed paths via `git reset -q HEAD --pathspec-file-nul ...`. Use `--pathspec-from-file` for large file lists to stay within Windows' 32K command-line limit.
- **Clean up child processes on timeout**: when adding or touching timeout logic on `tokio::process::Command`, prefer `cmd.kill_on_drop(true)` so timed-out Git processes do not linger in the background.
- **Keep `commands/` thin**: put business logic in domain modules (`git/`, `fs/`, `workspace/`, `diff/`, `search/`, `format/`) so it can be unit-tested with `tempfile` without a Tauri runtime.
- **Structured errors**: return `AppResult<T>` with `AppError { code, message, detail }`. Put raw Git stdout/stderr in `detail`.
- **Self-invocation editor modes**: preserve `maybe_run_git_editor_mode()` in `lib.rs` (checked before Tauri / single-instance startup) for `--git-editor`, `--git-editor-noop`, and `--git-editor-queue` used by interactive rebase / reword / fixup / squash.
- **Never write files inside user repositories** (except explicit user actions like save, `git init`, `.gitignore` additions, or Git mutations). App data goes strictly under `resolve_data_dir()`.

---

## 5. Frontend Rules

- **Strict IPC Type Mirroring**: Rust structs use `#[serde(rename_all = "camelCase")]`. Keep `src/ipc/types.ts` and `src/ipc/client.ts` strictly in sync with backend commands and events (there is no auto-generator wired up right now).
- **i18n**: Put user-facing UI strings in `src/i18n/zh-CN.ts` and access via `useTranslation()`. Avoid adding new hardcoded UI strings.
- **Dual Themes**: Always use CSS variables defined in `src/theme/darcula.css` so both Light (default) and Dark (Darcula) themes work consistently. Do not hardcode hex colors for surfaces, borders, or text.
- **Sanitize Untrusted HTML/SVG**: Any rendered Markdown or Mermaid SVG MUST pass through `DOMPurify.sanitize(...)`. Keep Mermaid `securityLevel: "strict"`.
- **Destructive Actions**: Confirm before rollback, `reset --hard`, `--force-with-lease` push, branch deletion, or file deletion. Always move deleted files to the OS Recycle Bin via `trash::delete`.
- **Formatting Undo**: Apply document formatting via `editor.pushUndoStop()` + `editor.executeEdits(...)` + `editor.pushUndoStop()` so one `Ctrl+Z` reverts it. Never auto-save purely as a side effect of formatting.
- **No Personal Data in Code or Tests**: Always use synthetic paths (e.g. `C:\demo\repo` or `/tmp/project`) and fake names in unit tests, fixtures, and documentation. Never commit real company/internal repository names, usernames, or local cache paths.

---

## 6. Adding a New IPC Command or Event

### New Command
1. Implement pure domain logic in the relevant module under `src-tauri/src/<domain>/`.
2. Add a thin `#[tauri::command]` wrapper in `src-tauri/src/commands/<domain>.rs`.
3. Register it in `tauri::generate_handler![...]` inside `src-tauri/src/lib.rs`.
4. Add matching camelCase TypeScript interfaces to `src/ipc/types.ts`.
5. Add the `invoke<...>("command_name", { ... })` wrapper to `src/ipc/client.ts`.
6. Add unit tests for backend domain logic (and frontend callers where appropriate).

### New Event
1. Emit with `app.emit_to("main", "<domain>://<event>", payload)` — include `projectId` (or `fileId`) in the payload.
2. Add the payload type to `src/ipc/types.ts` and listener to `events` in `src/ipc/client.ts`.
3. Subscribe once in `src/windows/main/MainWindow.tsx` (dispatching to the target store by ID) and return the unlisten promise for cleanup.

---

## 7. Security, Privacy & Resource Hygiene

- **No telemetry / analytics / remote crash reporting**.
- **No credential storage** — rely on Git Credential Manager / `ssh-agent`.
- **Updater is manual-only** — never call `check()` silently on startup or on a timer without explicit user opt-in.
- **Watchers & Resource Caps**:
  - When modifying `src-tauri/src/fs/watch.rs`, keep filtering noisy `.git/objects`, `.git/logs`, and `.lock` files — and be careful with high-churn directories (`node_modules`, `target`, `dist`) that can trigger excessive `git status` runs.
  - When modifying `src-tauri/src/logging.rs`, keep log retention bounded and avoid logging full file contents or secrets.
  - When modifying `src-tauri/src/search/mod.rs`, keep cancellation flags checked frequently and guard against unbounded memory/CPU usage on huge repos or ignored directories.
  - Debounce high-frequency UI/window persistence writes (e.g., resize/move, cursor updates, draft saves).

---

## 8. Validation & CI Commands

All checks below mirror `.github/workflows/ci.yml` and MUST pass before opening a PR or cutting a release.

On Windows PowerShell, use `npm.cmd` instead of `npm` if script execution policy blocks `npm.ps1`:

```powershell
# Frontend
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd run build

# Rust
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml

# Full desktop bundle (manual verification before release)
npm.cmd run tauri build
```

---

## 9. Commit Conventions

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat(scope): short description`
- `fix(scope): short description`
- `refactor(scope): short description`
- `docs: short description`
- `test: short description`
- `chore: short description`
- `ci: short description`

Update [docs/architecture.md](docs/architecture.md) whenever module boundaries, IPC contracts, persistence schemas, or core behaviors change.
