# Hammer 架构设计文档

[English](architecture.md) | **简体中文**

本文档描述 Hammer **当前已实现的系统架构**，作为贡献者与维护者的权威技术参考。

---

## 1. 概述与设计目标

Hammer 是一款桌面端 Git 客户端与本地文件浏览编辑器，旨在替代仅为了审查 Git 改动、提交代码、浏览目录或快速编辑文件而启动重型完整 IDE 的场景。

### 核心目标
- **直观易用的 Git 交互体验**：无需暴露暂存区概念的勾选式提交、直观的双栏 Diff 与实时编辑和回滚箭头、交互式分支/提交图谱，以及三栏冲突合并工具。
- **单窗口多项目工作区**：通过手风琴式侧栏在同一个窗口中统一管理 Git 仓库、普通文件夹、独立零散文件与临时草稿文件。
- **非阻塞、可选的 Git 依赖**：在未安装 Git 的环境下仍可完整浏览和编辑本地文件；Git 缺失或版本过低时优雅降级并支持自动重新检测。
- **零项目污染**：绝不向用户仓库目录写入任何 Hammer 元数据文件。
- **严格的本地隐私**：零遥测、不存储凭证，更新检查仅支持手动触发。
- **跨平台友好**：当前主要目标平台与 CI 环境为 Windows 10/11 x64，所有操作系统相关逻辑隔离在 `src-tauri/src/platform.rs` 中。

### 非目标
- 完整 IDE 的语言智能能力（LSP、代码补全、跳转定义、重构）。
- 构建、运行或调试工具链。
- 托管平台深度集成（GitHub/GitLab PR 或 Issue）。
- 实时协作、云同步或第三方插件宿主。

---

## 2. 系统总体架构

```mermaid
flowchart TB
  subgraph UI["前端 SPA (React 19 + TypeScript + Vite)"]
    Main["MainWindow (?view=main)"]
    DiffWin["StandaloneDiffWindow (?view=diff)"]
    Stores["Zustand Stores\n(workspaceStore, projectStoreFactory,\nlooseFileStore, appConfigStore, dirtyRegistry)"]
    Monaco["单实例 Monaco 编辑器\n(hammer://project/*, hammer://loose/*)"]
    IPC_FE["src/ipc/client.ts + types.ts"]
  end

  subgraph Core["Rust 后端 (Tauri 2)"]
    Entry["lib.rs (启动初始化, CLI, --git-editor 模式)"]
    State["AppState\n(WorkspaceRegistry, DashMap<ProjectId, ProjectContext>,\nLRU, 按 git_dir 粒度 Mutex, GitEnv, Settings)"]
    Cmds["commands/ (113 个轻量 IPC Handler)"]
    WS["workspace/ (registry, loader, route, loose)"]
    Proj["project/ (context, kind, ui_state)"]
    FS["fs/ (tree, io, encoding, kind, watch, drafts)"]
    Git["git/ (runner + status, commit, partial, branch,\nremote, log, ops, stash, history, init)"]
    Tools["diff/ (imara-diff) | format/ (taplo, editorconfig) |\nsearch/ (ignore, grep-searcher)"]
  end

  subgraph External["操作系统与外部工具"]
    SysGit["系统 git CLI (>= 2.26)"]
    FS_OS["本地文件系统与系统回收站"]
    Cred["GCM / ssh-agent"]
    Data["应用数据目录\n(settings, workspaces, ui, drafts, logs)"]
  end

  Main --> Stores
  DiffWin --> IPC_FE
  Stores --> Monaco
  Stores --> IPC_FE
  IPC_FE <-->|"invoke / events (16 个通道)"| Cmds
  Entry --> State
  Cmds --> WS & Proj & FS & Git & Tools
  WS --> Data
  FS --> FS_OS & Data
  Git --> SysGit
  SysGit --> Cred
```

前端静态资源由 Vite 编译到 `dist/`，并由 Tauri 2 直接嵌入 `hammer.exe` 可执行文件内。运行时无需 Node.js 进程或独立的静态资源目录。

---

## 3. 仓库目录结构

