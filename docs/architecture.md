# Hammer Architecture Design

**English** | [简体中文](architecture.zh-CN.md)

This document describes the **current implemented architecture** of Hammer. It serves as the authoritative technical reference for contributors and maintainers.

---

## 1. Overview & Design Goals

Hammer is a desktop Git client and local file viewer/editor designed to replace launching a heavy full IDE solely for Git review, committing, browsing, or quick file editing.

### Core Goals
- **IDEA-grade Git ergonomics**: Checkbox-based commits without exposing the staging area, expressive side-by-side diffs with live editing and rollback arrows, interactive branch/log graphs, and three-way conflict resolution.
- **Single-window multi-project workspace**: Manage Git repositories, plain folders, standalone loose files, and temporary scratch files in one window with an accordion sidebar.
- **Non-blocking, optional Git**: Full file browsing/editing works without Git installed; missing or outdated Git degrades cleanly and re-detects automatically.
- **Zero project pollution**: Never writes Hammer metadata into user repositories.
- **Strict local privacy**: No telemetry, no credential storage, and manual-only update checks.
- **Cross-platform friendly**: Primary target and CI are currently Windows 10/11 x64, with OS-specific logic isolated in `src-tauri/src/platform.rs`.

### Non-Goals
- Full IDE language intelligence (LSP, autocomplete, go-to-definition, refactoring).
- Build, run, or debugging toolchains.
- Hosted platform integrations (GitHub/GitLab PRs or Issues).
- Real-time collaboration, cloud sync, or third-party plugin hosting.

---

## 2. High-Level System Architecture

```mermaid
flowchart TB
  subgraph UI["Frontend SPA (React 19 + TypeScript + Vite)"]
    Main["MainWindow (?view=main)"]
    DiffWin["StandaloneDiffWindow (?view=diff)"]
    Stores["Zustand Stores\n(workspaceStore, projectStoreFactory,\nlooseFileStore, appConfigStore, dirtyRegistry)"]
    Monaco["Single-Instance Monaco Editor\n(hammer://project/*, hammer://loose/*)"]
    IPC_FE["src/ipc/client.ts + types.ts"]
  end

  subgraph Core["Rust Backend (Tauri 2)"]
    Entry["lib.rs (setup, CLI, --git-editor modes)"]
    State["AppState\n(WorkspaceRegistry, DashMap<ProjectId, ProjectContext>,\nLRU, per-git_dir Mutex, GitEnv, Settings)"]
    Cmds["commands/ (113 thin IPC handlers)"]
    WS["workspace/ (registry, loader, route, loose)"]
    Proj["project/ (context, kind, ui_state)"]
    FS["fs/ (tree, io, encoding, kind, watch, drafts)"]
    Git["git/ (runner + status, commit, partial, branch,\nremote, log, ops, stash, history, init)"]
    Tools["diff/ (imara-diff) | format/ (taplo, editorconfig) |\nsearch/ (ignore, grep-searcher)"]
  end

  subgraph External["OS & External Tools"]
    SysGit["System git CLI (>= 2.26)"]
    FS_OS["Local Filesystem & OS Recycle Bin"]
    Cred["GCM / ssh-agent"]
    Data["App Data Dir\n(settings, workspaces, ui, drafts, logs)"]
  end

  Main --> Stores
  DiffWin --> IPC_FE
  Stores --> Monaco
  Stores --> IPC_FE
  IPC_FE <-->|"invoke / events (16 channels)"| Cmds
  Entry --> State
  Cmds --> WS & Proj & FS & Git & Tools
  WS --> Data
  FS --> FS_OS & Data
  Git --> SysGit
  SysGit --> Cred
```

Frontend static assets are compiled by Vite into `dist/` and embedded directly inside the `hammer.exe` binary by Tauri 2. At runtime, no Node.js process or separate static asset directory is required.

---

## 3. Repository Structure

