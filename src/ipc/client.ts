import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AmendInfo,
  AppError,
  AppSettings,
  BlameLine,
  BranchCompareResult,
  BranchesSnapshot,
  CheckoutResult,
  CloneDoneEvent,
  CommitDetails,
  CommitRequest,
  CommitResult,
  ConflictFile,
  CreateBranchRequest,
  DeleteBranchResult,
  DiffHunk,
  DraftEntry,
  EditorConfigIndent,
  EntryRef,
  FileBytesChunk,
  FileContent,
  FileHistoryEntry,
  FileMatch,
  FsChangedEvent,
  FsEntry,
  GitConsoleEvent,
  GitEnv,
  GitFileContent,
  GitOpResult,
  GitProgressEvent,
  GitRefsChangedEvent,
  GitTaskDoneEvent,
  IgnoreWhitespace,
  InteractiveRebaseRequest,
  LineMarker,
  LogFilter,
  LogPage,
  LooseFileChangedEvent,
  LooseFileEntry,
  LooseFileUiState,
  MergeVersions,
  OpenResult,
  PathHistoryPage,
  PathHistoryRequest,
  ProjectEntry,
  ProjectInfo,
  ProjectKindChangedEvent,
  ProjectUiState,
  ProjectUnloadedEvent,
  PushPreview,
  PushRequest,
  RebasePlanCommit,
  SaveTempFileResult,
  Scope,
  SearchResultEvent,
  StashItem,
  StatusChangedEvent,
  StatusEntry,
  StatusSnapshot,
  TextSearchOptions,
  WorkspaceActivateEvent,
  WorkspaceState,
  WriteResult,
} from "./types";

export function parseAppError(err: unknown): AppError {
  if (err && typeof err === "object" && "code" in err && "message" in err) {
    return err as AppError;
  }
  if (err instanceof Error) {
    return { code: "UNKNOWN", message: err.message };
  }
  return { code: "UNKNOWN", message: String(err) };
}

export function toAssetUrl(absPath: string): string {
  return convertFileSrc(absPath);
}