```text
hammer/
├─ .github/workflows/
│  ├─ ci.yml                   # Windows CI: typecheck, lint, vitest, vite build, rustfmt, clippy, cargo test
│  └─ release.yml              # 签名的 Windows NSIS 发布流水线 (tauri-action)
├─ docs/
│  ├─ architecture.md          # 英文版架构设计文档
│  └─ architecture.zh-CN.md    # 本文档（中文版）
├─ AGENTS.md                   # 开发者与 AI 编程助手的工程约束
├─ src/
│  ├─ main.tsx                 # SPA 入口 (?view=main | ?view=diff 路由)
│  ├─ components/              # AppUpdateSection, ContextMenu, ErrorBoundary, NotificationCenter, PromptDialog
│  ├─ features/
│  │  ├─ change-tree/          # 提交变更树分组与单子目录压缩纯逻辑
│  │  ├─ format/               # Prettier / JSONC / XML / 压缩 / 语法校验 / 内容嗅探
│  │  └─ language/             # 扩展名与文件名 -> 语言 / Monaco ID / formatKind 映射
│  ├─ i18n/                    # i18next 初始化 + zh-CN.ts
│  ├─ ipc/                     # types.ts + client.ts (113 个 invoke, 16 个事件监听器)
│  ├─ keymap/                  # Windows 快捷键定义与匹配器
│  ├─ stores/
│  │  ├─ appConfigStore.ts     # 全局设置、GitEnv、提交历史、状态栏提示
│  │  ├─ dirtyRegistry.ts      # 侧栏未保存标记全局快速索引表
│  │  ├─ looseFileStore.ts     # 独立文件与临时草稿会话
│  │  ├─ notifications.ts      # Toast 队列与持久化通知中心
│  │  ├─ projectStoreFactory.ts# 单项目 Zustand vanilla store 工厂（随 LRU 创建/销毁）
│  │  └─ workspaceStore.ts     # 侧栏条目、当前 EntryRef、全局弹窗、computeGitAvailable()
│  ├─ theme/                   # darcula.css (默认浅色 + 深色变量), monacoTheme.ts, themeUtils.ts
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
   ├─ tauri.conf.json          # 窗口配置、CSP、asset 协议、NSIS 配置、更新器公钥与地址
   ├─ capabilities/default.json# Tauri 2 权限白名单
   ├─ windows/hooks.nsh        # NSIS 安装后（资源管理器菜单 + Git 检测）与卸载清理钩子
   └─ src/
      ├─ main.rs               # 启动 Tauri 前调用 maybe_run_git_editor_mode()
      ├─ lib.rs                # 数据目录解析、插件注册、窗口事件、IPC 命令注册
      ├─ error.rs              # AppError { code, message, detail } 与 AppResult<T>
      ├─ state.rs              # AppState 定义与按 git_dir 共享的锁表
      ├─ gitenv.rs             # Git 探测、Windows 注册表 PATH 刷新、版本校验
      ├─ logging.rs            # 按天滚动文件日志（保留 7 天）+ panic 回溯钩子
      ├─ platform.rs           # OS 抽象：CREATE_NO_WINDOW、隐藏文件、外部终端、资源管理器定位
      ├─ settings.rs           # AppSettings (version 3) 与提交历史（最多 50 条）
      ├─ commands/             # workspace.rs (22), project.rs (5), fs.rs (14), format.rs (2), search.rs (3), settings.rs (2), git.rs (65)
      ├─ workspace/            # registry.rs, loader.rs, route.rs, loose.rs
      ├─ project/              # context.rs, kind.rs, ui_state.rs
      ├─ window/               # mod.rs (单实例 CLI 路由), state.rs (窗口位置尺寸持久化)
      ├─ fs/                   # tree.rs, io.rs, encoding.rs, kind.rs, watch.rs, drafts.rs
      ├─ git/                  # runner.rs, status.rs, init.rs, commit.rs, partial.rs, branch.rs,
      │                        # remote.rs, log.rs, ops.rs, stash.rs, history.rs
      ├─ diff/                 # mod.rs (imara-diff Histogram hunks、词级区间、行标记)
      ├─ format/               # mod.rs (taplo TOML), editorconfig.rs
      └─ search/               # mod.rs (ignore WalkBuilder + grep-searcher + grep-regex)
```

---

## 4. 核心运行时概念

### 4.1 标识符与统一作用域
- **`ProjectId` / `FileId`**：规范化路径（`dunce::canonicalize`，Windows 下转小写）的 SHA-256 哈希前 16 位十六进制字符。失效/移动后的条目在重新定位时保留原有 ID。临时草稿文件使用 `temp-<12 位十六进制 uuid>`。
- **`EntryRef`**：`Project(String) | File(String)` —— 标识当前激活的侧栏条目。
- **`Scope`**：`Project(String) | File(String)` —— 供共享文件/格式化命令使用（`fs_read_file`、`fs_read_bytes`、`fs_write_file`、`fs_draft_*`、`fs_reveal`、`fs_open_default`、`fs_abs_path`、`format_resolve_indent`）。