```text
hammer/
├─ .github/workflows/
│  ├─ ci.yml                   # Windows CI: typecheck, lint, vitest, vite build, rustfmt, clippy, cargo test
│  └─ release.yml              # Signed Windows NSIS release pipeline (tauri-action)
├─ docs/
│  ├─ architecture.md          # This document
│  └─ architecture.zh-CN.md    # Chinese version of this document
├─ AGENTS.md                   # Contributor & AI-agent guardrails
├─ src/
│  ├─ main.tsx                 # SPA entrypoint (?view=main | ?view=diff routing)
│  ├─ components/              # AppUpdateSection, ContextMenu, ErrorBoundary, NotificationCenter, PromptDialog
│  ├─ features/
│  │  ├─ change-tree/          # Pure commit change tree grouping & folder compaction
│  │  ├─ format/               # Prettier / JSONC / XML / minify / syntax validation / content sniffing
│  │  └─ language/             # Extension & filename -> language / Monaco ID / formatKind mapping
│  ├─ i18n/                    # i18next bootstrap + zh-CN.ts
│  ├─ ipc/                     # types.ts + client.ts (113 invokes, 16 event listeners)
│  ├─ keymap/                  # IDEA Windows keymap definitions & matcher
│  ├─ stores/
│  │  ├─ appConfigStore.ts     # Global settings, GitEnv, commit message history, status flash
│  │  ├─ dirtyRegistry.ts      # Fast global dirty indicator map for sidebar dots
│  │  ├─ globalTabsStore.ts    # Unified global open tabs bar ordering across projects & loose/temp files
│  │  ├─ looseFileStore.ts     # Standalone & temporary scratch file sessions
│  │  ├─ notifications.ts      # Toast queue & persistent notification center
│  │  ├─ projectStoreFactory.ts# Per-project Zustand vanilla store factory (created/destroyed with LRU)
│  │  └─ workspaceStore.ts     # Sidebar entries, active EntryRef, global tabs coordination, global modals, computeGitAvailable()
│  ├─ theme/                   # darcula.css (Light default + Dark), monacoTheme.ts, themeUtils.ts
│  └─ windows/
│     ├─ diff/                 # StandaloneDiffWindow.tsx
│     ├─ main/                 # MainWindow.tsx, WorkspaceSidebar, LooseFileView, EmptyStateView, GitInitDialog, ExitConfirmDialog
│     └─ project/              # ProjectTree, CodeEditorPane, EditorTabsBar, monacoModels, CommitPanel, RollbackDialog,
│                              # StashTab, IdeaDiffViewer, BranchesPopup, GitLogPanel, GitConsolePanel,
│                              # ConflictsDialog, ThreeWayMergeModal, InteractiveRebaseDialog, FileHistoryPanel,
│                              # PushDialog, UpdateProjectDialog, PullAndCloneDialogs, FindFileModal,
│                              # FindInFilesPanel, SettingsDialog, RecentFilesModal, VcsOperationsPopup,
│                              # viewers/ (ImageViewer, BinaryHexViewer, LargeFileViewer, MarkdownPreview, markdownFrontmatter)
└─ src-tauri/
   ├─ tauri.conf.json          # Window config, CSP, asset protocol, NSIS config, updater pubkey/endpoint
   ├─ capabilities/default.json# Tauri 2 capability allowlist
   ├─ windows/hooks.nsh        # NSIS post-install (Explorer menu + Git check) & post-uninstall cleanup
   └─ src/
      ├─ main.rs               # Calls maybe_run_git_editor_mode() before launching Tauri
      ├─ lib.rs                # Data dir resolution, plugin setup, window events, IPC command handler registration
      ├─ error.rs              # AppError { code, message, detail } & AppResult<T>
      ├─ state.rs              # AppState definition & shared per-git_dir lock table
      ├─ gitenv.rs             # Git discovery, Windows registry PATH refresh, version checks
      ├─ logging.rs            # Daily rolling file logger (7-day retention) + panic backtrace hook
      ├─ platform.rs           # OS abstraction: CREATE_NO_WINDOW, hidden files, terminal, explorer reveal
      ├─ settings.rs           # AppSettings (version 3) & commit message history (max 50)
      ├─ commands/             # workspace.rs (22), project.rs (5), fs.rs (14), format.rs (2), search.rs (3), settings.rs (2), git.rs (65)
      ├─ workspace/            # registry.rs, loader.rs, route.rs, loose.rs
      ├─ project/              # context.rs, kind.rs, ui_state.rs
      ├─ window/               # mod.rs (single-instance CLI routing), state.rs (window geometry persistence)
      ├─ fs/                   # tree.rs, io.rs, encoding.rs, kind.rs, watch.rs, drafts.rs
      ├─ git/                  # runner.rs, status.rs, init.rs, commit.rs, partial.rs, branch.rs,
      │                        # remote.rs, log.rs, ops.rs, stash.rs, history.rs
      ├─ diff/                 # mod.rs (imara-diff Histogram hunks, word ranges, line markers)
      ├─ format/               # mod.rs (taplo TOML), editorconfig.rs
      └─ search/               # mod.rs (ignore WalkBuilder + grep-searcher + grep-regex)
```

