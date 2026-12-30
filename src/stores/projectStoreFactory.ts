import { createStore, type StoreApi } from "zustand/vanilla";
import { api, parseAppError } from "@/ipc/client";
import type {
  AmendInfo,
  BranchCompareResult,
  FileContent,
  GitConsoleEvent,
  GitProgressEvent,
  ProjectInfo,
  ProjectUiState,
  Scope,
  StatusSnapshot,
} from "@/ipc/types";
import type { GroupByOptions } from "@/features/change-tree/buildTree";
import {
  buildProjectModelUri,
  disposeModelByUri,
  disposeProjectModels,
} from "@/windows/project/editor/monacoModels";
import { useAppConfigStore } from "./appConfigStore";
import { useDirtyRegistry } from "./dirtyRegistry";
import { useGlobalTabsStore } from "./globalTabsStore";
import { useNotifications } from "./notifications";

export interface FileTab {
  kind: "file";
  id: string;
  relPath: string;
  title: string;
  content: FileContent | null;
  loading: boolean;
  currentText: string;
  savedText: string;
  encoding: string;
  hasBom: boolean;
  eol: string;
  mtimeMs: number;
  languageOverride?: string;
  wordWrapOverride?: boolean;
  markdownMode: "source" | "split" | "preview";
  markdownModeCustomized?: boolean;
  svgAsSource: boolean;
  deletedExternally: boolean;
  bannerDismissed: boolean;
  cursorLine: number;
  cursorCol: number;
  pendingJump?: { line: number; column?: number; nonce: number };
}

export interface DiffTab {
  kind: "diff";
  id: string;
  relPath: string;
  origPath?: string | null;
  title: string;
  leftRev: string;
  leftTextOverride?: string;
  leftLabelOverride?: string;
  rightRev?: string;
  rightTextOverride?: string;
  rightLabelOverride?: string;
  isUntracked: boolean;
  isDeleted: boolean;
  revisionNonce: number;
}

export type EditorTab = FileTab | DiffTab;

export interface PartialSelectionState {
  includedLeftLines: number[];
  includedRightLines: number[];
  totalLines: number;
  selectedLines: number;
}

export interface ActiveGitTask {
  taskId: string;
  action: "fetch" | "push" | "update" | "pull" | "checkout";
  label: string;
  progress: GitProgressEvent | null;
}

export interface ExternalConflictPrompt {
  relPath: string;
  diskContent: FileContent;
}

export interface HistoryTarget {
  relPath: string;
  isDir: boolean;
}

export interface ProjectInstanceState {
  projectId: string;
  initialized: boolean;
  initializing: boolean;
  projectInfo: ProjectInfo | null;
  status: StatusSnapshot | null;

  // Layout (per-project)
  bottomPanel: "git" | "find" | "history" | null;
  gitBottomTab: "log" | "console";
  bottomHeight: number;
  alwaysSelectOpenFile: boolean;
  showDiffPreview: boolean;
  expandedDirs: Set<string>;
  commitExpandedNodes: Set<string>;
  locateRequestNonce: number;
  treeRefreshNonce: number;
  refsVersion: number;
  subdirBannerDismissed: boolean;
  favoriteBranches: string[];
  recentBranches: string[];
  recentFiles: string[];
  logLocateTarget: { sha: string; nonce: number } | null;
  compareModal: BranchCompareResult | null;
  selectedTreeNode: HistoryTarget | null;
  historyTarget: HistoryTarget | null;
  historyTargetPath: string | null;

  // Tabs
  tabs: EditorTab[];
  activeTabId: string | null;

  // Commit panel state
  commitPanelTab: "changes" | "stash";
  groupBy: GroupByOptions;
  checkedPaths: Set<string>;
  partialSelections: Record<string, PartialSelectionState>;
  selectedChangePath: string | null;
  amendMode: boolean;
  amendInfo: AmendInfo | null;
  uncheckedAmendFiles: Set<string>;
  commitMessage: string;
  isCommitting: boolean;

  // Console & remote tasks
  consoleLogs: GitConsoleEvent[];
  activeTask: ActiveGitTask | null;

  // Per-project modals
  rollbackModalPaths: string[] | null;
  externalConflict: ExternalConflictPrompt | null;
  unsavedCloseQueue: { tabIds: string[]; currentIdx: number } | null;
  conflictsModalOpen: boolean;
  mergeTargetPath: string | null;
  interactiveRebaseBaseSha: string | null;

  // Actions
  init: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  setStatusSnapshot: (snap: StatusSnapshot) => void;
  setProjectInfo: (info: ProjectInfo) => void;
  setProjectModules: (modules: string[]) => void;

  setBottomPanel: (panel: "git" | "find" | "history" | null) => void;
  setGitBottomTab: (tab: "log" | "console") => void;
  setBottomHeight: (h: number) => void;
  toggleShowDiffPreview: () => void;
  toggleExpandedDir: (relPath: string) => void;
  setDirExpanded: (relPath: string, expanded: boolean) => void;
  collapseAllDirs: () => void;
  triggerLocateCurrentFile: () => void;
  bumpTreeRefresh: () => void;
  bumpRefsVersion: () => void;
  toggleFavoriteBranch: (name: string) => void;
  recordRecentBranch: (name: string) => void;
  jumpToLogCommit: (sha: string) => void;
  setCompareModal: (res: BranchCompareResult | null) => void;
  setSelectedTreeNode: (node: HistoryTarget | null) => void;
  openFileHistory: (relPath: string, isDir?: boolean) => void;
  closeHistoryTab: () => void;
  resolveHistoryTarget: (leftPanel: "sidebar" | "commit" | null) => HistoryTarget;
  dismissSubdirBanner: (permanently?: boolean) => Promise<void>;