### 4.2 工作区注册表与 LRU 项目生命周期
- **`WorkspaceRegistry`**（`src-tauri/src/workspace/registry.rs`）维护项目列表、独立/临时文件列表、当前激活条目、侧栏宽度（`200..=480`）、分组折叠状态，以及侧栏缓存的 Git 摘要信息（`cachedBranch`、`cachedAhead`、`cachedBehind`、`cachedChanges`），并持久化到 `workspaces.json`。
- **`AppState.projects`**（`DashMap<String, Arc<ProjectContext>>`）**仅保留当前已加载的项目**。
- **`workspace::loader::ensure_project_loaded`**：
  1. 识别项目类型（`git` 或 `folder`）并计算路径坐标。
  2. 获取按规范化 `git_dir` 共享的写互斥锁（`AppState.git_locks`），确保指向同一仓库的多个项目串行执行 Git 写操作。
  3. 在后台扫描模块标记文件（最大深度 8，跳过 `.git`、`node_modules`、`target`）。
  4. 启动递归文件系统监听器并触发初始异步 `git status` 刷新。
  5. 当已加载项目数超过 `max_loaded_projects`（默认 `4`，限制范围 `1..=20`）时，按 LRU 淘汰最久未使用的项目，但**绝不淘汰**当前激活项目、含未保存文件的项目或存在进行中 Git 任务的项目。

### 4.3 项目类型识别与路径坐标
由 `src-tauri/src/project/kind.rs` 负责：
- 若 `GitEnv.available == false`，所有项目均视为 `ProjectKind::Folder`。
- 否则调用 `git -C <root> rev-parse --show-toplevel --absolute-git-dir` 进行分类（天然支持 worktree 与 submodule）。
- 每个项目维护两组根路径：
  - `root`：用户打开的目录（ProjectTree 起点与搜索范围）。
  - `access_root`：Git 项目为 `repo_root`，普通文件夹为 `root`。安全边界校验以及**所有项目 IPC 的 `relPath` 均以 `/` 分隔并相对于 `access_root`**。
  - `view_prefix`：`root` 相对 `access_root` 的路径（打开仓库子目录时非空）。提交面板会将 `view_prefix` 之外的改动归入独立节点，并默认取消勾选以防误提。

### 4.4 打开路径路由与外部文件
`src-tauri/src/workspace/route.rs` 按以下顺序处理 CLI 参数、系统拖拽与文件/目录选择结果：
1. 路径不存在 → `External { reason: "notFound" }`。
2. 目录 → 添加或聚焦到 `projects` 分组。
3. 文件位于侧栏某个未失效项目内（最长根路径匹配）→ 加载所属项目并作为标签页打开（`ProjectFile`）。
4. 扩展名命中专用外部类型（`OFFICE_EXTERNAL_EXTS`：Office、PDF、设计稿、压缩包、音视频）→ `External { reason: "office" }`，加入内存集合 `allowed_external_opens` 供用户确认后调用系统默认程序打开。可执行文件扩展名（`EXECUTABLE_EXTS`）**被明确阻止**。
5. 其余文件 → 添加或聚焦到 `files` 分组作为独立文件（`LooseFile`）。

一次传入多个路径时，最后一个有效条目成为当前激活项。单实例重复启动时通过 `tauri-plugin-single-instance` 转发参数，并发送 `workspace://activate` 聚焦 `main` 窗口。

### 4.5 Git 环境检测
`src-tauri/src/gitenv.rs` 在启动时异步检测 Git（不阻塞界面），并在设置变更或窗口重新聚焦且当前缺失 Git 时重新检测（节流间隔 10s）：
1. 用户配置的 `settings.gitPath`
2. 进程环境变量 `PATH`
3. 刷新后的 Windows 注册表 `HKLM\...\Environment\Path` 与 `HKCU\Environment\Path`（可发现 Hammer 运行期间新安装的 Git）
4. Windows 注册表 `GitForWindows\InstallPath`（`HKLM`、`HKCU`、`WOW6432Node`）
5. 常见系统安装目录