---

## 4. Core Runtime Concepts

### 4.1 Identifiers & Unified Scoping
- **`ProjectId` / `FileId`**: First 16 hex characters of the SHA-256 hash of the canonicalized path (`dunce::canonicalize`, lowercased on Windows). Missing/moved entries keep their original ID on relocate. Temporary scratch files use `temp-<12 hex uuid>`.
- **`EntryRef`**: `Project(String) | File(String)` — identifies the active sidebar entry.
- **`Scope`**: `Project(String) | File(String)` — used by shared file/format commands (`fs_read_file`, `fs_read_bytes`, `fs_write_file`, `fs_draft_*`, `fs_reveal`, `fs_open_default`, `fs_abs_path`, `format_resolve_indent`).

### 4.2 Workspace Registry & LRU Project Lifecycle
- **`WorkspaceRegistry`** (`src-tauri/src/workspace/registry.rs`) owns the ordered lists of projects and loose/temporary files, active entry, sidebar width (`200..=480`), collapse flags, and cached sidebar Git metadata (`cachedBranch`, `cachedAhead`, `cachedBehind`, `cachedChanges`). It persists to `workspaces.json`.
- **`AppState.projects`** (`DashMap<String, Arc<ProjectContext>>`) holds **only currently loaded projects**.
- **`workspace::loader::ensure_project_loaded`**:
  1. Detects project kind (`git` vs `folder`) and resolves path coordinates.
  2. Acquires the shared per-canonical-`git_dir` write mutex (`AppState.git_locks`) so multiple projects pointing into the same repository serialize Git writes.
  3. Scans module marker files in the background (max depth 8, skipping `.git`, `node_modules`, `target`).
  4. Starts the recursive filesystem watcher and triggers an initial async `git status` refresh.
  5. Evicts oldest loaded projects via LRU when count exceeds `max_loaded_projects` (default `4`, clamped `1..=20`), **never** evicting the active project, dirty projects, or projects with active Git tasks.

### 4.3 Project Kind Detection & Path Coordinates
Handled by `src-tauri/src/project/kind.rs`:
- If `GitEnv.available == false`, every project is treated as `ProjectKind::Folder`.
- Otherwise, `git -C <root> rev-parse --show-toplevel --absolute-git-dir` classifies the directory (handling worktrees and submodules naturally via Git itself).
- Two roots are maintained per project:
  - `root`: the folder opened by the user (where ProjectTree starts and search is scoped).
  - `access_root`: equals `repo_root` for Git projects, or `root` for plain folders. Security checks and **all project IPC `relPath` values are relative to `access_root`** using `/` separators.
  - `view_prefix`: `root` relative to `access_root` (non-empty when opening a repository subdirectory). The Commit panel groups changes outside `view_prefix` under a separate node unchecked by default.

### 4.4 Open-Path Routing & External Files
`src-tauri/src/workspace/route.rs` processes CLI arguments, OS drag-and-drop, and file/folder pickers in order:
1. Missing path → `External { reason: "notFound" }`.
2. Directory → add or focus in `projects` group.
3. File inside an existing non-missing sidebar project (longest root match) → load owning project and open as a tab (`ProjectFile`).
4. File matching specialized external extensions (`OFFICE_EXTERNAL_EXTS`: Office, PDF, design, archives, audio/video) → `External { reason: "office" }`, added to an in-memory `allowed_external_opens` set so the user can opt to open it in the system default app. Executable extensions (`EXECUTABLE_EXTS`) are **explicitly blocked**.
5. Everything else → add or focus in `files` group as a loose file (`LooseFile`).

When multiple paths are passed, the last valid item becomes active. Single-instance launches forward arguments via `tauri-plugin-single-instance` and emit `workspace://activate` to focus the `main` window.