export const api = {
  // Workspace & Git Environment
  workspaceGet: () => invoke<WorkspaceState>("workspace_get"),
  workspaceTakePendingResults: () =>
    invoke<OpenResult[]>("workspace_take_pending_results"),
  workspaceOpenPaths: (paths: string[]) =>
    invoke<OpenResult[]>("workspace_open_paths", { paths }),
  workspaceOpenExternal: (path: string) =>
    invoke<void>("workspace_open_external", { path }),
  workspacePickFolder: () => invoke<OpenResult[]>("workspace_pick_folder"),
  workspacePickDirPath: () => invoke<string | null>("workspace_pick_dir_path"),
  windowOpenDiff: (params: {
    projectId: string;
    relPath: string;
    origPath?: string | null;
    leftRev: string;
    rightRev?: string | null;
    title: string;
  }) =>
    invoke<void>("window_open_diff", {
      projectId: params.projectId,
      relPath: params.relPath,
      origPath: params.origPath ?? null,
      leftRev: params.leftRev,
      rightRev: params.rightRev ?? null,
      title: params.title,
    }),
  workspacePickFiles: () => invoke<OpenResult[]>("workspace_pick_files"),
  workspaceCreateTempFile: () =>
    invoke<LooseFileEntry>("workspace_create_temp_file"),
  workspaceRenameTempFile: (fileId: string, newName: string) =>
    invoke<LooseFileEntry>("workspace_rename_temp_file", { fileId, newName }),
  workspaceSaveTempFileAs: (params: {
    fileId: string;
    text: string;
    encoding: string;
    hasBom: boolean;
    eol: string;
    suggestedName?: string | null;
  }) =>
    invoke<SaveTempFileResult | null>("workspace_save_temp_file_as", {
      fileId: params.fileId,
      text: params.text,
      encoding: params.encoding,
      hasBom: params.hasBom,
      eol: params.eol,
      suggestedName: params.suggestedName ?? null,
    }),
  workspaceSetActive: (entry: EntryRef | null) =>
    invoke<void>("workspace_set_active", { entry }),
  workspaceRemove: (entry: EntryRef) =>
    invoke<void>("workspace_remove", { entry }),
  workspaceReorder: (group: "projects" | "files", ids: string[]) =>
    invoke<void>("workspace_reorder", { group, ids }),
  workspaceRelocate: (entry: EntryRef, newPath?: string | null) =>
    invoke<WorkspaceState>("workspace_relocate", {
      entry,
      newPath: newPath ?? null,
    }),
  workspaceSetSidebarUi: (params: {
    sidebarWidth?: number;
    projectsCollapsed?: boolean;
    filesCollapsed?: boolean;
    filesFirst?: boolean;
  }) =>
    invoke<void>("workspace_set_sidebar_ui", {
      sidebarWidth: params.sidebarWidth ?? null,
      projectsCollapsed: params.projectsCollapsed ?? null,
      filesCollapsed: params.filesCollapsed ?? null,
      filesFirst: params.filesFirst ?? null,
    }),
  looseUiLoad: (fileId: string) =>
    invoke<LooseFileUiState>("loose_ui_load", { fileId }),
  looseUiSave: (fileId: string, ui: LooseFileUiState) =>
    invoke<void>("loose_ui_save", { fileId, ui }),
  gitenvGet: () => invoke<GitEnv>("gitenv_get"),
  gitenvRedetect: () => invoke<GitEnv>("gitenv_redetect"),
  gitenvSetPath: (path: string | null) =>
    invoke<GitEnv>("gitenv_set_path", { path }),
  gitenvPickPath: () => invoke<GitEnv | null>("gitenv_pick_path"),

  // Project
  projectInfo: (projectId: string) =>
    invoke<ProjectInfo>("project_info", { projectId }),
  projectSetDirty: (projectId: string, dirty: boolean) =>
    invoke<void>("project_set_dirty", { projectId, dirty }),
  projectOpenRepoRoot: (projectId: string) =>
    invoke<ProjectEntry>("project_open_repo_root", { projectId }),
  projectUiLoad: (projectId: string) =>
    invoke<ProjectUiState>("project_ui_load", { projectId }),
  projectUiSave: (projectId: string, ui: ProjectUiState) =>
    invoke<void>("project_ui_save", { projectId, ui }),

  // Filesystem
  fsListDir: (projectId: string, relPath: string) =>
    invoke<FsEntry[]>("fs_list_dir", { projectId, relPath }),
  fsReadFile: (
    scope: Scope,
    relPath: string,
    encodingOverride?: string | null,
    forceText?: boolean,
  ) =>
    invoke<FileContent>("fs_read_file", {
      scope,
      relPath,
      encodingOverride: encodingOverride ?? null,
      forceText: forceText ?? false,
    }),
  fsReadBytes: (
    scope: Scope,
    relPath: string,
    offset: number,
    len: number,
    asText = false,
  ) =>
    invoke<FileBytesChunk>("fs_read_bytes", {
      scope,
      relPath,
      offset,
      len,
      asText,
    }),
  fsWriteFile: (params: {
    scope: Scope;
    relPath: string;
    text: string;
    encoding: string;
    hasBom: boolean;
    eol: string;
    expectedMtimeMs?: number | null;
  }) =>
    invoke<WriteResult>("fs_write_file", {
      scope: params.scope,
      relPath: params.relPath,
      text: params.text,
      encoding: params.encoding,
      hasBom: params.hasBom,
      eol: params.eol,
      expectedMtimeMs: params.expectedMtimeMs ?? null,
    }),
  fsDraftSave: (scope: Scope, relPath: string, entry: DraftEntry) =>
    invoke<void>("fs_draft_save", { scope, relPath, entry }),
  fsDraftLoad: (scope: Scope, relPath: string) =>
    invoke<DraftEntry | null>("fs_draft_load", { scope, relPath }),
  fsDraftDelete: (scope: Scope, relPath: string) =>
    invoke<void>("fs_draft_delete", { scope, relPath }),
  fsCreate: (projectId: string, relPath: string, isDir: boolean) =>
    invoke<void>("fs_create", { projectId, relPath, isDir }),
  fsRename: (projectId: string, oldRel: string, newRel: string) =>
    invoke<void>("fs_rename", { projectId, oldRel, newRel }),
  fsDelete: (projectId: string, relPath: string) =>
    invoke<void>("fs_delete", { projectId, relPath }),
  fsReveal: (scope: Scope, relPath: string) =>
    invoke<void>("fs_reveal", { scope, relPath }),
  fsOpenDefault: (scope: Scope, relPath: string) =>
    invoke<void>("fs_open_default", { scope, relPath }),
  fsOpenTerminal: (projectId: string, relPath: string) =>
    invoke<void>("fs_open_terminal", { projectId, relPath }),
  fsAbsPath: (scope: Scope, relPath: string) =>
    invoke<string>("fs_abs_path", { scope, relPath }),

  // Formatting
  formatToml: (text: string, indentSize = 2) =>
    invoke<string>("format_toml", { text, indentSize }),
  formatResolveIndent: (scope: Scope, relPath: string) =>
    invoke<EditorConfigIndent>("format_resolve_indent", { scope, relPath }),

  // Search
  searchProjectFiles: (
    projectId: string,
    query: string,
    includeIgnored: boolean,
    limit = 120,
  ) =>
    invoke<FileMatch[]>("search_project_files", {
      projectId,
      query,
      includeIgnored,
      limit,
    }),
  searchText: (projectId: string, query: string, options: TextSearchOptions) =>
    invoke<string>("search_text", { projectId, query, options }),
  searchCancel: (projectId: string, searchId: string) =>
    invoke<void>("search_cancel", { projectId, searchId }),

  // Settings
  settingsGet: () => invoke<AppSettings>("settings_get"),
  settingsUpdate: (settings: AppSettings) =>
    invoke<AppSettings>("settings_update", { settings }),

  // Git
  gitDefaultBranch: () => invoke<string>("git_default_branch"),
  gitInit: (projectId: string, initialBranch: string) =>
    invoke<void>("git_init", { projectId, initialBranch }),
  gitStatus: (projectId: string) =>
    invoke<StatusSnapshot>("git_status", { projectId }),
  gitFileContent: (projectId: string, rev: string, relPath: string) =>
    invoke<GitFileContent>("git_file_content", { projectId, rev, relPath }),
  gitDiffTexts: (
    left: string,
    right: string,
    ignoreWs: IgnoreWhitespace = "none",
  ) => invoke<DiffHunk[]>("git_diff_texts", { left, right, ignoreWs }),
  gitLineMarkers: (projectId: string, relPath: string, currentText: string) =>
    invoke<LineMarker[]>("git_line_markers", {
      projectId,
      relPath,
      currentText,
    }),
  gitAmendInfo: (projectId: string) =>
    invoke<AmendInfo>("git_amend_info", { projectId }),
  gitCommit: (projectId: string, req: CommitRequest) =>
    invoke<CommitResult>("git_commit", { projectId, req }),
  gitCommitMessages: () => invoke<string[]>("git_commit_messages"),
  gitRollback: (
    projectId: string,
    relPaths: string[],
    deleteUntracked = false,
  ) => invoke<void>("git_rollback", { projectId, relPaths, deleteUntracked }),
  gitAdd: (projectId: string, relPaths: string[]) =>
    invoke<void>("git_add", { projectId, relPaths }),
  gitIgnoreAdd: (projectId: string, relPaths: string[]) =>
    invoke<void>("git_ignore_add", { projectId, relPaths }),
  gitPushPreview: (projectId: string) =>
    invoke<PushPreview>("git_push_preview", { projectId }),
  gitFetch: (projectId: string) => invoke<string>("git_fetch", { projectId }),
  gitPush: (projectId: string, req: PushRequest) =>
    invoke<string>("git_push", { projectId, req }),
  gitUpdateProject: (projectId: string, strategy: "merge" | "rebase") =>
    invoke<string>("git_update_project", { projectId, strategy }),
  gitTaskCancel: (projectId: string, taskId: string) =>
    invoke<boolean>("git_task_cancel", { projectId, taskId }),

  // M2: Branches, Tags, Remotes
  gitBranches: (projectId: string) =>
    invoke<BranchesSnapshot>("git_branches", { projectId }),
  gitCheckBranchName: (projectId: string, name: string) =>
    invoke<boolean>("git_check_branch_name", { projectId, name }),
  gitCheckout: (
    projectId: string,
    target: string,
    opts?: { isRemote?: boolean; detach?: boolean; mode?: "normal" | "smart" | "force" },
  ) =>
    invoke<CheckoutResult>("git_checkout", {
      projectId,
      target,
      isRemote: opts?.isRemote ?? false,
      detach: opts?.detach ?? false,
      mode: opts?.mode ?? "normal",
    }),
  gitCheckoutStart: (
    projectId: string,
    target: string,
    opts?: { isRemote?: boolean; detach?: boolean; mode?: "normal" | "smart" | "force" },
  ) =>
    invoke<string>("git_checkout_start", {
      projectId,
      target,
      isRemote: opts?.isRemote ?? false,
      detach: opts?.detach ?? false,
      mode: opts?.mode ?? "normal",
    }),
  gitBranchCreate: (projectId: string, req: CreateBranchRequest) =>
    invoke<void>("git_branch_create", { projectId, req }),
  gitBranchRename: (projectId: string, oldName: string, newName: string) =>
    invoke<void>("git_branch_rename", { projectId, oldName, newName }),
  gitBranchDelete: (
    projectId: string,
    name: string,
    isRemote = false,
    force = false,
  ) =>
    invoke<DeleteBranchResult>("git_branch_delete", {
      projectId,
      name,
      isRemote,
      force,
    }),
  gitBranchRestore: (projectId: string, name: string, sha: string) =>
    invoke<void>("git_branch_restore", { projectId, name, sha }),
  gitMerge: (projectId: string, sourceRef: string) =>
    invoke<GitOpResult>("git_merge", { projectId, sourceRef }),
  gitRebase: (projectId: string, ontoRef: string) =>
    invoke<GitOpResult>("git_rebase", { projectId, ontoRef }),
  gitCheckoutAndRebase: (
    projectId: string,
    targetBranch: string,
    isRemote = false,
  ) =>
    invoke<GitOpResult>("git_checkout_and_rebase", {
      projectId,
      targetBranch,
      isRemote,
    }),
  gitCompareRefs: (
    projectId: string,
    baseRef: string,
    targetRef: string,
    withWorkingTree = false,
  ) =>
    invoke<BranchCompareResult>("git_compare_refs", {
      projectId,
      baseRef,
      targetRef,
      withWorkingTree,
    }),
  gitTagCreate: (
    projectId: string,
    name: string,
    target?: string | null,
    message?: string | null,
  ) =>
    invoke<void>("git_tag_create", {
      projectId,
      name,
      target: target ?? null,
      message: message ?? null,
    }),
  gitTagDelete: (projectId: string, name: string) =>
    invoke<void>("git_tag_delete", { projectId, name }),
  gitTagPush: (projectId: string, remote: string, name: string) =>
    invoke<void>("git_tag_push", { projectId, remote, name }),
  gitRemoteAdd: (projectId: string, name: string, url: string) =>
    invoke<void>("git_remote_add", { projectId, name, url }),
  gitRemoteSetUrl: (projectId: string, name: string, url: string) =>
    invoke<void>("git_remote_set_url", { projectId, name, url }),
  gitRemoteRemove: (projectId: string, name: string) =>
    invoke<void>("git_remote_remove", { projectId, name }),

  // M2: Git Log & Commit Actions
  gitLog: (
    projectId: string,
    filter: LogFilter,
    offset: number,
    limit: number,
    forceRefresh = false,
  ) =>
    invoke<LogPage>("git_log", {
      projectId,
      filter,
      offset,
      limit,
      forceRefresh,
    }),
  gitLogLocate: (projectId: string, query: string) =>
    invoke<number | null>("git_log_locate", { projectId, query }),
  gitCommitDetails: (projectId: string, sha: string) =>
    invoke<CommitDetails>("git_commit_details", { projectId, sha }),
  gitCherryPick: (projectId: string, sha: string) =>
    invoke<GitOpResult>("git_cherry_pick", { projectId, sha }),
  gitRevertCommit: (projectId: string, sha: string) =>
    invoke<GitOpResult>("git_revert_commit", { projectId, sha }),
  gitReset: (
    projectId: string,
    sha: string,
    mode: "soft" | "mixed" | "hard" | "keep",
  ) => invoke<void>("git_reset", { projectId, sha, mode }),
  gitUndoCommit: (projectId: string) =>
    invoke<string>("git_undo_commit", { projectId }),
  gitEditCommitMessage: (projectId: string, sha: string, newMessage: string) =>
    invoke<GitOpResult>("git_edit_commit_message", {
      projectId,
      sha,
      newMessage,
    }),
  gitDropCommit: (projectId: string, sha: string) =>
    invoke<GitOpResult>("git_drop_commit", { projectId, sha }),
  gitFixupCommit: (
    projectId: string,
    sourceSha: string,
    targetSha: string,
    squash = false,
  ) =>
    invoke<GitOpResult>("git_fixup_commit", {
      projectId,
      sourceSha,
      targetSha,
      squash,
    }),

  // M3: Conflicts, 3-Way Merge, Interactive Rebase, Stash, Blame, History, Pull/Clone
  gitOpAction: (projectId: string, action: "continue" | "abort" | "skip") =>
    invoke<GitOpResult>("git_op_action", { projectId, action }),
  gitConflicts: (projectId: string) =>
    invoke<ConflictFile[]>("git_conflicts", { projectId }),
  gitMergeVersions: (projectId: string, relPath: string) =>
    invoke<MergeVersions>("git_merge_versions", { projectId, relPath }),
  gitAcceptConflict: (
    projectId: string,
    relPath: string,
    side: "ours" | "theirs",
  ) => invoke<void>("git_accept_conflict", { projectId, relPath, side }),
  gitResolveConflict: (params: {
    projectId: string;
    relPath: string;
    content: string;
    encoding: string;
    hasBom: boolean;
    eol: string;
  }) => invoke<void>("git_resolve_conflict", params),
  gitRebasePlan: (projectId: string, baseSha: string) =>
    invoke<RebasePlanCommit[]>("git_rebase_plan", { projectId, baseSha }),
  gitRebaseInteractive: (projectId: string, req: InteractiveRebaseRequest) =>
    invoke<GitOpResult>("git_rebase_interactive", { projectId, req }),
  gitStashList: (projectId: string) =>
    invoke<StashItem[]>("git_stash_list", { projectId }),
  gitStashFiles: (projectId: string, stashRef: string) =>
    invoke<StatusEntry[]>("git_stash_files", { projectId, stashRef }),
  gitStashPush: (
    projectId: string,
    params: { message?: string; includeUntracked: boolean; keepIndex: boolean },
  ) =>
    invoke<string>("git_stash_push", {
      projectId,
      message: params.message ?? null,
      includeUntracked: params.includeUntracked,
      keepIndex: params.keepIndex,
    }),
  gitStashApply: (projectId: string, stashRef: string, pop = false) =>
    invoke<GitOpResult>("git_stash_apply", { projectId, stashRef, pop }),
  gitStashDrop: (projectId: string, stashRef: string) =>
    invoke<void>("git_stash_drop", { projectId, stashRef }),
  gitStashBranch: (projectId: string, branchName: string, stashRef: string) =>
    invoke<void>("git_stash_branch", { projectId, branchName, stashRef }),
  gitBlame: (projectId: string, relPath: string) =>
    invoke<BlameLine[]>("git_blame", { projectId, relPath }),
  gitFileHistory: (projectId: string, relPath: string, limit = 200) =>
    invoke<FileHistoryEntry[]>("git_file_history", {
      projectId,
      relPath,
      limit,
    }),
  gitPathHistory: (projectId: string, req: PathHistoryRequest) =>
    invoke<PathHistoryPage>("git_path_history", {
      projectId,
      req,
    }),
  gitCheckoutPathFromRev: (
    projectId: string,
    rev: string,
    sourcePath: string,
    targetPath?: string | null,
  ) =>
    invoke<void>("git_checkout_path_from_rev", {
      projectId,
      rev,
      sourcePath,
      targetPath: targetPath ?? null,
    }),
  gitPull: (
    projectId: string,
    remote: string,
    branch: string,
    rebase: boolean,
  ) => invoke<string>("git_pull", { projectId, remote, branch, rebase }),
  gitClone: (url: string, targetDir: string) =>
    invoke<string>("git_clone", { url, targetDir }),
  gitCloneCancel: (taskId: string) =>
    invoke<boolean>("git_clone_cancel", { taskId }),
  gitFileBase64: (projectId: string, rev: string, relPath: string) =>
    invoke<string | null>("git_file_base64", { projectId, rev, relPath }),
};