通过 `git --version` 探测（2s 超时，`CREATE_NO_WINDOW`）。版本低于 Git **2.26** 时标记 `tooOld = true`。执行 `git init` 时，Git `>= 2.28` 使用 `-b <branch>`，而 `2.26–2.27` 自动回退为 `git init` + `git symbolic-ref HEAD refs/heads/<branch>`。

---

## 5. 后端架构 (`src-tauri/src/`)

### 5.1 统一 Git 执行器与 `--git-editor` 自调用
`src-tauri/src/git/runner.rs` 集中封装所有 Git 调用：
- 使用 `tokio::process::Command` 以参数数组形式拉起进程（严禁拼接 shell 字符串）。
- 在 Windows 下强制设置 `CREATE_NO_WINDOW`（`0x0800_0000`）。
- 固定附加 `-c core.quotepath=false -c color.ui=never --no-pager` 与 `GIT_TERMINAL_PROMPT=0`。
- 支持 `read_only`（`GIT_OPTIONAL_LOCKS=0`）、`force_c_locale`（`LC_ALL=C`）、`stdin` 管道、超时控制（默认 120s，并开启 `kill_on_drop(true)` 防止超时子进程残留）以及可选的控制台日志事件（stdout/stderr 各截断 4,000 字符）。
- 耗时远程操作（`fetch`、`push`、`update`、`pull`、`clone`）走 `run_git_streaming`，同时按 `\r` 与 `\n` 切分 stderr 推送 `git://progress` 事件，并支持通过 `oneshot` 信号取消（`clone` 任务由 `AppState.clone_tasks` 全局追踪，支持 `git_clone_cancel` 及退出时清理）。

交互式 rebase、reword、drop 与 fixup/squash 期间，Hammer 将自身设为 `GIT_SEQUENCE_EDITOR` / `GIT_EDITOR`。`main.rs` 在初始化 Tauri 与单实例之前调用 `maybe_run_git_editor_mode()` 拦截以下三种无头模式：
- `--git-editor-noop <target>`
- `--git-editor <source> <target>`
- `--git-editor-queue <queue_dir> <target>`

### 5.2 Git 领域模块
| 模块 | 职责 |
|---|---|
| `status.rs` | 解析 `git status --porcelain=v2 -z --branch --untracked-files=all --ignored=no`，识别进行中操作状态（`MERGE_HEAD`、`rebase-merge`/`rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`），计算目录级状态，经由 `status_refresh_lock` 串行刷新并更新侧栏缓存。 |
| `commit.rs` | 通过从 `HEAD` 初始化的隔离临时 `GIT_INDEX_FILE` 实现无暂存区勾选提交，支持 Amend（包括取消勾选上次提交中的文件）与 `--pathspec-from-file` NUL 文件列表。提交完成后**仅**对已提交路径执行 `git reset -q HEAD --pathspec-file-nul ...`，保证未勾选及外部已暂存文件不受影响。同时负责回滚（未跟踪文件移至回收站）、`git add` 与追加 `.gitignore`。 |
| `partial.rs` | 代码块与行级部分提交：基于 `diff::compute_diff` 从 HEAD 与所选增删行重建精确文件内容，保留原编码/BOM/换行符，经 `git hash-object -w --stdin` 写入对象库，再通过 `git update-index --cacheinfo` 写入临时索引。 |
| `branch.rs` | 通过 `for-each-ref` 列出引用、计算 ahead/behind、Smart Checkout（自动 stash/pop）、`check-ref-format` 校验、创建/重命名/删除/按 SHA 恢复、合并、变基、检出并变基、引用对比、标签与远程管理。 |
| `remote.rs` | Push 预览（待推送提交与文件）、流式 `fetch`/`push`（`--force-with-lease`、`-u`、`--tags`、non-FF 识别）/`update`（围绕 merge 或 rebase 自动 stash/pop）/`pull`/`clone`，以及任务取消。 |
| `log.rs` | 执行 `git log --date-order -n 50001 -z`（最多展示 50,000 条并标记 `truncated`，用 `rev-list --max-count=50000 HEAD` 高亮当前分支），在 Rust 侧执行 O(N × active_lanes) 的 8 色分支泳道图算法，缓存至 `ProjectContext.log_cache` 并向 Canvas 界面提供分页窗口。同时处理 cherry-pick、revert、reset、undo commit、编辑提交信息、drop 与 fixup/squash。 |
| `ops.rs` | 进行中操作控制（`continue`/`skip`/`abort`）、冲突列表、`:1:`/`:2:`/`:3:` 三方版本读取、采纳/解决冲突（`git add`），以及交互式 rebase 计划读取与执行。 |
| `stash.rs` | Stash 列表、文件详情、push、apply、pop、drop 与基于 stash 创建分支。 |
| `history.rs` | `git blame --porcelain -w`、文件历史（`--follow`）、目录/路径历史，以及从历史版本恢复文件。 |
| `init.rs` | 查询 `init.defaultBranch`（默认回退 `main`）、校验分支名、执行 `git init`（含 `< 2.28` 回退）并触发 `recheck_project_kind`。 |