### 4.5 Git Environment Detection
`src-tauri/src/gitenv.rs` detects Git asynchronously at startup (non-blocking) and re-checks when settings change or when window regains focus while Git is missing (throttled to 10s):
1. User-configured `settings.gitPath`
2. Process `PATH`
3. Refreshed Windows registry `HKLM\...\Environment\Path` and `HKCU\Environment\Path` (catches Git installed while Hammer is running)
4. Windows registry `GitForWindows\InstallPath` (`HKLM`, `HKCU`, `WOW6432Node`)
5. Common OS install paths

Probes with `git --version` (2s timeout, `CREATE_NO_WINDOW`). Marks `tooOld = true` below Git **2.26**. For `git init`, uses `-b <branch>` on Git `>= 2.28` and falls back to `git init` + `git symbolic-ref HEAD refs/heads/<branch>` on `2.26–2.27`.

---

## 5. Backend Architecture (`src-tauri/src/`)

### 5.1 Unified Git Runner & `--git-editor` Self-Invocation
`src-tauri/src/git/runner.rs` centralizes Git execution:
- Spawns via `tokio::process::Command` with argument arrays (never shell concatenation).
- Enforces `CREATE_NO_WINDOW` (`0x0800_0000`) on Windows.
- Always passes `-c core.quotepath=false -c color.ui=never --no-pager` and `GIT_TERMINAL_PROMPT=0`.
- Supports `read_only` (`GIT_OPTIONAL_LOCKS=0`), `force_c_locale` (`LC_ALL=C`), `stdin` piping, timeouts (default 120s, with `kill_on_drop(true)` and Windows Job Object process-tree cleanup via `platform::ProcessTreeGuard` so wrapper + worker processes like `cmd\git.exe` / `mingw64\bin\git.exe` never linger), and optional console event emission (stdout/stderr truncated to 4,000 chars each).
- Long-running operations (`fetch`, `push`, `update`, `pull`, `clone`, and `checkout` via `git_checkout_start`) use `run_git_streaming` / `run_git_streaming_with_opts`, reading stderr split on both `\r` and `\n` to emit throttled `git://progress` events and supporting cancellation via `oneshot` kill signals (terminating the full process tree on Windows; `clone` tasks tracked globally in `AppState.clone_tasks` and cancelled via `git_clone_cancel` or on shutdown).

For interactive rebase, reword, drop, and fixup/squash, Hammer passes itself as `GIT_SEQUENCE_EDITOR` / `GIT_EDITOR`. In `main.rs`, `maybe_run_git_editor_mode()` intercepts three headless modes before initializing Tauri or single-instance:
- `--git-editor-noop <target>`
- `--git-editor <source> <target>`
- `--git-editor-queue <queue_dir> <target>`

### 5.2 Git Domain Modules
| Module | Responsibility |
|---|---|
| `status.rs` | Parses `git status --porcelain=v2 -z --branch --untracked-files=all --ignored=no`, detects active op state (`MERGE_HEAD`, `rebase-merge`/`rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`), computes directory statuses, serializes refreshes via `status_refresh_lock`, and updates sidebar cache. |
| `commit.rs` | Non-staging checkbox commits via an isolated temporary `GIT_INDEX_FILE` initialized from `HEAD`, supporting Amend (including unchecking previous commit files) and `--pathspec-from-file` NUL lists. After committing, runs `git reset -q HEAD --pathspec-file-nul ...` **only** for committed paths so unchecked/externally staged files stay untouched. Also handles rollback (Recycle Bin for untracked), `git add`, and `.gitignore` appending. |
| `partial.rs` | Hunk- and line-level partial commits: reconstructs exact file content from HEAD + selected line deletions/additions using `diff::compute_diff`, preserves original encoding/BOM/EOL, writes blob via `git hash-object -w --stdin`, and registers it into the temporary index with `git update-index --cacheinfo`. |
| `branch.rs` | Lists refs via `for-each-ref`, ahead/behind counts, streaming cancellable `git switch --progress` checkout (`start_checkout` / `git_checkout_start`) with Smart Checkout (auto stash/pop), `check-ref-format`, create/rename/delete/restore (by SHA), merge, rebase, checkout-and-rebase, ref comparison, tags, and remotes. |
| `remote.rs` | Push preview (outgoing commits & files), streaming `fetch`/`push` (`--force-with-lease`, `-u`, `--tags`, non-FF detection)/`update` (auto stash/pop around merge or rebase)/`pull`/`clone`, and task cancellation. |
| `log.rs` | Executes `git log --date-order -n 50001 -z` (capped at 50,000 displayed commits with `truncated` flag and `rev-list --max-count=50000 HEAD` for current-branch highlighting), runs the O(N × active_lanes) 8-color branch lane graph algorithm in Rust, caches results in `ProjectContext.log_cache`, and serves paginated windows to the Canvas UI. Also handles cherry-pick, revert, reset, undo commit, edit commit message, drop, and fixup/squash. |
| `ops.rs` | In-progress operation actions (`continue`/`skip`/`abort`), conflict listing, `:1:`/`:2:`/`:3:` merge versions, conflict acceptance/resolution (`git add`), interactive rebase plan reading & execution. |
| `stash.rs` | Stash list/files/push/apply/pop/drop/branch. |
| `history.rs` | `git blame --porcelain -w`, file history (`--follow`), directory/path history, and restoring a file from a historical revision. |
| `init.rs` | Queries `init.defaultBranch` (fallback `main`), validates branch name, runs `git init` (with `< 2.28` fallback), and triggers `recheck_project_kind`. |