export const events = {
  onWorkspaceChanged: (
    cb: (payload: WorkspaceState) => void,
  ): Promise<UnlistenFn> =>
    listen<WorkspaceState>("workspace://changed", (e) => cb(e.payload)),
  onWorkspaceActivate: (
    cb: (payload: WorkspaceActivateEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<WorkspaceActivateEvent>("workspace://activate", (e) => cb(e.payload)),
  onWorkspaceOpenResults: (
    cb: (payload: OpenResult[]) => void,
  ): Promise<UnlistenFn> =>
    listen<OpenResult[]>("workspace://open-results", (e) => cb(e.payload)),
  onProjectKindChanged: (
    cb: (payload: ProjectKindChangedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<ProjectKindChangedEvent>("project://kind-changed", (e) => cb(e.payload)),
  onProjectUnloaded: (
    cb: (payload: ProjectUnloadedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<ProjectUnloadedEvent>("project://unloaded", (e) => cb(e.payload)),
  onLooseChanged: (
    cb: (payload: LooseFileChangedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<LooseFileChangedEvent>("loose://changed", (e) => cb(e.payload)),
  onGitEnvChanged: (cb: (payload: GitEnv) => void): Promise<UnlistenFn> =>
    listen<GitEnv>("gitenv://changed", (e) => cb(e.payload)),
  onFsChanged: (cb: (payload: FsChangedEvent) => void): Promise<UnlistenFn> =>
    listen<FsChangedEvent>("fs://changed", (e) => cb(e.payload)),
  onGitStatusChanged: (
    cb: (payload: StatusChangedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<StatusChangedEvent>("git://status-changed", (e) => cb(e.payload)),
  onGitRefsChanged: (
    cb: (payload: GitRefsChangedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<GitRefsChangedEvent>("git://refs-changed", (e) => cb(e.payload)),
  onGitConsole: (cb: (payload: GitConsoleEvent) => void): Promise<UnlistenFn> =>
    listen<GitConsoleEvent>("git://console", (e) => cb(e.payload)),
  onGitProgress: (
    cb: (payload: GitProgressEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<GitProgressEvent>("git://progress", (e) => cb(e.payload)),
  onGitTaskDone: (
    cb: (payload: GitTaskDoneEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<GitTaskDoneEvent>("git://task-done", (e) => cb(e.payload)),
  onCloneDone: (cb: (payload: CloneDoneEvent) => void): Promise<UnlistenFn> =>
    listen<CloneDoneEvent>("git://clone-done", (e) => cb(e.payload)),
  onSearchResult: (
    cb: (payload: SearchResultEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<SearchResultEvent>("search://result", (e) => cb(e.payload)),
  onSettingsChanged: (
    cb: (payload: AppSettings) => void,
  ): Promise<UnlistenFn> =>
    listen<AppSettings>("settings://changed", (e) => cb(e.payload)),
};