### 5.3 Diff、文件系统、编码、草稿、搜索与格式化
- **Diff（`diff/mod.rs`）**：基于 `imara-diff`（`Algorithm::Histogram`），支持空白忽略模式（`none`、`trim`、`all`、`allAndBlankLines`）、词级行内高亮区间（单侧 `<= 200` 行的 hunk）以及编辑器槽位 `LineMarker` 计算。
- **文件系统（`fs/tree.rs`、`fs/io.rs`、`fs/kind.rs`）**：懒加载目录列表（展示隐藏与 `.gitignore` 忽略项，仅隐藏 `.git`），基于 `ignore` crate 计算 gitignore 链匹配，通过 `trash` 删除到回收站，写入时基于 `expected_mtime_ms`（容差 1500 ms）执行乐观冲突检测，并识别文件类型（`image`、前 8 KB 含 NUL 且排除 UTF-16 BOM 的 `binary`、> 20 MB 且首块 256 KB 的 `large`、`text`）。
- **编码（`fs/encoding.rs`）**：识别顺序为 `BOM`（UTF-8 / UTF-16LE / UTF-16BE）→ 合法 UTF-8（完整缓冲或前 64 KB 前缀）→ 带 `"cn"` 提示的 `chardetng`（如 GBK）。写回时保留原编码/BOM/换行符，若出现无法表示字符则返回 `ENCODING_LOSS`。
- **草稿（`fs/drafts.rs`）**：以原子方式写入 `<data_dir>/drafts/projects/<pid>/<sha256-16>.json` 与 `<data_dir>/drafts/files/<sha256-16>.json`（明文 JSON，保存或移除对应项目/文件时自动清理）。若写入失败会确保删除临时 `.tmp.*` 文件。
- **监听器（`fs/watch.rs`、`workspace/loose.rs`）**：基于 `notify` + `notify-debouncer-full`（300 ms 防抖）。已加载项目递归监听 `root`（子目录或 worktree 仓库额外监听外部 `git_dir` 与 `refs/`），过滤 `.git/objects`、`.git/logs`、`*.lock` 及高频变更目录（`node_modules`、`target`、`dist`、`build`、`.next`、`.nuxt`、`__pycache__`、`.venv`、`.turbo`、`.cache`），并将监听器触发的 `git status` 刷新节流至最小 500 ms 间隔。独立文件共享同一个按唯一父目录去重的非递归监听器。
- **搜索（`search/mod.rs`）**：模糊文件名查找（`WalkBuilder`，遍历上限 150,000 个文件）与流式全文搜索（`grep-searcher` + `grep-regex`，遍历上限 150,000 个文件，跳过 > 10 MB 文件，每 50 条批量推送，默认上限 2,000 / 硬上限 10,000），范围限定在 `ctx.root` 内。
- **格式化（`format/mod.rs`、`format/editorconfig.rs`）**：Rust 侧通过 `taplo` 处理 TOML 格式化（保留注释并返回结构化语法错误位置），以及向上查找至 `access_root` 或 `root = true` 的 `.editorconfig` 解析。

---

## 6. 前端架构 (`src/`)