### 5.3 Diff, Filesystem, Encoding, Drafts, Search & Formatting
- **Diff (`diff/mod.rs`)**: Uses `imara-diff` (`Algorithm::Histogram`) with whitespace ignore modes (`none`, `trim`, `all`, `allAndBlankLines`), word-level inline ranges (for hunks `<= 200` lines per side), and editor gutter `LineMarker` computation.
- **Filesystem (`fs/tree.rs`, `fs/io.rs`, `fs/kind.rs`)**: Lazy directory listing showing hidden and `.gitignore`d files (excluding `.git`), `ignore` crate gitignore chain matching, Recycle Bin deletion via `trash`, optimistic conflict checking on writes (`expected_mtime_ms` tolerance 1500 ms), and file kind detection (`image`, `binary` via NUL probe in first 8 KB excluding UTF-16 BOM, `large` > 20 MB with 256 KB initial chunk, `text`).
- **Encoding (`fs/encoding.rs`)**: Detection order: `BOM` (UTF-8 / UTF-16LE / UTF-16BE) → valid UTF-8 (full buffer or first 64 KB prefix) → `chardetng` with `"cn"` hint (e.g., GBK). Encodes back in original encoding/BOM/EOL and returns `ENCODING_LOSS` if characters cannot be represented.
- **Drafts (`fs/drafts.rs`)**: Atomic JSON draft files stored under `<data_dir>/drafts/projects/<pid>/<sha256-16>.json` and `<data_dir>/drafts/files/<sha256-16>.json` (plaintext, cleaned up on save or when removing the owning entry/project). Temp `.tmp.*` files are always removed if fallback writes fail.
- **Watchers (`fs/watch.rs`, `workspace/loose.rs`)**: Uses `notify` + `notify-debouncer-full` (300 ms debounce). Loaded projects watch `root` recursively (plus external `git_dir` and `refs/` for subdir/worktree repos). Filters `.git/objects`, `.git/logs`, `*.lock`, and high-churn build/dependency directories (`node_modules`, `target`, `dist`, `build`, `.next`, `.nuxt`, `__pycache__`, `.venv`, `.turbo`, `.cache`), defers watcher-triggered `git status` / `scan_modules` / `fs://changed` refreshes while `ctx.git_lock` is held by a mutating Git command (coalescing and collapsing large bursts > 2,000 paths into `fullRefresh: true`), and throttles steady-state `git status` refreshes to a 500 ms minimum interval. Loose files share a single non-recursive watcher across unique parent directories.
- **Search (`search/mod.rs`)**: Fuzzy filename search (`WalkBuilder`, capped at 150,000 visited files) and streaming full-text search (`grep-searcher` + `grep-regex`, capped at 150,000 visited files, skipping files > 10 MB, batched every 50 matches, default max 2,000 / hard cap 10,000) scoped to `ctx.root`.
- **Format (`format/mod.rs`, `format/editorconfig.rs`)**: Rust handles TOML formatting via `taplo` (preserving comments and returning structured syntax error locations) and `.editorconfig` hierarchy resolution up to `access_root` or `root = true`.

