<div align="center">

# Hammer

**面向 AI 时代的跨工程、轻量级、可视化 Git 管理与简易预览查看工具**

基于 **Tauri 2 + Rust + React + TypeScript + Monaco Editor** 构建

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-orange?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6?logo=windows&logoColor=white)](#安装与使用)
[![CI](https://github.com/forever-funny/hammer/actions/workflows/ci.yml/badge.svg)](https://github.com/forever-funny/hammer/actions/workflows/ci.yml)

**简体中文** | [English](README.en.md)

</div>

---

## 为什么需要 Hammer？

在 AI 编程时代，开发者经常需要同时在多个代码仓库、子目录、配置文件和文档之间切换，审查 AI 工具（如 Cursor、Claude Code、Antigravity 等）生成的改动、筛选需要提交的内容、查看分支演进图谱，或快速预览一个 JSON / YAML / Markdown / 日志文件。

仅仅为了这些高频操作就为每个工程启动完整的重型 IDE，既慢又占内存，窗口管理也十分繁琐。

**Hammer** 专注于做好一件事：**在一个轻量级单窗口中，把跨工程管理、可视化 Git 操作与简易文件预览查看结合起来**：

- **跨工程统一工作区**：同时管理多个 Git 仓库、普通文件夹、独立零散文件与临时草稿，切换零负担。
- **轻量极速**：基于 Tauri 2 + Rust，前端资源直接嵌入单一可执行文件，冷启动快、内存占用低，且绝不向用户工程目录写入配置文件。
- **可视化 Git 管理**：无需在终端里反复执行繁琐命令，直接勾选文件/代码块/单行提交，配以双栏曲线 Diff、分支泳道图与三栏冲突合并工具。
- **简易预览与查看**：开箱即用支持 Markdown（含 Mermaid）、图片、二进制十六进制、>20 MB 超大文件分块查看、多编码自动识别与一键格式化。
- **Git 非强制依赖 & 纯本地隐私**：没有安装 Git 也能正常浏览预览本地目录与文件；零遥测、无账号、无云同步、不保存密码。

---

## 核心特色

- **跨工程单窗口 + 手风琴式侧栏**：在一个主窗口中统一管理 Git 仓库、普通文件夹、独立文件和临时草稿文件；同一时间仅展开当前工程文件树，超出上限（默认 4 个）的未修改工程自动按 LRU 卸载释放资源。
- **面向 AI 协作的安全勾选提交**：提交底层采用隔离的临时 `GIT_INDEX_FILE`，严格只提交勾选的文件、代码块或单行——即使外部终端或 AI 工具提前 `git add` 了其他文件，也绝不会误提。
- **可视化双栏 Diff 与实时编辑**：双 Monaco 实例 + 中间 SVG 曲线色带 + 词级高亮 + `>>` 单块回滚箭头 + 右侧实时编辑；支持单栏折叠视图、独立 Diff 窗口、图片并排对比及与剪贴板对比。
- **简易多视图预览与智能格式化**：内置 Markdown 实时预览（GFM、Mermaid 图表、YAML Frontmatter、本地相对路径图片）、图片预览、二进制只读十六进制视图、>20 MB 超大文件分块只读查看、UTF-8/GBK/UTF-16 编码自动识别，以及读取 `.editorconfig` 的一键格式化。
- **零侵入 & 便携模式**：所有数据均存储在系统配置目录或便携模式 `<exe>/data/`（可通过 `HAMMER_DATA_DIR` 自定义）中。

---

## 功能一览

### 1. 跨工程工作区与独立文件
- **手风琴式侧栏**：分「项目」「文件」两组，支持组内拖拽排序、失效路径置灰与重新定位、`Ctrl+Alt+]` / `Ctrl+Alt+[` 循环切换。
- **智能目录识别**：
  - **普通文件夹**自动隐藏全部 Git 界面，仅保留「初始化 Git 仓库…」（兼容 Git 2.26+，包括 `< 2.28` 无 `init -b` 参数的回退）。
  - **Git 仓库子目录**统一按仓库根坐标工作，顶部提示「改为打开仓库根目录」，并将「项目目录之外」的改动默认取消勾选防止误提。
- **独立文件与临时草稿**：支持通过 `Ctrl+O`、拖拽或命令行 `hammer <路径>` 打开零散文件，也可随时新建无磁盘路径的临时草稿标签。Office / PDF / 压缩包 / 音视频文件引导使用系统默认程序打开（严禁自动运行可执行文件）。
- **单实例 & 资源管理器右键**：重复启动 `hammer.exe <路径>` 自动路由并聚焦已有主窗口；NSIS 安装包自动注册「用 Hammer 打开」右键菜单，卸载时自动清理。
- **本地 Git 环境检测**：依次检查用户配置路径、进程 `PATH`、刷新后的 Windows 注册表 `PATH`、`GitForWindows` 注册表及常见安装目录；缺失时降级为普通文件夹并支持窗口重获焦点自动重试检测。

### 2. 文件浏览、简易预览、编辑与搜索
- **完整工程文件树**：展示所有文件（含隐藏文件与 `.gitignore` 忽略文件，仅隐藏 `.git`），懒加载 + 虚拟滚动、按 Git 状态着色，支持新建/重命名/移至回收站/复制路径/资源管理器定位/外部终端/自动定位当前文件（`Alt+F1`）。
- **单实例 Monaco 编辑器**：全局复用单个 Monaco 实例，通过 `hammer://project/...` 与 `hammer://loose/...` URI 隔离各工程模型，支持工程级标签隔离、编码自动识别（BOM → UTF-8 → `chardetng` GBK/UTF-16）、CRLF/LF 切换、外部修改重载或冲突提醒、行号旁改动标记、Git Blame 与最近文件（`Ctrl+E`）。
- **差异化保存与草稿策略**：
  - **Git 仓库工程**：编辑后短暂防抖（450 ms）自动落盘，使 Git 状态与 Diff 实时刷新。
  - **普通文件夹与独立文件**：默认不静默覆盖磁盘原文件，未保存内容自动持久化为本地草稿，按 `Ctrl+S` 才写入磁盘。
- **多视图简易预览**：
  - **Markdown**：仅源码 / 分屏 / 仅预览（默认仅预览），支持 GFM 表格、任务列表、`highlight.js` 代码高亮、主题自适应 Mermaid 图表、可折叠 YAML Frontmatter、相对路径本地图片及 `DOMPurify` 安全清洗。
  - **图片预览**（SVG 可切换源码）、**二进制十六进制只读视图**、**>20 MB 超大文件分块只读查看**。
- **一键格式化（`Ctrl+Alt+L`）**：支持 JSON、JSONC、YAML、TOML（Rust `taplo`）、XML、Markdown、HTML、CSS/SCSS/LESS、JS/TS/JSX/TSX，保留注释（JSONC/YAML/TOML/XML），读取 `.editorconfig` 缩进，提供未格式化单行提示条、`.txt`/`.log`/无扩展名内容嗅探、语法错误定位、JSON/XML 压缩与单步 `Ctrl+Z` 撤销。
- **快速查找**：按文件名模糊查找（`Ctrl+Shift+N`）与流式全文正则搜索（`Ctrl+Shift+F`，基于 `ignore` + `grep-searcher` + `grep-regex`）。

### 3. 可视化 Git 管理
- **提交面板（`Ctrl+K` / `Alt+0`）**：支持目录 / 模块可叠加分组与单子目录自动压缩、三态复选框、Amend 修正提交（含取消勾选上次提交文件）、提交信息历史（最近 50 条）、Rollback 回滚、Stash 储藏管理，以及按块 / 按行**部分提交**。
- **差异对比器**：双栏（双 Monaco + SVG 曲线色带）与单栏视图、忽略空白选项、词/行/无高亮级别、滚动同步、`F7`/`Shift+F7` 跨文件跳转、独立 Diff 窗口、图片并排对比、与剪贴板对比。
- **分支、标签与远程管理**：可搜索分支弹窗（收藏 ★ 与最近分支）、Smart Checkout（自动 stash → checkout → unstash）、`check-ref-format` 分支名校验、重命名、删除后一键恢复、合并/变基/对比、标签与 Remote 增删改。
- **Git Log（`Alt+9`）与文件历史**：Canvas 8 色分支泳道图 + 虚拟滚动分页，支持文本/正则/分支/作者/时间/路径组合过滤、哈希/引用定位、提交详情改动树、Cherry-Pick、Revert、Reset、Undo Commit、编辑提交信息、Fixup/Squash、Drop 与跟踪重命名的文件历史（`git log --follow`）。
- **冲突解决与高级操作**：进行中操作横幅（继续 / 跳过 / 中止）、冲突列表对话框、**三栏合并工具**（Yours / Result / Theirs + 魔法棒自动应用无冲突改动）、拖拽排序的**交互式 Rebase** 及 **Git Blame** 行内追溯。
- **远程同步与排障**：Push 预览（`--force-with-lease`、新分支 `-u`、被拒引导先 Update 再推）、Update Project（Merge / Rebase + 自动 stash）、Pull、Fetch、可选定时自动 Fetch、克隆仓库（Clone）、状态栏进度与取消、VCS 快捷弹窗（`` Alt+` ``）、Git 控制台与按天滚动的本地运行日志。

### 4. 主题与更新
- **双套主题**：**浅色（默认）** 与 **深色**，全界面、Monaco、Diff 色带、代码高亮与 Mermaid 联动切换。
- **手动应用更新**：仅在设置中主动点击「检查更新」时访问 GitHub Releases（通过 minisign 公钥校验签名）。

---

## 常用快捷键（Windows）

| 快捷键 | 功能 |
|---|---|
| `Ctrl+K` / `Alt+0` | 打开 / 切换提交面板 |
| `Ctrl+Shift+K` | 推送（Push） |
| `Ctrl+T` | 更新项目（Update Project） |
| `Ctrl+Alt+Z` | 回滚改动（Rollback） |
| `` Alt+` `` | VCS 操作快捷弹窗 |
| `Alt+1` / `Alt+9` | 切换侧栏 / Git 日志与控制台 |
| `Ctrl+Shift+N` | 按文件名查找 |
| `Ctrl+Shift+F` | 全局全文搜索 |
| `Ctrl+E` | 最近打开的文件 |
| `Ctrl+O` | 打开独立文件 |
| `Ctrl+Alt+]` / `Ctrl+Alt+[` | 切换下一个 / 上一个侧栏条目 |
| `Ctrl+Alt+L` | 格式化文档 |
| `Ctrl+S` / `Ctrl+Shift+S` | 保存当前 / 保存全部 |
| `F7` / `Shift+F7` | Diff 中下一处 / 上一处差异（可跨文件） |
| `Alt+F1` | 在文件树中定位当前文件 |
| `Ctrl+Alt+S` | 偏好设置 |

> **说明**：当前内置界面文案为简体中文（`zh-CN`），欢迎通过 PR 贡献英文界面翻译。

---

## 安装与使用

### Windows 10/11（x64）
1. 前往 [GitHub Releases](https://github.com/forever-funny/hammer/releases) 下载最新 NSIS 安装包 `Hammer_<版本>_x64-setup.exe`。
2. 运行安装程序（若系统缺少 WebView2，将通过 `downloadBootstrapper` 自动引导安装）。
3. **Git（可选）**：推荐安装 Git **2.26+**；未安装时安装界面会友好提示（静默安装 `/S` 跳过弹窗）。

### 便携模式与数据目录
数据目录按以下优先级解析：
1. 环境变量 `HAMMER_DATA_DIR`（若设置且非空）；
2. `hammer.exe` 同级目录下的 `data/` 文件夹（自动启用便携模式）；
3. 系统默认配置目录（Windows 为 `%APPDATA%\com.hammer.app`）。

### 命令行调用
```powershell
hammer D:\path\to\repo D:\path\to\notes.md
```

---

## 本地开发与构建

### 环境要求
- [Node.js](https://nodejs.org/)（v22+，CI 使用 v24）与 npm
- [Rust](https://www.rust-lang.org/tools/install)（stable，Windows 下为 MSVC 工具链）
- Visual Studio C++ Build Tools（Windows）与 WebView2 运行时
- Git 2.26+（用于运行 Git 相关集成测试）

> 在默认禁用 `npm.ps1` 的 Windows PowerShell 环境下，请使用 `npm.cmd`。

### 常用命令
```powershell
# 安装前端依赖
npm.cmd install

# 启动开发调试窗口
npm.cmd run tauri dev

# 前端检查与测试
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd run build

# Rust 格式、Clippy 与测试
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml

# 打包单一可执行文件 hammer.exe 与 NSIS 安装包
npm.cmd run tauri build
```

---

## 架构与贡献文档

- **[架构设计文档](docs/architecture.zh-CN.md)**（[English](docs/architecture.md)） — 完整的系统分层架构、状态管理、Git 执行器、IPC 契约、路径坐标与安全模型。
- **[AGENTS.md](AGENTS.md)** — 面向开发者与 AI 编程助手的工程约束、架构边界与验证指南。

---

## 安全与隐私

- **零遥测**：不收集、不上报任何使用数据、个人信息或崩溃日志。
- **不存储密码**：HTTPS 认证交给 Git Credential Manager，SSH 认证交给 `ssh-agent` / Pageant。
- **网络访问最小化**：除 Git 自身远程操作和用户点击外链外，唯一内置网络请求是在设置中手动触发的版本更新检查。
- **纯本地日志与草稿**：运行日志仅写入 `<data_dir>/logs/hammer-YYYY-MM-DD[.N].log`（按天滚动、保留 7 天、单文件 10 MB、总上限 50 MB）。普通文件夹与独立文件的未保存草稿以明文存于 `<data_dir>/drafts/` 以防崩溃丢内容，保存或移除对应项目/文件条目时自动清理。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