### 6.1 状态管理
- **`workspaceStore`**：维护全局侧栏条目、当前 `EntryRef`、手风琴展开的项目 ID、跨项目/独立文件的全局标签切换与关闭、全局弹窗，以及作为 Git 显隐唯一真源的 `computeGitAvailable()`。
- **`globalTabsStore`**：维护跨所有项目（文件与 Diff）及独立/临时文件的统一顶部标签页顺序，在 `EditorTabsBar` 中同栏展示，支持同名消歧与 `localStorage` 文件标签持久化。
- **`projectStoreFactory`**：基于 `zustand/vanilla` 维护 `Map<ProjectId, StoreApi<ProjectInstanceState>>`。每个已加载项目拥有完全隔离的标签页、文件树状态、Git 状态、提交面板勾选与部分 hunk 状态、控制台环形缓冲（上限 300 条）、底部面板尺寸及弹窗状态。项目卸载时销毁对应 store 并释放其 Monaco model。
- **`looseFileStore`**：管理独立文件与临时草稿的会话、草稿同步、外部冲突及 UI 状态持久化。
- **`appConfigStore`**：保存 `AppSettings`、`GitEnv`、提交历史、状态栏临时消息，以及 Git 缺失/过旧提示状态。
- **`dirtyRegistry`**：跨项目与独立文件维护未保存标记索引，驱动侧栏 `●` 状态点快速渲染。
- **`notifications`**：管理临时 Toast 气泡（错误常驻）与通知中心历史记录。

### 6.2 单实例 Monaco 与多视图查看器
- `MainWindow` 仅挂载**一个** `CodeEditorPane` 实例，通过 `monacoModels.ts`（`hammer://project/<pid>/<relPath>` 与 `hammer://loose/<fid>/<name>`）切换 `ITextModel` 与保存的视图状态。
- 非文本文件渲染专用查看器（`ImageViewer`、`BinaryHexViewer`、`LargeFileViewer`）。
- Markdown 默认打开预览模式，采用 `markdown-it`、`markdown-it-task-lists`、`highlight.js`、`mermaid`（`securityLevel: "strict"`）、可折叠 YAML Frontmatter 解析、本地相对路径图片转 Tauri asset URL，并经 `DOMPurify.sanitize` 安全清洗。
- `IdeaDiffViewer` 挂载双 Monaco 编辑器及同步 SVG 覆盖层，绘制弯曲梯形色带、`>>` 回滚箭头、词级高亮装饰、右侧可编辑窗格以及可选单栏折叠视图，并在 `StandaloneDiffWindow`（`index.html?view=diff&...`）中复用。

### 6.3 保存与草稿策略
- **Git 项目**：`updateTabText` 防抖 450 ms 后自动保存到磁盘，确保 Git 状态、Diff 预览与行号标记实时更新；窗口 `blur` 与关闭时立即刷新待落盘内容。
- **普通文件夹与独立文件**：编辑绝不自动覆盖磁盘原文件，防抖 250 ms 后通过 `fs_draft_save` 持久化到 `<data_dir>/drafts/`，下次打开自动恢复；仅显式保存（`Ctrl+S` / `Ctrl+Shift+S`）才写入磁盘。
- **退出流程**：`onCloseRequested` 触发 Git 仓库自动保存落盘与普通/独立文件草稿落盘；仅当存在 Git 文件自动保存失败（如编码丢失或外部冲突）时才弹出 `ExitConfirmDialog`。

### 6.4 格式化与内容嗅探
- 前端（`src/features/format/index.ts`）通过 `JSON.stringify` 格式化纯 JSON（保持与主流展开风格一致），通过 Prettier 格式化 JSONC/JSON5、YAML、XML（`@prettier/plugin-xml`）、Markdown、HTML、CSS/SCSS/LESS 与 JS/TS/JSX/TSX；TOML 委托 Rust 侧 `format_toml` 执行。
- 格式化前执行语法校验（JSON/JSONC 用 `jsonc-parser`，XML 用 `DOMParser`，TOML 用 `taplo`）。
- `detectUnformatted()` 检测压缩单行 JSON/XML 文件（< 10 MB 且行数 `<= 3`、最长行 > 500 字符，或平均行长 > 300 字符）。
- `sniffContentFormat()` 在 `.txt`、`.log` 或无扩展名文件中嗅探 JSON/XML 内容，仅点亮浮动格式化按钮而不自动更改语法高亮。

### 6.5 主题、快捷键与国际化
- `src/theme/darcula.css` 中的 CSS 自定义属性同时驱动**浅色（默认）**与**深色**主题，在 `localStorage` 中缓存以消除启动闪烁，并与 Monaco 及 Mermaid 保持同步。
- `src/keymap/registry.ts` 定义 Windows 快捷键映射及受 `computeGitAvailable()` 门控的 `GIT_ONLY_COMMANDS`。
- `src/i18n/index.ts` 初始化 `i18next`，当前内置简体中文（`zh-CN.ts`）。

---

## 7. IPC 契约概要