---

## 6. Frontend Architecture (`src/`)

### 6.1 State Management
- **`workspaceStore`**: Global sidebar entries, active `EntryRef`, expanded accordion project ID, cross-source global tab activation/closing, global modals, and the single source-of-truth Git visibility helper `computeGitAvailable()`.
- **`globalTabsStore`**: Unified ordered list of open tabs across all projects (files and diffs) and loose/temporary files, rendered together in `EditorTabsBar` with automatic filename disambiguation and `localStorage` persistence for file tabs.
- **`projectStoreFactory`**: Maintains `Map<ProjectId, StoreApi<ProjectInstanceState>>` using `zustand/vanilla`. Each loaded project has isolated tabs, file tree state, Git status, Commit panel selection/partial hunks, console log ring buffer (capped at 300 entries), bottom panel dimensions, and modals. Unloading a project destroys its store and disposes its Monaco models.
- **`looseFileStore`**: Manages sessions, drafts, external conflicts, and UI state persistence for standalone and temporary scratch files.
- **`appConfigStore`**: Holds `AppSettings`, `GitEnv`, commit history, transient status bar message, and missing/outdated Git notifications.
- **`dirtyRegistry`**: Tracks dirty flags across projects and loose files for fast sidebar `●` rendering.
- **`notifications`**: Manages ephemeral toast bubbles (errors persist) and notification center history.

### 6.2 Single-Instance Monaco & Viewers
- `MainWindow` mounts **one** `CodeEditorPane` and swaps `ITextModel` + saved view state via `monacoModels.ts` (`hammer://project/<pid>/<relPath>` and `hammer://loose/<fid>/<name>`).
- Non-text files render dedicated viewers (`ImageViewer`, `BinaryHexViewer`, `LargeFileViewer`).
- Markdown defaults to Preview mode and renders via `markdown-it`, `markdown-it-task-lists`, `highlight.js`, `mermaid` (`securityLevel: "strict"`), collapsible YAML frontmatter parsing, local relative image rewriting to Tauri asset URLs, and `DOMPurify.sanitize`.
- `IdeaDiffViewer` mounts dual Monaco editors with a synchronized SVG overlay drawing curved trapezoidal ribbons, `>>` rollback arrows, word-level decorations, editable right pane, and optional unified collapsed view. It is also reused inside `StandaloneDiffWindow` (`index.html?view=diff&...`).

### 6.3 Save & Draft Strategy
- **Git projects**: `updateTabText` debounces edits (450 ms) and auto-saves directly to disk so Git status, diff previews, and gutter markers stay fresh; `blur` and window close flush pending auto-saves.
- **Plain folders & loose files**: Edits never auto-overwrite disk files. They debounce (250 ms) into `fs_draft_save` inside `<data_dir>/drafts/` and restore automatically on next open. Only explicit save (`Ctrl+S` / `Ctrl+Shift+S`) writes to disk.
- **Exit flow**: `onCloseRequested` flushes auto-saves for Git repos and drafts for non-Git/loose files; `ExitConfirmDialog` appears only if any Git file fails to auto-save (e.g., encoding loss or external conflict).

### 6.4 Formatting & Content Sniffing
- Frontend (`src/features/format/index.ts`) formats JSON (`JSON.stringify` for consistent expanded indentation), JSONC/JSON5, YAML, XML (`@prettier/plugin-xml`), Markdown, HTML, CSS/SCSS/LESS, and JS/TS/JSX/TSX via Prettier. TOML delegates to Rust `format_toml`.
- Syntax validation runs before formatting (`jsonc-parser` for JSON/JSONC, `DOMParser` for XML, `taplo` for TOML).
- `detectUnformatted()` flags minified JSON/XML files (<10 MB with <=3 lines & max line >500 chars, or average line >300 chars).
- `sniffContentFormat()` detects JSON/XML inside `.txt`, `.log`, or extensionless files to light up the floating format button without changing syntax highlighting automatically.