  // Tabs & files
  openFile: (
    relPath: string,
    opts?: {
      line?: number;
      column?: number;
      encodingOverride?: string;
      forceText?: boolean;
    },
  ) => Promise<void>;
  openDiffTab: (params: {
    relPath: string;
    origPath?: string | null;
    leftRev?: string;
    leftTextOverride?: string;
    leftLabelOverride?: string;
    rightRev?: string;
    rightTextOverride?: string;
    rightLabelOverride?: string;
    title?: string;
    isUntracked?: boolean;
    isDeleted?: boolean;
  }) => void;
  setActiveTab: (tabId: string) => void;
  requestCloseTabs: (tabIds: string[]) => void;
  forceCloseTab: (tabId: string) => void;
  resolveUnsavedClose: (action: "save" | "discard" | "cancel") => Promise<void>;
  updateTabText: (tabId: string, text: string) => void;
  updateTabCursor: (tabId: string, line: number, col: number) => void;
  saveFileTab: (
    tabId: string,
    overrideEncoding?: string,
    forceOverwrite?: boolean,
    opts?: { silent?: boolean },
  ) => Promise<boolean>;
  saveAllTabs: (opts?: { silent?: boolean }) => Promise<boolean>;
  flushPendingEdits: () => Promise<boolean>;
  setTabLanguage: (tabId: string, langId: string) => void;
  setTabWordWrap: (tabId: string, wordWrap: boolean) => void;
  setTabEol: (tabId: string, eol: "LF" | "CRLF") => void;
  setTabMarkdownMode: (
    tabId: string,
    mode: "source" | "split" | "preview",
  ) => void;
  toggleTabSvgMode: (tabId: string) => Promise<void>;
  dismissFormatBanner: (tabId: string, permanently?: boolean) => Promise<void>;
  reloadFileWithEncoding: (tabId: string, encoding: string) => Promise<void>;
  handleExternalFsChanges: (paths: string[], fullRefresh?: boolean) => Promise<void>;
  resolveExternalConflict: (choice: "disk" | "memory") => void;

  // Commit panel
  setCommitPanelTab: (tab: "changes" | "stash") => void;
  setGroupBy: (patch: Partial<GroupByOptions>) => void;
  toggleCommitNodeExpanded: (id: string) => void;
  setAllCommitNodesExpanded: (ids: string[], expanded: boolean) => void;
  toggleCheckedPaths: (paths: string[], checked: boolean) => void;
  setPartialSelection: (relPath: string, sel: PartialSelectionState | null) => void;
  setSelectedChangePath: (path: string | null) => void;
  setCommitMessage: (msg: string) => void;
  setAmendMode: (amend: boolean) => Promise<void>;
  executeCommit: (
    andPush?: boolean,
    onOpenPush?: () => void,
  ) => Promise<boolean>;
  openRollbackModal: (paths: string[]) => void;
  closeRollbackModal: () => void;
  executeRollback: (paths: string[], deleteUntracked: boolean) => Promise<void>;
  setConflictsModalOpen: (open: boolean) => void;
  openThreeWayMerge: (relPath: string | null) => void;
  openInteractiveRebase: (baseSha: string | null) => void;

  // Console & tasks
  appendConsoleLog: (ev: GitConsoleEvent) => void;
  clearConsoleLogs: () => void;
  setActiveTask: (task: ActiveGitTask | null) => void;
  completeTask: (taskId: string) => void;
  updateTaskProgress: (ev: GitProgressEvent) => void;

  // Helpers
  hasUnsavedChanges: () => boolean;
  getDirtyTabs: () => FileTab[];
  persistUi: () => void;
}

export type ProjectStoreApi = StoreApi<ProjectInstanceState>;

function fileNameOf(relPath: string): string {
  const parts = relPath.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || relPath;
}

/**
 * Checks whether a repo-relative path lies within a subdirectory project's `viewPrefix` (Spec 7.9 #4).
 */
export function isInsideViewPrefix(relPath: string, viewPrefix: string): boolean {
  const cleanPrefix = viewPrefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleanPrefix) return true;
  const cleanPath = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return cleanPath === cleanPrefix || cleanPath.startsWith(`${cleanPrefix}/`);
}

function emptyNotRepoStatus(): StatusSnapshot {
  return {
    isGitRepo: false,
    branch: "",
    headOid: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    isDetached: false,
    isUnborn: false,
    opState: "none",
    entries: [],
    dirStatuses: {},
  };
}