Hammer 暴露 **113 个 Tauri 命令**（在 `src/ipc/types.ts` 与 `src/ipc/client.ts` 中显式镜像）以及 **16 个后端 → 前端事件**。

### 命令分组
| 命令模块 | 数量 | 范围 / 示例 |
|---|---|---|
| `commands/workspace.rs` | 22 | 工作区增删查、路由、文件选择器、临时文件、排序、重定位、独立文件 UI、`gitenv_*`、`window_open_diff` |
| `commands/project.rs` | 5 | `project_info`、`project_set_dirty`、`project_open_repo_root`、`project_ui_load/save` |
| `commands/fs.rs` | 14 | `fs_list_dir`、`fs_read_file`、`fs_read_bytes`、`fs_write_file`、`fs_draft_*`、增删改、定位、默认程序打开、终端、`fs_abs_path` |
| `commands/format.rs` | 2 | `format_toml`、`format_resolve_indent` |
| `commands/search.rs` | 3 | `search_project_files`、`search_text`、`search_cancel` |
| `commands/settings.rs` | 2 | `settings_get`、`settings_update` |
| `commands/git.rs` | 65 | 初始化、状态、内容、Diff、行标记、提交、Amend、回滚、分支、标签、远程、push/pull/fetch/update/clone/clone_cancel、日志、cherry-pick/revert/reset/undo/edit/drop/fixup、冲突、三栏合并、交互式 rebase、stash、blame、历史 |

### 后端 → 前端事件（发送至 `main`）
`workspace://changed`、`workspace://activate`、`workspace://open-results`、`project://kind-changed`、`project://unloaded`、`loose://changed`、`gitenv://changed`、`fs://changed`、`git://status-changed`、`git://refs-changed`、`git://console`、`git://progress`、`git://task-done`、`git://clone-done`、`search://result`、`settings://changed`。

```mermaid
sequenceDiagram
  participant User as 用户
  participant FE as React (MainWindow / Store)
  participant BE as Rust (commands + git/runner)
  participant Git as git CLI

  User->>FE: 点击提交（已勾选文件 + 提交信息）
  FE->>BE: invoke("git_commit", { projectId, req })
  BE->>BE: 获取按 git_dir 共享的 Mutex
  BE->>Git: read-tree HEAD (临时 GIT_INDEX_FILE)
  BE->>Git: add / update-index / hash-object (临时索引)
  BE->>Git: commit -F COMMIT_MSG (正常触发 hooks)
  BE->>Git: reset -q HEAD --pathspec-file-nul (真实索引)
  BE-->>FE: CommitResult { sha, subject, fileCount }
  BE-->>FE: emit git://console, git://status-changed, git://refs-changed
```

---

## 8. 数据持久化与便携模式

`src-tauri/src/lib.rs` 中的 `resolve_data_dir()` 按以下优先级解析存储路径：
1. 环境变量 `HAMMER_DATA_DIR`（若设置且非空）。
2. 若 `<exe_dir>/data` 目录已存在则使用该目录（便携模式）。
3. 操作系统配置目录（`dirs::config_dir()/com.hammer.app`，Windows 下为 `%APPDATA%\com.hammer.app`）。

| 文件 / 目录 | 内容 |
|---|---|
| `settings.json` | 全局 `AppSettings`（`version: 3`：主题、字体、缩进、自动换行、Git 路径、更新方式、`maxLoadedProjects`、横幅开关、`autoFetchMinutes`）。 |
| `workspaces.json` | `WorkspaceState`（`version: 1`：有序项目与独立/临时文件列表、当前条目、侧栏宽度、分组折叠状态、缓存的 Git 摘要）。 |
| `window-state.json` | 主窗口位置、尺寸与最大化状态（移动/缩放防抖 400 ms，退出时立即落盘）。 |
| `projects/<ProjectId>/ui.json` | 单项目标签页、激活标签、树展开状态、分组方式、面板高度、提交草稿、收藏/最近分支、最近文件、Markdown 模式、语言/编码覆写（移除项目时删除）。 |
| `files/<FileId>.json` | 单独立文件光标、滚动位置、Markdown 模式、语言/编码覆写（移除文件时删除）。 |
| `drafts/projects/<pid>/*.json`, `drafts/files/*.json` | 普通文件夹、独立文件与临时草稿的原子明文未保存草稿（保存或移除时清理）。 |
| `commit-messages.json` | 全局最近 50 条提交信息历史。 |
| `logs/hammer-YYYY-MM-DD[.N].log` | 按天滚动的运行日志与 panic 回溯（启动与跨日时清理，保留 7 天，单文件 10 MB，单日最多 5 个分片，总上限 50 MB）。 |