### 6.5 Themes, Keymap & i18n
- CSS custom properties in `src/theme/darcula.css` drive both **Light** (default) and **Dark (Darcula)** themes, cached in `localStorage` for flash-free startup and synchronized with Monaco and Mermaid.
- `src/keymap/registry.ts` maps IDEA Windows shortcuts and defines `GIT_ONLY_COMMANDS` gated by `computeGitAvailable()`.
- `src/i18n/index.ts` initializes `i18next` with Simplified Chinese (`zh-CN.ts`).

---

## 7. IPC Contract Summary

Hammer exposes **113 Tauri commands** (explicitly mirrored in `src/ipc/types.ts` and `src/ipc/client.ts`) and **16 backend → frontend events**.

### Command Groups
| Command Module | Count | Scope / Examples |
|---|---|---|
| `commands/workspace.rs` | 22 | Workspace CRUD, routing, pickers, temp files, reorder, relocate, loose UI, `gitenv_*`, `window_open_diff` |
| `commands/project.rs` | 5 | `project_info`, `project_set_dirty`, `project_open_repo_root`, `project_ui_load/save` |
| `commands/fs.rs` | 14 | `fs_list_dir`, `fs_read_file`, `fs_read_bytes`, `fs_write_file`, `fs_draft_*`, CRUD, reveal, open default, terminal, `fs_abs_path` |
| `commands/format.rs` | 2 | `format_toml`, `format_resolve_indent` |
| `commands/search.rs` | 3 | `search_project_files`, `search_text`, `search_cancel` |
| `commands/settings.rs` | 2 | `settings_get`, `settings_update` |
| `commands/git.rs` | 65 | Init, status, content, diff, line markers, commit, amend, rollback, branches, tags, remotes, push/pull/fetch/update/clone/clone_cancel, log, cherry-pick/revert/reset/undo/edit/drop/fixup, conflicts, 3-way merge, interactive rebase, stash, blame, history |

### Backend → Frontend Events (sent to `main`)
`workspace://changed`, `workspace://activate`, `workspace://open-results`, `project://kind-changed`, `project://unloaded`, `loose://changed`, `gitenv://changed`, `fs://changed`, `git://status-changed`, `git://refs-changed`, `git://console`, `git://progress`, `git://task-done`, `git://clone-done`, `search://result`, `settings://changed`.

```mermaid
sequenceDiagram
  participant User
  participant FE as React (MainWindow / Store)
  participant BE as Rust (commands + git/runner)
  participant Git as git CLI

  User->>FE: Click Commit (checked files + message)
  FE->>BE: invoke("git_commit", { projectId, req })
  BE->>BE: Acquire shared git_dir Mutex
  BE->>Git: read-tree HEAD (temp GIT_INDEX_FILE)
  BE->>Git: add / update-index / hash-object (temp index)
  BE->>Git: commit -F COMMIT_MSG (hooks run)
  BE->>Git: reset -q HEAD --pathspec-file-nul (real index)
  BE-->>FE: CommitResult { sha, subject, fileCount }
  BE-->>FE: emit git://console, git://status-changed, git://refs-changed
```

---

## 8. Data Persistence & Portable Mode

`resolve_data_dir()` in `src-tauri/src/lib.rs` resolves storage in priority order:
1. `HAMMER_DATA_DIR` environment variable (if set and non-empty).
2. `<exe_dir>/data` if that directory already exists (portable mode).
3. OS config dir (`dirs::config_dir()/com.hammer.app`; `%APPDATA%\com.hammer.app` on Windows).

| File / Directory | Contents |
|---|---|
| `settings.json` | Global `AppSettings` (`version: 3`: theme, font, `uiFontSize`, tab size, word wrap, git path, update method, `maxLoadedProjects`, banner flags, `autoFetchMinutes`). |
| `workspaces.json` | `WorkspaceState` (`version: 1`: ordered projects & loose/temp files, active entry, sidebar width, group collapse flags, cached Git summaries). |
| `window-state.json` | Main window position, size, and maximized flag (debounced 400 ms on move/resize, flushed on exit). |
| `projects/<ProjectId>/ui.json` | Per-project tabs, active tab, expanded trees, grouping, panel heights, commit draft, favorite/recent branches, recent files, Markdown modes, language/encoding overrides (deleted when project is removed). |
| `files/<FileId>.json` | Per-loose-file cursor, scroll position, Markdown mode, language/encoding overrides (deleted when file is removed). |
| `drafts/projects/<pid>/*.json`, `drafts/files/*.json` | Atomic plaintext unsaved drafts for plain folders, loose files, and temporary scratch files (cleaned up on save or removal). |
| `commit-messages.json` | Last 50 commit messages (global). |
| `logs/hammer-YYYY-MM-DD[.N].log` | Daily rolling runtime & panic backtrace logs (7-day retention pruned at startup and midnight rollover, 10 MB per file, max 5 shards/day, 50 MB total cap). |