export function createProjectStore(projectId: string): ProjectStoreApi {
  const scope: Scope = { project: projectId };
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let lastReportedDirty = false;
  const gitAutoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const draftSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const completedTaskIds = new Set<string>();

  const clearTabTimers = (tabId: string) => {
    const gt = gitAutoSaveTimers.get(tabId);
    if (gt) {
      clearTimeout(gt);
      gitAutoSaveTimers.delete(tabId);
    }
    const dt = draftSaveTimers.get(tabId);
    if (dt) {
      clearTimeout(dt);
      draftSaveTimers.delete(tabId);
    }
  };

  const disposeTimers = () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    for (const timer of gitAutoSaveTimers.values()) {
      clearTimeout(timer);
    }
    gitAutoSaveTimers.clear();
    for (const timer of draftSaveTimers.values()) {
      clearTimeout(timer);
    }
    draftSaveTimers.clear();
  };

  const store = createStore<ProjectInstanceState>((set, get) => {
    const syncDirtyState = () => {
      const dirty = get().hasUnsavedChanges();
      if (dirty !== lastReportedDirty) {
        lastReportedDirty = dirty;
        useDirtyRegistry.getState().setProjectDirty(projectId, dirty);
        void api.projectSetDirty(projectId, dirty).catch(() => {});
      }
    };

    return {
      projectId,
      initialized: false,
      initializing: false,
      projectInfo: null,
      status: null,

      bottomPanel: null,
      gitBottomTab: "log",
      bottomHeight: 280,
      alwaysSelectOpenFile: true,
      showDiffPreview: false,
      expandedDirs: new Set<string>(),
      commitExpandedNodes: new Set<string>(["changes", "unversioned", "amend", "outside"]),
      locateRequestNonce: 0,
      treeRefreshNonce: 0,
      refsVersion: 0,
      subdirBannerDismissed: false,
      favoriteBranches: [],
      recentBranches: [],
      recentFiles: [],
      logLocateTarget: null,
      compareModal: null,
      selectedTreeNode: null,
      historyTarget: null,
      historyTargetPath: null,

      tabs: [],
      activeTabId: null,

      commitPanelTab: "changes",
      groupBy: { directory: true, module: false },
      checkedPaths: new Set<string>(),
      partialSelections: {},
      selectedChangePath: null,
      amendMode: false,
      amendInfo: null,
      uncheckedAmendFiles: new Set<string>(),
      commitMessage: "",
      isCommitting: false,

      consoleLogs: [],
      activeTask: null,

      rollbackModalPaths: null,
      externalConflict: null,
      unsavedCloseQueue: null,
      conflictsModalOpen: false,
      mergeTargetPath: null,
      interactiveRebaseBaseSha: null,

      init: async () => {
        if (get().initialized || get().initializing) return;
        set({ initializing: true });
        try {
          const [info, ui] = await Promise.all([
            api.projectInfo(projectId),
            api.projectUiLoad(projectId),
          ]);

          set({
            projectInfo: info,
            bottomPanel:
              (ui.bottomPanel === "git" || ui.bottomPanel === "history") && info.kind !== "git"
                ? null
                : (ui.bottomPanel ?? null),
            gitBottomTab: ui.gitBottomTab ?? "log",
            bottomHeight: ui.bottomHeight ?? 280,
            alwaysSelectOpenFile: true,
            showDiffPreview: ui.showDiffPreview ?? false,
            groupBy: ui.groupBy ?? { directory: true, module: false },
            commitMessage: ui.commitMessageDraft ?? "",
            expandedDirs: new Set(ui.expandedDirs ?? []),
            favoriteBranches: ui.favoriteBranches ?? [],
            recentBranches: ui.recentBranches ?? [],
            recentFiles: ui.recentFiles ?? [],
            commitExpandedNodes: new Set(
              ui.commitExpandedNodes?.length
                ? ui.commitExpandedNodes
                : ["changes", "unversioned", "amend", "outside"],
            ),
            initialized: true,
            initializing: false,
          });

          if (info.kind === "git" && useAppConfigStore.getState().gitEnv?.available) {
            await get().refreshStatus();
          } else {
            set({ status: emptyNotRepoStatus() });
          }

          // Restore open tabs
          const savedTabs = ui.openTabs ?? [];
          for (const rel of savedTabs) {
            await get().openFile(rel);
          }
          if (ui.activeTabId) {
            const exists = get().tabs.some((t) => t.id === ui.activeTabId);
            if (exists) {
              set({ activeTabId: ui.activeTabId });
            }
          }
          if (ui.markdownModes || ui.fileLanguages) {
            set((s) => ({
              tabs: s.tabs.map((t) => {
                if (t.kind !== "file") return t;
                return {
                  ...t,
                  markdownMode: ui.markdownModes?.[t.relPath] ?? t.markdownMode,
                  markdownModeCustomized: Boolean(ui.markdownModes?.[t.relPath]),
                  languageOverride:
                    ui.fileLanguages?.[t.relPath] ?? t.languageOverride,
                };
              }),
            }));
          }
        } catch (err) {
          set({ initializing: false });
          const appErr = parseAppError(err);
          useNotifications
            .getState()
            .push("error", "加载项目失败", appErr.detail ?? appErr.message);
        }
      },

      refreshStatus: async () => {
        const info = get().projectInfo;
        if (!info || info.kind !== "git") {
          set({ status: emptyNotRepoStatus() });
          return;
        }
        try {
          const snap = await api.gitStatus(projectId);
          get().setStatusSnapshot(snap);
        } catch (err) {
          const appErr = parseAppError(err);
          if (appErr.code !== "GIT_UNAVAILABLE" && appErr.code !== "PROJECT_NOT_LOADED") {
            useNotifications
              .getState()
              .push("error", appErr.message, appErr.detail ?? undefined);
          }
        }
      },

      setStatusSnapshot: (snap) => {
        set((state) => {
          const viewPrefix = state.projectInfo?.viewPrefix ?? "";
          const prevPaths = new Set((state.status?.entries ?? []).map((e) => e.path));
          const nextChecked = new Set<string>();
          const validPaths = new Set(snap.entries.map((e) => e.path));
          for (const p of state.checkedPaths) {
            if (validPaths.has(p)) {
              nextChecked.add(p);
            }
          }
          // Auto-check newly appearing tracked changes ONLY if inside viewPrefix (F-CMT-06 & Spec 7.9 #4)
          for (const e of snap.entries) {
            if (
              !prevPaths.has(e.path) &&
              !e.isUntracked &&
              isInsideViewPrefix(e.path, viewPrefix)
            ) {
              nextChecked.add(e.path);
            }
          }
          if (state.amendMode && state.amendInfo) {
            for (const af of state.amendInfo.files) {
              if (!state.uncheckedAmendFiles.has(af.path)) {
                nextChecked.add(af.path);
              }
            }
          }
          return {
            status: snap,
            checkedPaths: nextChecked,
          };
        });
      },

      setProjectInfo: (info) =>
        set((s) => ({
          projectInfo: info,
          status: info.kind === "git" ? s.status : emptyNotRepoStatus(),
          bottomPanel:
            info.kind !== "git" && s.bottomPanel === "git" ? null : s.bottomPanel,
        })),

      setProjectModules: (modules) =>
        set((s) =>
          s.projectInfo ? { projectInfo: { ...s.projectInfo, modules } } : {},
        ),

      setBottomPanel: (panel) => {
        set({ bottomPanel: panel });
        get().persistUi();
      },
      setGitBottomTab: (gitBottomTab) => {
        set({ gitBottomTab });
        get().persistUi();
      },
      setBottomHeight: (bottomHeight) => {
        set({ bottomHeight: Math.max(140, Math.min(620, bottomHeight)) });
        get().persistUi();
      },
      toggleShowDiffPreview: () => {
        set((s) => ({ showDiffPreview: !s.showDiffPreview }));
        get().persistUi();
      },
      toggleExpandedDir: (relPath) => {
        set((s) => {
          const next = new Set(s.expandedDirs);
          if (next.has(relPath)) next.delete(relPath);
          else next.add(relPath);
          return { expandedDirs: next };
        });
        get().persistUi();
      },
      setDirExpanded: (relPath, expanded) => {
        set((s) => {
          const next = new Set(s.expandedDirs);
          if (expanded) next.add(relPath);
          else next.delete(relPath);
          return { expandedDirs: next };
        });
        get().persistUi();
      },
      collapseAllDirs: () => {
        if (get().expandedDirs.size === 0) return;
        set({ expandedDirs: new Set<string>() });
        get().persistUi();
      },
      triggerLocateCurrentFile: () =>
        set((s) => ({ locateRequestNonce: s.locateRequestNonce + 1 })),
      bumpTreeRefresh: () =>
        set((s) => ({ treeRefreshNonce: s.treeRefreshNonce + 1 })),
      bumpRefsVersion: () =>
        set((s) => ({ refsVersion: s.refsVersion + 1 })),
      toggleFavoriteBranch: (name) => {
        set((s) => {
          const exists = s.favoriteBranches.includes(name);
          const next = exists
            ? s.favoriteBranches.filter((b) => b !== name)
            : [name, ...s.favoriteBranches];
          return { favoriteBranches: next };
        });
        get().persistUi();
      },
      recordRecentBranch: (name) => {
        if (!name) return;
        set((s) => {
          const next = [name, ...s.recentBranches.filter((b) => b !== name)].slice(0, 12);
          return { recentBranches: next };
        });
        get().persistUi();
      },
      jumpToLogCommit: (sha) => {
        set({
          bottomPanel: "git",
          gitBottomTab: "log",
          logLocateTarget: { sha, nonce: Date.now() },
        });
        get().persistUi();
      },
      setCompareModal: (compareModal) => set({ compareModal }),
      setSelectedTreeNode: (selectedTreeNode) => set({ selectedTreeNode }),
      openFileHistory: (relPath, isDir = false) => {
        const clean = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        const effectiveIsDir = isDir || clean === "";
        set({
          bottomPanel: "history",
          historyTarget: { relPath: clean, isDir: effectiveIsDir },
          historyTargetPath: clean,
        });
        get().persistUi();
      },
      closeHistoryTab: () => {
        set((s) => ({
          historyTarget: null,
          historyTargetPath: null,
          bottomPanel: s.bottomPanel === "history" ? "git" : s.bottomPanel,
        }));
        get().persistUi();
      },
      resolveHistoryTarget: (leftPanel) => {
        const st = get();
        if (leftPanel === "commit" && st.selectedChangePath) {
          return { relPath: st.selectedChangePath, isDir: false };
        }
        if (st.selectedTreeNode) {
          return st.selectedTreeNode;
        }
        const activeTab = st.tabs.find((tab) => tab.id === st.activeTabId);
        if (activeTab?.relPath) {
          return { relPath: activeTab.relPath, isDir: false };
        }
        const prefix = (st.projectInfo?.viewPrefix ?? "")
          .replace(/\\/g, "/")
          .replace(/^\/+|\/+$/g, "");
        return { relPath: prefix, isDir: true };
      },
      dismissSubdirBanner: async (permanently = false) => {
        set({ subdirBannerDismissed: true });
        if (permanently) {
          await useAppConfigStore
            .getState()
            .updateSettings({ showSubdirRepoBanner: false });
        }
      },

      openFile: async (relPath, opts) => {
        const cleanRel = relPath.replace(/\\/g, "/");
        const tabId = `file:${cleanRel}`;
        set((s) => ({
          recentFiles: [cleanRel, ...s.recentFiles.filter((f) => f !== cleanRel)].slice(0, 40),
        }));
        const existing = get().tabs.find((t) => t.id === tabId) as
          | FileTab
          | undefined;

        if (
          existing &&
          !opts?.encodingOverride &&
          opts?.forceText === undefined
        ) {
          set((s) => ({
            activeTabId: tabId,
            selectedTreeNode: { relPath: cleanRel, isDir: false },
            tabs: opts?.line
              ? s.tabs.map((t) =>
                  t.id === tabId && t.kind === "file"
                    ? {
                        ...t,
                        pendingJump: {
                          line: opts.line!,
                          column: opts.column,
                          nonce: Date.now(),
                        },
                      }
                    : t,
                )
              : s.tabs,
          }));
          useGlobalTabsStore.getState().upsertProjectTab({
            projectId,
            tabId,
            tabKind: "file",
            relPath: cleanRel,
            title: existing.title,
          });
          get().persistUi();
          return;
        }

        const title = fileNameOf(cleanRel);
        const isMd = /\.(md|markdown|mdx)$/i.test(cleanRel);

        if (!existing) {
          const placeholder: FileTab = {
            kind: "file",
            id: tabId,
            relPath: cleanRel,
            title,
            content: null,
            loading: true,
            currentText: "",
            savedText: "",
            encoding: "UTF-8",
            hasBom: false,
            eol: "LF",
            mtimeMs: 0,
            markdownMode: isMd ? "preview" : "source",
            svgAsSource: false,
            deletedExternally: false,
            bannerDismissed: false,
            cursorLine: opts?.line ?? 1,
            cursorCol: opts?.column ?? 1,
            pendingJump: opts?.line
              ? { line: opts.line, column: opts.column, nonce: Date.now() }
              : undefined,
          };
          set((s) => ({
            tabs: [...s.tabs, placeholder],
            activeTabId: tabId,
            selectedTreeNode: { relPath: cleanRel, isDir: false },
          }));
          useGlobalTabsStore.getState().upsertProjectTab({
            projectId,
            tabId,
            tabKind: "file",
            relPath: cleanRel,
            title,
          });
        }

        try {
          const fc = await api.fsReadFile(
            scope,
            cleanRel,
            opts?.encodingOverride ?? null,
            opts?.forceText ?? false,
          );
          const diskText = fc.text ?? "";
          let effectiveText = diskText;
          let effectiveEncoding = fc.encoding;
          let effectiveHasBom = fc.hasBom;
          let effectiveEol = fc.eol;

          // Non-Git folder projects: restore Notepad++-style unsaved draft if present
          const isGit = get().projectInfo?.kind === "git";
          if (!isGit && fc.kind === "text" && !opts?.encodingOverride) {
            const draft = await api.fsDraftLoad(scope, cleanRel).catch(() => null);
            if (draft && draft.text !== diskText) {
              effectiveText = draft.text;
              effectiveEncoding = draft.encoding || fc.encoding;
              effectiveHasBom = draft.hasBom;
              effectiveEol = draft.eol || fc.eol;
            }
          }

          set((s) => ({
            tabs: s.tabs.map((t) =>
              t.id === tabId && t.kind === "file"
                ? {
                    ...t,
                    content: fc,
                    loading: false,
                    currentText: effectiveText,
                    savedText: diskText,
                    encoding: effectiveEncoding,
                    hasBom: effectiveHasBom,
                    eol: effectiveEol,
                    mtimeMs: fc.mtimeMs,
                    deletedExternally: false,
                    svgAsSource: opts?.forceText ?? t.svgAsSource,
                    pendingJump: opts?.line
                      ? {
                          line: opts.line,
                          column: opts.column,
                          nonce: Date.now(),
                        }
                      : t.pendingJump,
                  }
                : t,
            ),
          }));
          syncDirtyState();
          get().persistUi();
        } catch (err) {
          const appErr = parseAppError(err);
          useNotifications
            .getState()
            .push(
              "error",
              `无法打开文件：${cleanRel}`,
              appErr.detail ?? appErr.message,
            );
          if (!existing) {
            get().forceCloseTab(tabId);
          }
        }
      },

      openDiffTab: ({
        relPath,
        origPath,
        leftRev = "HEAD",
        leftTextOverride,
        leftLabelOverride,
        rightRev,
        rightTextOverride,
        rightLabelOverride,
        title,
        isUntracked = false,
        isDeleted = false,
      }) => {
        const cleanRel = relPath.replace(/\\/g, "/");
        const tabId = `diff:${leftRev}:${rightRev ?? (rightTextOverride !== undefined ? "OVERRIDE" : "WT")}:${cleanRel}`;
        const existing = get().tabs.find((t) => t.id === tabId);
        if (existing) {
          set((s) => ({
            activeTabId: tabId,
            tabs: s.tabs.map((t) =>
              t.id === tabId && t.kind === "diff"
                ? {
                    ...t,
                    origPath,
                    leftTextOverride,
                    leftLabelOverride,
                    rightRev,
                    rightTextOverride,
                    rightLabelOverride,
                    title: title ?? t.title,
                    isUntracked,
                    isDeleted,
                    revisionNonce: t.revisionNonce + 1,
                  }
                : t,
            ),
          }));
          useGlobalTabsStore.getState().upsertProjectTab({
            projectId,
            tabId,
            tabKind: "diff",
            relPath: cleanRel,
            title: title ?? existing.title,
          });
          return;
        }

        const diffTab: DiffTab = {
          kind: "diff",
          id: tabId,
          relPath: cleanRel,
          origPath,
          title: title ?? `${fileNameOf(cleanRel)}（差异）`,
          leftRev,
          leftTextOverride,
          leftLabelOverride,
          rightRev,
          rightTextOverride,
          rightLabelOverride,
          isUntracked,
          isDeleted,
          revisionNonce: 1,
        };
        set((s) => ({ tabs: [...s.tabs, diffTab], activeTabId: tabId }));
        useGlobalTabsStore.getState().upsertProjectTab({
          projectId,
          tabId,
          tabKind: "diff",
          relPath: cleanRel,
          title: diffTab.title,
        });
      },

      setActiveTab: (tabId) => {
        const prevId = get().activeTabId;
        if (prevId && prevId !== tabId) {
          const prev = get().tabs.find((t) => t.id === prevId);
          if (
            prev &&
            prev.kind === "file" &&
            prev.content?.kind === "text" &&
            prev.currentText !== prev.savedText
          ) {
            if (get().projectInfo?.kind === "git") {
              void get().saveFileTab(prevId, undefined, false, { silent: true });
            } else {
              clearTabTimers(prevId);
              void api
                .fsDraftSave(scope, prev.relPath, {
                  text: prev.currentText,
                  encoding: prev.encoding,
                  hasBom: prev.hasBom,
                  eol: prev.eol,
                  baseMtimeMs: prev.mtimeMs,
                  updatedAtMs: Date.now(),
                })
                .catch(() => {});
            }
          }
        }
        const nextTab = get().tabs.find((t) => t.id === tabId);
        set((s) => ({
          activeTabId: tabId,
          selectedTreeNode: nextTab?.relPath
            ? { relPath: nextTab.relPath, isDir: false }
            : s.selectedTreeNode,
        }));
        get().persistUi();
      },

      requestCloseTabs: (tabIds) => {
        const state = get();
        const dirtyIds: string[] = [];
        const cleanIds: string[] = [];

        for (const id of tabIds) {
          const tab = state.tabs.find((t) => t.id === id);
          if (!tab) continue;
          if (
            tab.kind === "file" &&
            tab.content?.kind === "text" &&
            tab.currentText !== tab.savedText
          ) {
            dirtyIds.push(id);
          } else {
            cleanIds.push(id);
          }
        }

        for (const id of cleanIds) {
          get().forceCloseTab(id);
        }

        if (dirtyIds.length > 0) {
          set({
            activeTabId: dirtyIds[0],
            unsavedCloseQueue: { tabIds: dirtyIds, currentIdx: 0 },
          });
        }
      },

      forceCloseTab: (tabId) => {
        clearTabTimers(tabId);
        const closing = get().tabs.find((t) => t.id === tabId);
        if (closing && closing.kind === "file") {
          disposeModelByUri(buildProjectModelUri(projectId, closing.relPath));
        }
        set((s) => {
          const idx = s.tabs.findIndex((t) => t.id === tabId);
          if (idx === -1) return {};
          const nextTabs = s.tabs.filter((t) => t.id !== tabId);
          let nextActive = s.activeTabId;
          if (s.activeTabId === tabId) {
            nextActive =
              nextTabs.length === 0
                ? null
                : nextTabs[Math.min(idx, nextTabs.length - 1)].id;
          }
          return { tabs: nextTabs, activeTabId: nextActive };
        });
        syncDirtyState();
        useGlobalTabsStore.getState().removeProjectTab(projectId, tabId);
        get().persistUi();
      },

      resolveUnsavedClose: async (action) => {
        const queue = get().unsavedCloseQueue;
        if (!queue) return;
        if (action === "cancel") {
          set({ unsavedCloseQueue: null });
          return;
        }
        const curId = queue.tabIds[queue.currentIdx];
        const curTab = get().tabs.find((t) => t.id === curId);
        if (action === "save") {
          const ok = await get().saveFileTab(curId);
          if (!ok) return;
        } else if (action === "discard" && curTab && curTab.kind === "file") {
          void api.fsDraftDelete(scope, curTab.relPath).catch(() => {});
        }
        get().forceCloseTab(curId);
        const nextIdx = queue.currentIdx + 1;
        if (nextIdx >= queue.tabIds.length) {
          set({ unsavedCloseQueue: null });
        } else {
          set({
            activeTabId: queue.tabIds[nextIdx],
            unsavedCloseQueue: { ...queue, currentIdx: nextIdx },
          });
        }
      },

      updateTabText: (tabId, text) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file"
              ? { ...t, currentText: text }
              : t,
          ),
        }));
        syncDirtyState();

        const tab = get().tabs.find((t) => t.id === tabId);
        if (!tab || tab.kind !== "file" || tab.content?.kind !== "text") return;

        const isGit = get().projectInfo?.kind === "git";
        if (isGit) {
          // Git repo projects: auto-save edits after short debounce so Git status updates immediately
          const prev = gitAutoSaveTimers.get(tabId);
          if (prev) clearTimeout(prev);
          if (text !== tab.savedText) {
            gitAutoSaveTimers.set(
              tabId,
              setTimeout(() => {
                gitAutoSaveTimers.delete(tabId);
                void get().saveFileTab(tabId, undefined, false, { silent: true });
              }, 450),
            );
          }
        } else {
          // Plain folder projects: never auto-save to disk; persist Notepad++-style draft instead
          const prev = draftSaveTimers.get(tabId);
          if (prev) clearTimeout(prev);
          if (text === tab.savedText) {
            void api.fsDraftDelete(scope, tab.relPath).catch(() => {});
          } else {
            draftSaveTimers.set(
              tabId,
              setTimeout(() => {
                draftSaveTimers.delete(tabId);
                const latest = get().tabs.find((t) => t.id === tabId);
                if (
                  latest &&
                  latest.kind === "file" &&
                  latest.currentText !== latest.savedText
                ) {
                  void api
                    .fsDraftSave(scope, latest.relPath, {
                      text: latest.currentText,
                      encoding: latest.encoding,
                      hasBom: latest.hasBom,
                      eol: latest.eol,
                      baseMtimeMs: latest.mtimeMs,
                      updatedAtMs: Date.now(),
                    })
                    .catch(() => {});
                }
              }, 250),
            );
          }
        }
      },

      updateTabCursor: (tabId, cursorLine, cursorCol) =>
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file"
              ? { ...t, cursorLine, cursorCol }
              : t,
          ),
        })),

      saveFileTab: async (
        tabId,
        overrideEncoding,
        forceOverwrite = false,
        opts,
      ) => {
        clearTabTimers(tabId);
        const tab = get().tabs.find((t) => t.id === tabId);
        if (!tab || tab.kind !== "file" || tab.content?.kind !== "text") {
          return true;
        }

        const targetEnc = overrideEncoding ?? tab.encoding;
        const textToWrite = tab.currentText;
        try {
          const res = await api.fsWriteFile({
            scope,
            relPath: tab.relPath,
            text: textToWrite,
            encoding: targetEnc,
            hasBom: tab.hasBom,
            eol: tab.eol,
            expectedMtimeMs: forceOverwrite ? null : tab.mtimeMs || null,
          });
          void api.fsDraftDelete(scope, tab.relPath).catch(() => {});
          set((s) => ({
            tabs: s.tabs.map((t) =>
              t.id === tabId && t.kind === "file"
                ? {
                    ...t,
                    savedText: textToWrite,
                    encoding: targetEnc,
                    mtimeMs: res.mtimeMs,
                    deletedExternally: false,
                  }
                : t,
            ),
          }));
          syncDirtyState();
          if (!opts?.silent) {
            useAppConfigStore.getState().flashStatus(`已保存：${tab.title}`);
          }
          return true;
        } catch (err) {
          const appErr = parseAppError(err);
          if (appErr.code === "ENCODING_LOSS") {
            const convert = window.confirm(
              `${appErr.message}\n点击「确定」将转换为 UTF-8 保存。`,
            );
            if (convert) {
              return get().saveFileTab(tabId, "UTF-8", forceOverwrite, opts);
            }
            return false;
          }
          if (appErr.code === "FILE_CONFLICT") {
            try {
              const diskContent = await api.fsReadFile(
                scope,
                tab.relPath,
                tab.encoding,
                false,
              );
              set({ externalConflict: { relPath: tab.relPath, diskContent } });
            } catch {
              useNotifications
                .getState()
                .push("error", appErr.message, appErr.detail ?? undefined);
            }
            return false;
          }
          useNotifications
            .getState()
            .push(
              "error",
              `保存失败：${tab.relPath}`,
              appErr.detail ?? appErr.message,
            );
          return false;
        }
      },

      saveAllTabs: async (opts) => {
        const dirtyTabs = get().getDirtyTabs();
        let allOk = true;
        for (const tab of dirtyTabs) {
          const ok = await get().saveFileTab(tab.id, undefined, false, opts);
          if (!ok) allOk = false;
        }
        if (dirtyTabs.length > 0 && allOk && !opts?.silent) {
          useAppConfigStore
            .getState()
            .flashStatus(`已保存全部 ${dirtyTabs.length} 个文件`);
        }
        return allOk;
      },

      flushPendingEdits: async () => {
        const isGit = get().projectInfo?.kind === "git";
        const dirtyTabs = get().getDirtyTabs();
        for (const tab of dirtyTabs) {
          clearTabTimers(tab.id);
        }
        if (dirtyTabs.length === 0) return true;

        if (isGit) {
          return get().saveAllTabs({ silent: true });
        }

        // Non-Git folder: flush Notepad++-style drafts to Hammer data dir (never overwrite original files)
        await Promise.all(
          dirtyTabs.map((tab) =>
            api
              .fsDraftSave(scope, tab.relPath, {
                text: tab.currentText,
                encoding: tab.encoding,
                hasBom: tab.hasBom,
                eol: tab.eol,
                baseMtimeMs: tab.mtimeMs,
                updatedAtMs: Date.now(),
              })
              .catch(() => {}),
          ),
        );
        return true;
      },

      setTabLanguage: (tabId, langId) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file"
              ? { ...t, languageOverride: langId }
              : t,
          ),
        }));
        get().persistUi();
      },

      setTabWordWrap: (tabId, wordWrap) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file"
              ? { ...t, wordWrapOverride: wordWrap }
              : t,
          ),
        }));
      },

      setTabEol: (tabId, eol) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file" ? { ...t, eol } : t,
          ),
        }));
        void get().saveFileTab(tabId);
      },

      setTabMarkdownMode: (tabId, markdownMode) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file"
              ? { ...t, markdownMode, markdownModeCustomized: true }
              : t,
          ),
        }));
        get().persistUi();
      },

      toggleTabSvgMode: async (tabId) => {
        const tab = get().tabs.find((t) => t.id === tabId);
        if (!tab || tab.kind !== "file") return;
        await get().openFile(tab.relPath, { forceText: !tab.svgAsSource });
      },

      dismissFormatBanner: async (tabId, permanently = false) => {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === tabId && t.kind === "file"
              ? { ...t, bannerDismissed: true }
              : t,
          ),
        }));
        if (permanently) {
          await useAppConfigStore
            .getState()
            .updateSettings({ showUnformattedBanner: false });
        }
      },

      reloadFileWithEncoding: async (tabId, encoding) => {
        const tab = get().tabs.find((t) => t.id === tabId);
        if (!tab || tab.kind !== "file") return;
        await get().openFile(tab.relPath, {
          encodingOverride: encoding,
          forceText: tab.svgAsSource,
        });
      },

      handleExternalFsChanges: async (paths, fullRefresh = false) => {
        get().bumpTreeRefresh();
        const changedSet = new Set(paths.map((p) => p.replace(/\\/g, "/")));

        for (const tab of get().tabs) {
          if (tab.kind === "diff" && (fullRefresh || changedSet.has(tab.relPath))) {
            set((s) => ({
              tabs: s.tabs.map((t) =>
                t.id === tab.id && t.kind === "diff"
                  ? { ...t, revisionNonce: t.revisionNonce + 1 }
                  : t,
              ),
            }));
            continue;
          }
          if (tab.kind !== "file" || (!fullRefresh && !changedSet.has(tab.relPath))) continue;

          try {
            const disk = await api.fsReadFile(
              scope,
              tab.relPath,
              tab.encoding,
              tab.svgAsSource,
            );
            if (
              Math.abs(disk.mtimeMs - tab.mtimeMs) < 1200 &&
              (disk.text ?? "") === tab.savedText
            ) {
              continue;
            }
            const isDirty =
              tab.content?.kind === "text" && tab.currentText !== tab.savedText;
            if (!isDirty) {
              const text = disk.text ?? "";
              set((s) => ({
                tabs: s.tabs.map((t) =>
                  t.id === tab.id && t.kind === "file"
                    ? {
                        ...t,
                        content: disk,
                        currentText: text,
                        savedText: text,
                        mtimeMs: disk.mtimeMs,
                        encoding: disk.encoding,
                        eol: disk.eol,
                        deletedExternally: false,
                      }
                    : t,
                ),
              }));
              syncDirtyState();
            } else {
              set({ externalConflict: { relPath: tab.relPath, diskContent: disk } });
            }
          } catch (err) {
            const appErr = parseAppError(err);
            if (appErr.code === "NOT_FOUND") {
              set((s) => ({
                tabs: s.tabs.map((t) =>
                  t.id === tab.id && t.kind === "file"
                    ? { ...t, deletedExternally: true }
                    : t,
                ),
              }));
            }
          }
        }
      },

      resolveExternalConflict: (choice) => {
        const conflict = get().externalConflict;
        if (!conflict) return;
        const tabId = `file:${conflict.relPath}`;
        if (choice === "disk") {
          void api.fsDraftDelete(scope, conflict.relPath).catch(() => {});
          const disk = conflict.diskContent;
          const text = disk.text ?? "";
          set((s) => ({
            externalConflict: null,
            tabs: s.tabs.map((t) =>
              t.id === tabId && t.kind === "file"
                ? {
                    ...t,
                    content: disk,
                    currentText: text,
                    savedText: text,
                    mtimeMs: disk.mtimeMs,
                    encoding: disk.encoding,
                    eol: disk.eol,
                    deletedExternally: false,
                  }
                : t,
            ),
          }));
          syncDirtyState();
        } else {
          set((s) => ({
            externalConflict: null,
            tabs: s.tabs.map((t) =>
              t.id === tabId && t.kind === "file"
                ? { ...t, mtimeMs: conflict.diskContent.mtimeMs }
                : t,
            ),
          }));
        }
      },

      // Commit panel actions
      setGroupBy: (patch) => {
        set((s) => ({ groupBy: { ...s.groupBy, ...patch } }));
        get().persistUi();
      },
      toggleCommitNodeExpanded: (id) => {
        set((s) => {
          const next = new Set(s.commitExpandedNodes);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return { commitExpandedNodes: next };
        });
        get().persistUi();
      },
      setAllCommitNodesExpanded: (ids, expanded) => {
        set((s) => {
          const next = new Set(s.commitExpandedNodes);
          for (const id of ids) {
            if (expanded) next.add(id);
            else next.delete(id);
          }
          return { commitExpandedNodes: next };
        });
        get().persistUi();
      },
      toggleCheckedPaths: (paths, checked) => {
        set((s) => {
          const next = new Set(s.checkedPaths);
          const nextUncheckedAmend = new Set(s.uncheckedAmendFiles);
          const nextPartial = { ...s.partialSelections };
          const amendPathSet = new Set(
            (s.amendInfo?.files ?? []).map((f) => f.path),
          );
          for (const p of paths) {
            delete nextPartial[p];
            if (checked) {
              next.add(p);
              nextUncheckedAmend.delete(p);
            } else {
              next.delete(p);
              if (amendPathSet.has(p)) {
                nextUncheckedAmend.add(p);
              }
            }
          }
          return {
            checkedPaths: next,
            uncheckedAmendFiles: nextUncheckedAmend,
            partialSelections: nextPartial,
          };
        });
      },
      setSelectedChangePath: (selectedChangePath) => set({ selectedChangePath }),
      setCommitMessage: (commitMessage) => {
        set({ commitMessage });
        get().persistUi();
      },
      setAmendMode: async (amend) => {
        if (!amend) {
          set({
            amendMode: false,
            amendInfo: null,
            uncheckedAmendFiles: new Set(),
          });
          return;
        }
        try {
          const info = await api.gitAmendInfo(projectId);
          set((s) => {
            const nextChecked = new Set(s.checkedPaths);
            for (const f of info.files) {
              nextChecked.add(f.path);
            }
            return {
              amendMode: true,
              amendInfo: info,
              uncheckedAmendFiles: new Set(),
              checkedPaths: nextChecked,
              commitMessage: s.commitMessage.trim()
                ? s.commitMessage
                : info.message,
            };
          });
        } catch (err) {
          const appErr = parseAppError(err);
          useNotifications
            .getState()
            .push("warning", appErr.message, appErr.detail ?? undefined);
          set({ amendMode: false });
        }
      },

      executeCommit: async (andPush = false, onOpenPush) => {
        const state = get();
        if (state.isCommitting) return false;
        const msg = state.commitMessage.trim();
        if (!msg) {
          useNotifications.getState().push("warning", "请先填写提交信息");
          return false;
        }

        const entries = state.status?.entries ?? [];
        const fullFiles: { path: string; origPath: string | null }[] = [];
        const partialFiles: {
          path: string;
          origPath: string | null;
          includedLeftLines: number[];
          includedRightLines: number[];
        }[] = [];

        for (const e of entries) {
          const ps = state.partialSelections[e.path];
          if (ps && ps.selectedLines > 0 && ps.selectedLines < ps.totalLines) {
            partialFiles.push({
              path: e.path,
              origPath: e.origPath,
              includedLeftLines: ps.includedLeftLines,
              includedRightLines: ps.includedRightLines,
            });
          } else if (state.checkedPaths.has(e.path)) {
            fullFiles.push({ path: e.path, origPath: e.origPath });
          }
        }

        if (fullFiles.length === 0 && partialFiles.length === 0 && !state.amendMode) {
          useNotifications
            .getState()
            .push("warning", "请至少勾选一个要提交的文件或代码行");
          return false;
        }

        set({ isCommitting: true });
        try {
          const res = await api.gitCommit(projectId, {
            message: msg,
            amend: state.amendMode,
            files: fullFiles,
            uncheckedAmendFiles: [...state.uncheckedAmendFiles],
            partialFiles,
          });
          useNotifications
            .getState()
            .push(
              "success",
              `已提交 ${res.fileCount} 个文件（${res.sha}）：${res.subject}`,
              res.output || undefined,
            );
          await useAppConfigStore.getState().loadCommitHistory();
          set({
            commitMessage: "",
            amendMode: false,
            amendInfo: null,
            uncheckedAmendFiles: new Set(),
            partialSelections: {},
            isCommitting: false,
          });
          get().persistUi();
          if (andPush && onOpenPush) {
            onOpenPush();
          }
          return true;
        } catch (err) {
          const appErr = parseAppError(err);
          useNotifications
            .getState()
            .push("error", appErr.message, appErr.detail ?? undefined);
          set({ isCommitting: false });
          return false;
        }
      },

      setCommitPanelTab: (commitPanelTab) => set({ commitPanelTab }),
      setPartialSelection: (relPath, sel) => {
        set((s) => {
          const nextPartial = { ...s.partialSelections };
          const nextChecked = new Set(s.checkedPaths);
          if (!sel || sel.selectedLines === 0) {
            delete nextPartial[relPath];
            nextChecked.delete(relPath);
          } else if (sel.selectedLines >= sel.totalLines) {
            delete nextPartial[relPath];
            nextChecked.add(relPath);
          } else {
            nextPartial[relPath] = sel;
            nextChecked.add(relPath);
          }
          return { partialSelections: nextPartial, checkedPaths: nextChecked };
        });
      },
      setConflictsModalOpen: (conflictsModalOpen) => set({ conflictsModalOpen }),
      openThreeWayMerge: (mergeTargetPath) => set({ mergeTargetPath }),
      openInteractiveRebase: (interactiveRebaseBaseSha) =>
        set({ interactiveRebaseBaseSha }),

      openRollbackModal: (paths) => set({ rollbackModalPaths: paths }),
      closeRollbackModal: () => set({ rollbackModalPaths: null }),
      executeRollback: async (paths, deleteUntracked) => {
        try {
          await api.gitRollback(projectId, paths, deleteUntracked);
          set({ rollbackModalPaths: null });
          useNotifications
            .getState()
            .push("info", `已回滚 ${paths.length} 个文件`);
          await get().handleExternalFsChanges(paths);
        } catch (err) {
          const appErr = parseAppError(err);
          useNotifications
            .getState()
            .push("error", appErr.message, appErr.detail ?? undefined);
        }
      },

      appendConsoleLog: (ev) =>
        set((s) => ({ consoleLogs: [...s.consoleLogs.slice(-299), ev] })),
      clearConsoleLogs: () => set({ consoleLogs: [] }),
      setActiveTask: (activeTask) =>
        set((s) => {
          if (activeTask && completedTaskIds.has(activeTask.taskId)) {
            return s.activeTask?.taskId === activeTask.taskId
              ? { activeTask: null }
              : {};
          }
          return { activeTask };
        }),
      completeTask: (taskId) => {
        completedTaskIds.add(taskId);
        if (completedTaskIds.size > 32) {
          const oldest = completedTaskIds.values().next().value;
          if (oldest !== undefined) completedTaskIds.delete(oldest);
        }
        set((s) =>
          s.activeTask?.taskId === taskId ? { activeTask: null } : {},
        );
      },
      updateTaskProgress: (ev) =>
        set((s) =>
          s.activeTask && s.activeTask.taskId === ev.taskId
            ? { activeTask: { ...s.activeTask, progress: ev } }
            : {},
        ),

      hasUnsavedChanges: () => get().getDirtyTabs().length > 0,

      getDirtyTabs: () =>
        get().tabs.filter(
          (t): t is FileTab =>
            t.kind === "file" &&
            t.content?.kind === "text" &&
            t.currentText !== t.savedText,
        ),

      persistUi: () => {
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
          persistTimer = null;
          const s = get();
          if (!s.projectInfo) return;
          const markdownModes: Record<string, "source" | "split" | "preview"> = {};
          const fileLanguages: Record<string, string> = {};
          const openTabs: string[] = [];
          for (const tab of s.tabs) {
            if (tab.kind === "file") {
              openTabs.push(tab.relPath);
              if (tab.markdownModeCustomized) {
                markdownModes[tab.relPath] = tab.markdownMode;
              }
              if (tab.languageOverride) {
                fileLanguages[tab.relPath] = tab.languageOverride;
              }
            }
          }
          const ui: ProjectUiState = {
            openTabs,
            activeTabId: s.activeTabId,
            expandedDirs: [...s.expandedDirs],
            commitExpandedNodes: [...s.commitExpandedNodes],
            groupBy: s.groupBy,
            bottomPanel: s.bottomPanel,
            gitBottomTab: s.gitBottomTab,
            bottomHeight: s.bottomHeight,
            commitMessageDraft: s.commitMessage,
            markdownModes,
            fileLanguages,
            alwaysSelectOpenFile: s.alwaysSelectOpenFile,
            showDiffPreview: s.showDiffPreview,
            favoriteBranches: s.favoriteBranches,
            recentBranches: s.recentBranches,
            recentFiles: s.recentFiles,
          };
          void api.projectUiSave(projectId, ui).catch(() => {});
        }, 350);
      },
    };
  });

  projectStoreCleanups.set(store, disposeTimers);
  return store;
}

// Per-project store registry (Spec 6.4)
const projectStores = new Map<string, ProjectStoreApi>();
const projectStoreCleanups = new WeakMap<ProjectStoreApi, () => void>();

export function getOrCreateProjectStore(projectId: string): ProjectStoreApi {
  let store = projectStores.get(projectId);
  if (!store) {
    store = createProjectStore(projectId);
    projectStores.set(projectId, store);
  }
  return store;
}

export function getProjectStore(projectId: string): ProjectStoreApi | undefined {
  return projectStores.get(projectId);
}

export function getAllProjectStores(): Map<string, ProjectStoreApi> {
  return projectStores;
}

export function destroyProjectStore(projectId: string): void {
  const store = projectStores.get(projectId);
  if (store) {
    projectStores.delete(projectId);
    projectStoreCleanups.get(store)?.();
    projectStoreCleanups.delete(store);
    disposeProjectModels(projectId);
    useDirtyRegistry.getState().clearProject(projectId);
  }
}

export function clearAllProjectStores(): void {
  for (const pid of [...projectStores.keys()]) {
    destroyProjectStore(pid);
  }
  useGlobalTabsStore.getState().clear();
}