---

## 9. 安全模型

- **权限（Capabilities）**：`src-tauri/capabilities/default.json` 仅授予窗口控制、事件、对话框、外部打开器、剪贴板文本读写、更新器与进程重启权限。
- **CSP**：`default-src 'self' ipc: http://ipc.localhost; img-src 'self' asset: http://asset.localhost data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-eval'; font-src 'self' data:; worker-src 'self' blob:;`。
- **路径边界与 Asset 作用域**：`tauri.conf.json` 中 `assetProtocol.scope` 初始为空（`[]`）；运行期仅对已加载项目的 `access_root` 与已注册独立文件的父目录动态调用 `asset_protocol_scope().allow_directory(...)`。所有项目文件访问经 `resolve_path_within` + `dunce::canonicalize` 校验必须在 `access_root` 内。独立文件访问严格限定于已注册 `FileId` 及用于相对路径 Markdown 资源的直接父目录。
- **外部启动防护**：`workspace_open_external` 仅允许打开路由过程中注册且严格匹配 `OFFICE_EXTERNAL_EXTS` 的路径，明确拒绝 `EXECUTABLE_EXTS`。
- **内容清洗**：Markdown HTML 与 Mermaid SVG 均经 `DOMPurify` 清洗；Mermaid 固定以 `securityLevel: "strict"` 运行。
- **凭证与网络**：不存储任何密钥/密码；HTTPS/SSH 认证委托给 GCM / `ssh-agent`。更新器使用内置 minisign 公钥验签，且仅在用户手动触发时访问 GitHub Releases。

---

## 10. 打包与 CI/CD

- **CI（`.github/workflows/ci.yml`）**：运行在 `windows-latest`（Node 24 + stable Rust + `rustfmt` + `clippy`），执行 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 与 `cargo test`。
- **Release（`.github/workflows/release.yml`）**：在发布 GitHub Release 时触发，通过 `tauri-apps/tauri-action@v0` 构建签名的 NSIS 安装包与更新产物。
- **NSIS 钩子（`src-tauri/windows/hooks.nsh`）**：
  - `NSIS_HOOK_POSTINSTALL`：在 `HKCU\Software\Classes\{*,Directory,Directory\Background}\shell\OpenWithHammer` 下注册「用 Hammer 打开」右键菜单；检查 Git（`PATH`、注册表、常见目录），缺失时询问是否打开下载页面（`/S` 静默安装跳过）。
  - `NSIS_HOOK_POSTUNINSTALL`：清理全部已注册的资源管理器右键菜单键。

---

## 11. 关键设计决策

| 决策 | 原因 |
|---|---|
| 通过系统 `git` CLI 执行 Git 写操作 | 无需重写 Git 内部实现即可完整兼容用户 Git 配置、hooks、GPG 签名、凭证管理器、worktree 与 submodule。 |
| 隔离临时 `GIT_INDEX_FILE` 实现提交 | 即使外部已暂存文件或 hook 失败，仍能严格保障勾选提交与部分提交语义。 |
| 手写 IPC 镜像（`src/ipc/types.ts` + `client.ts`） | 避免强耦合不稳定的自动生成宏，同时维持与 Rust 结构体严格的 camelCase 一致性。 |
| 单实例 Monaco + URI 隔离模型 | 降低跨工程切换时的内存占用，同时完整保留撤销栈与视图状态。 |
| 纯 JSON 使用展开式 `JSON.stringify` 格式化 | 符合开发者对展开式 JSON 格式化的预期（Prettier 会将短 JSON 折叠到单行）；JSONC/YAML/XML 继续使用 Prettier，TOML 使用 Rust `taplo`。 |
| Git 自动保存 vs 普通/独立文件草稿 | 仓库内保持 Git 状态与 Diff 实时刷新，同时防止误覆盖独立文件与普通文件夹原文件。 |
| 默认浅色主题 + 深色切换 | 兼顾常规阅读舒适度，并保持 UI、编辑器、Diff 与 Mermaid 的双主题联动。 |
| 在 Rust 侧计算分支泳道图 | 配合分页窗口与 Canvas 渲染，确保大量提交滚动流畅。 |