---

## 9. Security Model

- **Capabilities**: `src-tauri/capabilities/default.json` grants window control, events, dialog, opener, clipboard text read/write, updater, and process relaunch permissions.
- **CSP**: `default-src 'self' ipc: http://ipc.localhost; img-src 'self' asset: http://asset.localhost data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-eval'; font-src 'self' data:; worker-src 'self' blob:;`.
- **Path Containment & Asset Scope**: `assetProtocol.scope` starts empty (`[]`) in `tauri.conf.json`; directories are dynamically granted via `asset_protocol_scope().allow_directory(...)` only for loaded project `access_root` directories and registered loose file parent directories. All project file access validates against `access_root` via `resolve_path_within` + `dunce::canonicalize`. Loose file access is restricted to registered `FileId` entries and their immediate parent directory for relative Markdown assets.
- **External Launch Guard**: `workspace_open_external` only permits paths registered during routing, strictly matching `OFFICE_EXTERNAL_EXTS` and rejecting `EXECUTABLE_EXTS`.
- **Content Sanitization**: Markdown HTML and Mermaid SVGs are sanitized with `DOMPurify`; Mermaid runs with `securityLevel: "strict"`.
- **Credentials & Network**: No secrets stored; HTTPS/SSH auth delegated to GCM / `ssh-agent`. The updater plugin verifies artifacts with the embedded minisign public key, checks GitHub Releases silently on startup, and only downloads/installs on explicit user click.

---

## 10. Packaging & CI/CD

- **CI (`.github/workflows/ci.yml`)**: Runs on `windows-latest` with Node 24 and stable Rust (`rustfmt`, `clippy`). Executes `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `cargo test`.
- **Release (`.github/workflows/release.yml`)**: Triggered on published GitHub Releases; builds signed NSIS installers and updater artifacts via `tauri-apps/tauri-action@v0`.
- **NSIS Hooks (`src-tauri/windows/hooks.nsh`)**:
  - `NSIS_HOOK_POSTINSTALL`: Registers *"用 Hammer 打开"* under `HKCU\Software\Classes\{*,Directory,Directory\Background}\shell\OpenWithHammer`; checks for Git (`PATH`, registry, standard dirs) and offers to open the Git download page if missing (skipped under `/S`).
  - `NSIS_HOOK_POSTUNINSTALL`: Removes all registered Explorer context menu keys.

---

## 11. Key Design Decisions

| Decision | Rationale |
|---|---|
| Write Git ops via system `git` CLI | Ensures full fidelity with user Git config, hooks, GPG signing, credential managers, worktrees, and submodules without reimplementing Git internals. |
| Isolated temp `GIT_INDEX_FILE` for commits | Strictly honors IDEA-style checkbox and partial commits even when files are externally staged or hooks fail. |
| Handwritten IPC mirror (`src/ipc/types.ts` + `client.ts`) | Avoids unstable RC macro coupling while keeping strict camelCase parity with Rust structs. |
| Single Monaco instance + URI-isolated models | Reduces memory usage across multi-project switching while preserving undo stacks and view state. |
| Expanded `JSON.stringify` for pure JSON formatting | Matches IDEA's `Ctrl+Alt+L` expectation (Prettier collapses short JSON objects onto one line); JSONC/YAML/XML still use Prettier and TOML uses Rust `taplo`. |
| Git auto-save vs Plain/Loose drafts | Keeps Git status/diffs live in repos while preventing accidental overwrites of standalone files and plain folders (Notepad++-style draft safety). |
| Default Light theme + Darcula Dark toggle | Aligns with general readability expectations while preserving IDEA Darcula support across UI, editor, diff, and Mermaid. |
| Log lane graph computed in Rust | Keeps UI scrolling smooth via paginated windows and Canvas rendering. |
