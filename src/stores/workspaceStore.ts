import { create } from "zustand";
import { useStore } from "zustand";
import { api, parseAppError } from "@/ipc/client";
import {
  isFileRef,
  isProjectRef,
  type EntryRef,
  type GitEnv,
  type OpenResult,
  type ProjectInfo,
  type WorkspaceState,
} from "@/ipc/types";
import { applyDocumentTheme, applyDocumentUiFontSize } from "@/theme/themeUtils";
import { useAppConfigStore } from "./appConfigStore";
import {
  makeLooseTabKey,
  makeProjectTabKey,
  useGlobalTabsStore,
  type GlobalTab,
} from "./globalTabsStore";
import { useLooseFileStore } from "./looseFileStore";
import { useNotifications } from "./notifications";
import {
  destroyProjectStore,
  getAllProjectStores,
  getOrCreateProjectStore,
  getProjectStore,
  type ProjectInstanceState,
  type ProjectStoreApi,
} from "./projectStoreFactory";

export interface BranchesPopupAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
  placement: "below" | "above";
}

export interface DirtyExitItem {
  kind: "project" | "file";
  groupName: string;
  label: string;
  projectId?: string;
  tabId?: string;
  fileId?: string;
}

/**
 * Pure single-source-of-truth selector for Git UI visibility (Design Rule 11 & Spec 4.11).
 */
export function computeGitAvailable(params: {
  gitEnv: GitEnv | null;
  active: EntryRef | null;
  activeProjectKind: string | null | undefined;
}): boolean {
  if (!params.gitEnv?.available) return false;
  if (!isProjectRef(params.active)) return false;
  return params.activeProjectKind === "git";
}

interface WorkspaceStoreState {
  workspace: WorkspaceState;
  initialized: boolean;

  // Left panel mode: "sidebar" (Project+Files accordion), "commit" (Git Commit panel), or null (collapsed)
  leftPanel: "sidebar" | "commit" | null;
  /** Which project's file tree is currently expanded in the accordion sidebar (at most one at a time). */
  expandedProjectId: string | null;

  // Global modals
  pushDialogOpen: boolean;
  updateDialogOpen: boolean;
  pullDialogOpen: boolean;
  cloneDialogOpen: boolean;
  branchesPopupOpen: boolean;
  branchesPopupAnchor: BranchesPopupAnchor | null;
  recentFilesOpen: boolean;
  vcsPopupOpen: boolean;
  pushRejectedPrompt: { projectId: string; output: string } | null;
  smartCheckoutPrompt: {
    projectId: string;
    target: string;
    isRemote: boolean;
    detach: boolean;
    output: string;
  } | null;
  findFileOpen: boolean;
  settingsOpen: boolean;
  gitInitModalProjectId: string | null;
  exitConfirmItems: DirtyExitItem[] | null;
  /** Bumped whenever active project store is ready so consumers re-bind cleanly */
  activeStoreVersion: number;

  // Actions
  initWorkspace: () => Promise<void>;
  setWorkspaceDirect: (ws: WorkspaceState) => void;
  setLeftPanel: (panel: "sidebar" | "commit" | null) => void;
  setSidebarWidth: (width: number) => void;
  toggleProjectsCollapsed: () => void;
  toggleFilesCollapsed: () => void;
  setFilesFirst: (filesFirst: boolean) => void;
  toggleExpandedProject: (projectId: string) => void;

  activateEntry: (
    entry: EntryRef | null,
    opts?: {
      openFileRelPath?: string;
      activateTabId?: string;
      forceExpand?: boolean;
    },
  ) => Promise<void>;
  activateGlobalTab: (key: string) => Promise<void>;
  closeGlobalTabs: (keys: string[]) => Promise<void>;
  handleOpenResults: (results: OpenResult[]) => Promise<void>;
  openPaths: (paths: string[]) => Promise<void>;
  pickFolder: () => Promise<void>;
  pickFiles: () => Promise<void>;
  createTempFile: () => Promise<void>;
  renameTempFile: (fileId: string, newName: string) => Promise<void>;
  removeEntry: (entry: EntryRef) => Promise<void>;
  reorderEntries: (group: "projects" | "files", ids: string[]) => Promise<void>;
  relocateEntry: (entry: EntryRef, newPath?: string) => Promise<void>;
  openRepoRoot: (projectId: string) => Promise<void>;
  cycleActiveEntry: (delta: 1 | -1) => Promise<void>;

  // Modals
  setPushDialogOpen: (open: boolean) => void;
  setUpdateDialogOpen: (open: boolean) => void;
  setPullDialogOpen: (open: boolean) => void;
  setCloneDialogOpen: (open: boolean) => void;
  setBranchesPopupOpen: (open: boolean, anchor?: BranchesPopupAnchor | null) => void;
  setRecentFilesOpen: (open: boolean) => void;
  setVcsPopupOpen: (open: boolean) => void;
  setPushRejectedPrompt: (prompt: { projectId: string; output: string } | null) => void;
  setSmartCheckoutPrompt: (
    prompt: {
      projectId: string;
      target: string;
      isRemote: boolean;
      detach: boolean;
      output: string;
    } | null,
  ) => void;
  setFindFileOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  openGitInitModal: (projectId: string) => void;
  closeGitInitModal: () => void;
  collectAllDirtyItems: () => DirtyExitItem[];
  collectBlockingGitDirtyItems: () => DirtyExitItem[];
  setExitConfirmItems: (items: DirtyExitItem[] | null) => void;
  saveAllDirtyAcrossWorkspace: () => Promise<boolean>;
  flushAllWorkspaceState: () => Promise<void>;

  // Event handlers (called by MainWindow event listeners)
  handleProjectKindChanged: (projectId: string, info: ProjectInfo) => void;
  handleProjectUnloaded: (projectId: string) => void;
}

const DEFAULT_WORKSPACE: WorkspaceState = {
  version: 1,
  projects: [],
  files: [],
  active: null,
  sidebarWidth: 280,
  projectsCollapsed: false,
  filesCollapsed: false,
  filesFirst: false,
};

let sidebarPersistTimer: ReturnType<typeof setTimeout> | null = null;

function fileBaseName(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || p;
}

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => ({
  workspace: DEFAULT_WORKSPACE,
  initialized: false,

  leftPanel: "sidebar",
  expandedProjectId: null,

  pushDialogOpen: false,
  updateDialogOpen: false,
  pullDialogOpen: false,
  cloneDialogOpen: false,
  branchesPopupOpen: false,
  branchesPopupAnchor: null,
  recentFilesOpen: false,
  vcsPopupOpen: false,
  pushRejectedPrompt: null,
  smartCheckoutPrompt: null,
  findFileOpen: false,
  settingsOpen: false,
  gitInitModalProjectId: null,
  exitConfirmItems: null,
  activeStoreVersion: 0,

  initWorkspace: async () => {
    try {
      const [settings, gitEnv, ws, history, pending] = await Promise.all([
        api.settingsGet(),
        api.gitenvGet(),
        api.workspaceGet(),
        api.gitCommitMessages(),
        api.workspaceTakePendingResults(),
      ]);

      applyDocumentTheme(settings.theme);
      applyDocumentUiFontSize(settings.uiFontSize);
      const cfg = useAppConfigStore.getState();
      cfg.setSettingsDirect(settings);
      cfg.setCommitHistory(history);
      cfg.setGitEnv(gitEnv, {
        notify: true,
        onOpenSettings: () => get().setSettingsOpen(true),
      });

      set({
        workspace: ws,
        expandedProjectId: isProjectRef(ws.active) ? ws.active.project : null,
        initialized: true,
      });

      useGlobalTabsStore.getState().hydrateFromStorage(ws);

      if (pending.length > 0) {
        await get().handleOpenResults(pending);
      }

      if (ws.active) {
        await get().activateEntry(ws.active, { forceExpand: true });
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", "初始化工作区失败", appErr.detail ?? appErr.message);
    }
  },

  setWorkspaceDirect: (ws) => {
    set((s) => {
      let nextExpanded = s.expandedProjectId;
      if (
        nextExpanded &&
        !ws.projects.some((p) => p.id === nextExpanded)
      ) {
        nextExpanded = isProjectRef(ws.active) ? ws.active.project : null;
      }
      return { workspace: ws, expandedProjectId: nextExpanded };
    });
    useGlobalTabsStore.getState().pruneMissingEntries(ws);
  },

  setLeftPanel: (panel) => {
    set({ leftPanel: panel });
    if (panel === "commit") {
      const active = get().workspace.active;
      if (isProjectRef(active)) {
        const store = getProjectStore(active.project);
        if (store?.getState().projectInfo?.kind === "git") {
          void store
            .getState()
            .flushPendingEdits()
            .then(() => store.getState().refreshStatus());
        }
      }
    }
  },

  setSidebarWidth: (width) => {
    const clamped = Math.max(200, Math.min(480, Math.round(width)));
    set((s) => ({ workspace: { ...s.workspace, sidebarWidth: clamped } }));
    if (sidebarPersistTimer) clearTimeout(sidebarPersistTimer);
    sidebarPersistTimer = setTimeout(() => {
      void api.workspaceSetSidebarUi({ sidebarWidth: clamped }).catch(() => {});
    }, 300);
  },

  toggleProjectsCollapsed: () => {
    const next = !get().workspace.projectsCollapsed;
    set((s) => ({ workspace: { ...s.workspace, projectsCollapsed: next } }));
    void api.workspaceSetSidebarUi({ projectsCollapsed: next }).catch(() => {});
  },

  toggleFilesCollapsed: () => {
    const next = !get().workspace.filesCollapsed;
    set((s) => ({ workspace: { ...s.workspace, filesCollapsed: next } }));
    void api.workspaceSetSidebarUi({ filesCollapsed: next }).catch(() => {});
  },

  setFilesFirst: (filesFirst) => {
    if (get().workspace.filesFirst === filesFirst) return;
    set((s) => ({ workspace: { ...s.workspace, filesFirst } }));
    void api.workspaceSetSidebarUi({ filesFirst }).catch(() => {});
  },

  toggleExpandedProject: (projectId) => {
    set((s) => ({
      expandedProjectId: s.expandedProjectId === projectId ? null : projectId,
    }));
  },

  activateEntry: async (entry, opts) => {
    if (!entry) {
      await api.workspaceSetActive(null).catch(() => {});
      set((s) => ({
        workspace: { ...s.workspace, active: null },
        expandedProjectId: null,
      }));
      return;
    }

    if (isProjectRef(entry)) {
      const pid = entry.project;
      const projMeta = get().workspace.projects.find((p) => p.id === pid);
      if (projMeta?.missing) {
        set((s) => ({
          workspace: { ...s.workspace, active: entry },
          expandedProjectId: null,
          leftPanel: s.leftPanel === "commit" ? "sidebar" : s.leftPanel,
        }));
        await api.workspaceSetActive(entry).catch(() => {});
        return;
      }

      try {
        await api.workspaceSetActive(entry);
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications
          .getState()
          .push("error", appErr.message, appErr.detail ?? undefined);
        return;
      }

      const store = getOrCreateProjectStore(pid);
      await store.getState().init();

      let tabAlreadyActivated = false;
      if (
        opts?.activateTabId &&
        store.getState().tabs.some((t) => t.id === opts.activateTabId)
      ) {
        store.getState().setActiveTab(opts.activateTabId);
        tabAlreadyActivated = true;
      }

      const info = store.getState().projectInfo;
      const gitOk = computeGitAvailable({
        gitEnv: useAppConfigStore.getState().gitEnv,
        active: entry,
        activeProjectKind: info?.kind,
      });

      set((s) => ({
        workspace: { ...s.workspace, active: entry },
        expandedProjectId: opts?.forceExpand === false ? s.expandedProjectId : pid,
        leftPanel: !gitOk && s.leftPanel === "commit" ? "sidebar" : s.leftPanel,
        activeStoreVersion: s.activeStoreVersion + 1,
      }));

      if (opts?.openFileRelPath && !tabAlreadyActivated) {
        await store.getState().openFile(opts.openFileRelPath);
      }
      return;
    }

    if (isFileRef(entry)) {
      const fid = entry.file;
      try {
        await api.workspaceSetActive(entry);
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications
          .getState()
          .push("error", appErr.message, appErr.detail ?? undefined);
        return;
      }

      useGlobalTabsStore.getState().upsertLooseTab(fid);

      set((s) => ({
        workspace: { ...s.workspace, active: entry },
        leftPanel: s.leftPanel === "commit" ? "sidebar" : s.leftPanel,
      }));

      const meta = get().workspace.files.find((f) => f.id === fid);
      if (meta && !meta.missing) {
        await useLooseFileStore
          .getState()
          .openLooseFile(fid, {
            name: meta.name,
            path: meta.path,
            temporary: Boolean(meta.temporary),
          });
      }
    }
  },

  activateGlobalTab: async (key) => {
    const tab = useGlobalTabsStore.getState().tabs.find((t) => t.key === key);
    if (!tab) return;

    const curActive = get().workspace.active;
    if (tab.kind === "looseFile") {
      if (isProjectRef(curActive)) {
        const prevStore = getProjectStore(curActive.project);
        if (prevStore?.getState().hasUnsavedChanges()) {
          void prevStore.getState().flushPendingEdits();
        }
      } else if (isFileRef(curActive) && curActive.file !== tab.fileId) {
        void useLooseFileStore.getState().flushDraft(curActive.file);
      }
      await get().activateEntry({ file: tab.fileId });
      return;
    }

    if (isFileRef(curActive)) {
      void useLooseFileStore.getState().flushDraft(curActive.file);
    } else if (isProjectRef(curActive) && curActive.project !== tab.projectId) {
      const prevStore = getProjectStore(curActive.project);
      if (prevStore?.getState().hasUnsavedChanges()) {
        void prevStore.getState().flushPendingEdits();
      }
    }

    const existingStore = getProjectStore(tab.projectId);
    const sameProject =
      isProjectRef(curActive) && curActive.project === tab.projectId;
    if (sameProject && existingStore) {
      if (existingStore.getState().tabs.some((t) => t.id === tab.tabId)) {
        existingStore.getState().setActiveTab(tab.tabId);
      } else if (tab.tabKind === "file") {
        await existingStore.getState().openFile(tab.relPath);
      }
      return;
    }

    await get().activateEntry(
      { project: tab.projectId },
      {
        activateTabId: tab.tabId,
        openFileRelPath: tab.tabKind === "file" ? tab.relPath : undefined,
        forceExpand: true,
      },
    );
  },

  closeGlobalTabs: async (keys) => {
    if (keys.length === 0) return;
    const keySet = new Set(keys);
    const allTabs = useGlobalTabsStore.getState().tabs;
    const targetTabs = allTabs.filter((t) => keySet.has(t.key));
    if (targetTabs.length === 0) return;

    const curActive = get().workspace.active;
    let currentActiveKey: string | null = null;
    if (isFileRef(curActive)) {
      currentActiveKey = makeLooseTabKey(curActive.file);
    } else if (isProjectRef(curActive)) {
      const curStore = getProjectStore(curActive.project);
      const curTabId = curStore?.getState().activeTabId ?? null;
      if (curTabId) {
        currentActiveKey = makeProjectTabKey(curActive.project, curTabId);
      }
    }

    const closingActive = Boolean(currentActiveKey && keySet.has(currentActiveKey));

    let fallbackTab: GlobalTab | null = null;
    if (closingActive) {
      const anchorIdx = allTabs.findIndex((t) => t.key === currentActiveKey);
      const remaining = allTabs.filter((t) => !keySet.has(t.key));
      if (remaining.length > 0) {
        fallbackTab =
          remaining[Math.min(Math.max(anchorIdx, 0), remaining.length - 1)];
      }
    }

    const dirtyByProject = new Map<string, string[]>();

    for (const tab of targetTabs) {
      if (tab.kind === "looseFile") {
        void useLooseFileStore.getState().flushDraft(tab.fileId);
        useGlobalTabsStore.getState().removeLooseTab(tab.fileId);
      } else {
        const store = getProjectStore(tab.projectId);
        if (!store) {
          useGlobalTabsStore.getState().removeProjectTab(tab.projectId, tab.tabId);
          continue;
        }
        const liveTab = store.getState().tabs.find((x) => x.id === tab.tabId);
        if (!liveTab) {
          useGlobalTabsStore.getState().removeProjectTab(tab.projectId, tab.tabId);
          continue;
        }
        const isDirty =
          liveTab.kind === "file" &&
          liveTab.content?.kind === "text" &&
          liveTab.currentText !== liveTab.savedText;
        if (isDirty) {
          const list = dirtyByProject.get(tab.projectId) ?? [];
          list.push(tab.tabId);
          dirtyByProject.set(tab.projectId, list);
        } else {
          store.getState().forceCloseTab(tab.tabId);
        }
      }
    }

    if (dirtyByProject.size > 0) {
      const firstDirty = dirtyByProject.entries().next().value;
      if (firstDirty) {
        const [dirtyProjectId, dirtyTabIds] = firstDirty;
        const activeNow = get().workspace.active;
        if (!isProjectRef(activeNow) || activeNow.project !== dirtyProjectId) {
          await get().activateEntry(
            { project: dirtyProjectId },
            { forceExpand: true },
          );
        }
        const dirtyStore = getProjectStore(dirtyProjectId);
        dirtyStore?.getState().requestCloseTabs(dirtyTabIds);
      }
      return;
    }

    if (closingActive) {
      if (fallbackTab) {
        await get().activateGlobalTab(fallbackTab.key);
      } else if (isFileRef(get().workspace.active)) {
        await get().activateEntry(null);
      }
    }
  },

  handleOpenResults: async (results) => {
    let lastProject: { id: string; relPath?: string } | null = null;
    let lastLooseId: string | null = null;

    for (const r of results) {
      if (r.kind === "project") {
        lastProject = { id: r.id };
        lastLooseId = null;
      } else if (r.kind === "projectFile") {
        lastProject = { id: r.id, relPath: r.relPath };
        lastLooseId = null;
      } else if (r.kind === "looseFile") {
        lastLooseId = r.id;
        lastProject = null;
      } else if (r.kind === "external") {
        if (r.reason === "notFound") {
          useNotifications
            .getState()
            .push("warning", `路径不存在：${r.path}`);
        } else if (r.reason === "office") {
          const name = fileBaseName(r.path);
          useNotifications.getState().push(
            "info",
            `「${name}」建议使用系统默认程序打开`,
            undefined,
            {
              persistent: true,
              actions: [
                {
                  label: "用默认程序打开",
                  primary: true,
                  onClick: async () => {
                    try {
                      await api.workspaceOpenExternal(r.path);
                    } catch (err) {
                      const e = parseAppError(err);
                      useNotifications
                        .getState()
                        .push("error", e.message, e.detail ?? undefined);
                    }
                  },
                },
              ],
            },
          );
        }
      }
    }

    // Refresh workspace snapshot so newly added entries are in state before activating
    const latestWs = await api.workspaceGet();
    set({ workspace: latestWs });

    for (const r of results) {
      if (r.kind === "looseFile") {
        useGlobalTabsStore.getState().upsertLooseTab(r.id);
      }
    }

    if (lastProject) {
      await get().activateEntry(
        { project: lastProject.id },
        { openFileRelPath: lastProject.relPath, forceExpand: true },
      );
    } else if (lastLooseId) {
      await get().activateEntry({ file: lastLooseId });
    }
  },

  openPaths: async (paths) => {
    if (paths.length === 0) return;
    try {
      const results = await api.workspaceOpenPaths(paths);
      await get().handleOpenResults(results);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  pickFolder: async () => {
    try {
      const results = await api.workspacePickFolder();
      if (results.length > 0) {
        await get().handleOpenResults(results);
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  pickFiles: async () => {
    try {
      const results = await api.workspacePickFiles();
      if (results.length > 0) {
        await get().handleOpenResults(results);
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  createTempFile: async () => {
    try {
      const entry = await api.workspaceCreateTempFile();
      const latestWs = await api.workspaceGet();
      set({ workspace: latestWs });
      await get().activateEntry({ file: entry.id });
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  renameTempFile: async (fileId, newName) => {
    try {
      const updated = await api.workspaceRenameTempFile(fileId, newName);
      set((s) => ({
        workspace: {
          ...s.workspace,
          files: s.workspace.files.map((f) => (f.id === fileId ? updated : f)),
        },
      }));
      useLooseFileStore.getState().renameSession(fileId, updated.name);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  removeEntry: async (entry) => {
    // Warn if unsaved changes exist before removing from sidebar (F-PRJ-08)
    if (isProjectRef(entry)) {
      const store = getProjectStore(entry.project);
      if (store && store.getState().hasUnsavedChanges()) {
        const ok = window.confirm(
          "该项目存在尚未保存的文件修改，确定要从列表移除并放弃未保存修改吗？（不会删除磁盘文件）",
        );
        if (!ok) return;
      }
      destroyProjectStore(entry.project);
      useGlobalTabsStore.getState().removeProjectTabs(entry.project);
    } else if (isFileRef(entry)) {
      const meta = get().workspace.files.find((f) => f.id === entry.file);
      if (useLooseFileStore.getState().isDirty(entry.file)) {
        const msg = meta?.temporary
          ? `临时文件「${meta.name}」尚未保存到磁盘，确定要关闭并丢弃内容吗？`
          : "该文件存在尚未保存的修改，确定要从列表移除并放弃未保存修改吗？（不会删除磁盘文件）";
        const ok = window.confirm(msg);
        if (!ok) return;
      }
      useLooseFileStore.getState().removeSession(entry.file);
      useGlobalTabsStore.getState().removeLooseTab(entry.file);
    }

    try {
      await api.workspaceRemove(entry);
      const ws = await api.workspaceGet();
      set({ workspace: ws });
      if (ws.active) {
        await get().activateEntry(ws.active, { forceExpand: true });
      } else {
        set({ expandedProjectId: null });
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  reorderEntries: async (group, ids) => {
    // Optimistically update local order immediately for crisp drag feedback
    set((s) => {
      if (group === "projects") {
        const map = new Map(s.workspace.projects.map((p) => [p.id, p]));
        const next = ids
          .map((id) => map.get(id))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        for (const p of s.workspace.projects) {
          if (!ids.includes(p.id)) next.push(p);
        }
        return { workspace: { ...s.workspace, projects: next } };
      }
      const map = new Map(s.workspace.files.map((f) => [f.id, f]));
      const next = ids
        .map((id) => map.get(id))
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      for (const f of s.workspace.files) {
        if (!ids.includes(f.id)) next.push(f);
      }
      return { workspace: { ...s.workspace, files: next } };
    });
    try {
      await api.workspaceReorder(group, ids);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  relocateEntry: async (entry, newPath) => {
    try {
      const ws = await api.workspaceRelocate(entry, newPath ?? null);
      set({ workspace: ws });
      if (isProjectRef(entry)) {
        destroyProjectStore(entry.project);
        if (
          isProjectRef(ws.active) &&
          ws.active.project === entry.project
        ) {
          await get().activateEntry(entry, { forceExpand: true });
        }
      } else if (isFileRef(entry)) {
        const meta = ws.files.find((f) => f.id === entry.file);
        if (meta && !meta.missing) {
          await useLooseFileStore
            .getState()
            .openLooseFile(
              entry.file,
              { name: meta.name, path: meta.path },
              { reload: true },
            );
        }
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  openRepoRoot: async (projectId) => {
    const store = getProjectStore(projectId);
    if (store && store.getState().hasUnsavedChanges()) {
      const ok = window.confirm(
        "当前项目存在未保存的文件，切换为仓库根目录前是否先保存全部？点击「确定」将保存并切换。",
      );
      if (!ok) return;
      const saved = await store.getState().saveAllTabs();
      if (!saved) return;
    }
    try {
      destroyProjectStore(projectId);
      useGlobalTabsStore.getState().removeProjectTabs(projectId);
      const nextEntry = await api.projectOpenRepoRoot(projectId);
      const ws = await api.workspaceGet();
      set({ workspace: ws });
      await get().activateEntry({ project: nextEntry.id }, { forceExpand: true });
      useNotifications
        .getState()
        .push("info", `已切换到仓库根目录：${nextEntry.name}`);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  },

  cycleActiveEntry: async (delta) => {
    const { projects, files, active, filesFirst } = get().workspace;
    const projectRefs = projects.map((p): EntryRef => ({ project: p.id }));
    const fileRefs = files.map((f): EntryRef => ({ file: f.id }));
    const ordered: EntryRef[] = filesFirst
      ? [...fileRefs, ...projectRefs]
      : [...projectRefs, ...fileRefs];
    if (ordered.length === 0) return;

    const curIdx = ordered.findIndex((item) => {
      if (!active) return false;
      if ("project" in item && "project" in active) {
        return item.project === active.project;
      }
      if ("file" in item && "file" in active) {
        return item.file === active.file;
      }
      return false;
    });
    const nextIdx =
      curIdx === -1
        ? 0
        : (curIdx + delta + ordered.length) % ordered.length;
    await get().activateEntry(ordered[nextIdx], { forceExpand: true });
  },

  setPushDialogOpen: (pushDialogOpen) => {
    if (pushDialogOpen) {
      const active = get().workspace.active;
      if (isProjectRef(active)) {
        const store = getProjectStore(active.project);
        if (store?.getState().projectInfo?.kind === "git") {
          void store.getState().flushPendingEdits();
        }
      }
    }
    set({ pushDialogOpen });
  },
  setUpdateDialogOpen: (updateDialogOpen) => {
    if (updateDialogOpen) {
      const active = get().workspace.active;
      if (isProjectRef(active)) {
        const store = getProjectStore(active.project);
        if (store?.getState().projectInfo?.kind === "git") {
          void store.getState().flushPendingEdits();
        }
      }
    }
    set({ updateDialogOpen });
  },
  setPullDialogOpen: (pullDialogOpen) => {
    if (pullDialogOpen) {
      const active = get().workspace.active;
      if (isProjectRef(active)) {
        const store = getProjectStore(active.project);
        if (store?.getState().projectInfo?.kind === "git") {
          void store.getState().flushPendingEdits();
        }
      }
    }
    set({ pullDialogOpen });
  },
  setCloneDialogOpen: (cloneDialogOpen) => set({ cloneDialogOpen }),
  setBranchesPopupOpen: (branchesPopupOpen, anchor) => {
    if (branchesPopupOpen) {
      const active = get().workspace.active;
      if (isProjectRef(active)) {
        const store = getProjectStore(active.project);
        if (store?.getState().projectInfo?.kind === "git") {
          void store.getState().flushPendingEdits();
        }
      }
      set({ branchesPopupOpen: true, branchesPopupAnchor: anchor ?? null });
    } else {
      set({ branchesPopupOpen: false, branchesPopupAnchor: null });
    }
  },
  setRecentFilesOpen: (recentFilesOpen) => set({ recentFilesOpen }),
  setVcsPopupOpen: (vcsPopupOpen) => set({ vcsPopupOpen }),
  setPushRejectedPrompt: (pushRejectedPrompt) => set({ pushRejectedPrompt }),
  setSmartCheckoutPrompt: (smartCheckoutPrompt) => set({ smartCheckoutPrompt }),
  setFindFileOpen: (findFileOpen) => set({ findFileOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  openGitInitModal: (projectId) => set({ gitInitModalProjectId: projectId }),
  closeGitInitModal: () => set({ gitInitModalProjectId: null }),

  collectAllDirtyItems: () => {
    const items: DirtyExitItem[] = [];
    const { projects } = get().workspace;
    const projNameMap = new Map(projects.map((p) => [p.id, p.name]));

    for (const [pid, store] of getAllProjectStores().entries()) {
      const dirtyTabs = store.getState().getDirtyTabs();
      for (const tab of dirtyTabs) {
        items.push({
          kind: "project",
          groupName: projNameMap.get(pid) ?? store.getState().projectInfo?.name ?? pid,
          label: tab.relPath,
          projectId: pid,
          tabId: tab.id,
        });
      }
    }

    for (const session of useLooseFileStore.getState().getDirtySessions()) {
      items.push({
        kind: "file",
        groupName: "独立文件",
        label: session.path,
        fileId: session.fileId,
      });
    }
    return items;
  },

  collectBlockingGitDirtyItems: () => {
    const items: DirtyExitItem[] = [];
    const { projects } = get().workspace;
    const projNameMap = new Map(projects.map((p) => [p.id, p.name]));

    for (const [pid, store] of getAllProjectStores().entries()) {
      if (store.getState().projectInfo?.kind !== "git") continue;
      const dirtyTabs = store.getState().getDirtyTabs();
      for (const tab of dirtyTabs) {
        items.push({
          kind: "project",
          groupName: projNameMap.get(pid) ?? store.getState().projectInfo?.name ?? pid,
          label: tab.relPath,
          projectId: pid,
          tabId: tab.id,
        });
      }
    }
    return items;
  },

  setExitConfirmItems: (exitConfirmItems) => set({ exitConfirmItems }),

  saveAllDirtyAcrossWorkspace: async () => {
    let allOk = true;
    for (const store of getAllProjectStores().values()) {
      if (store.getState().hasUnsavedChanges()) {
        const ok = await store.getState().saveAllTabs();
        if (!ok) allOk = false;
      }
    }
    const looseOk = await useLooseFileStore.getState().saveAllDirtyLooseFiles();
    return allOk && looseOk;
  },

  flushAllWorkspaceState: async () => {
    await Promise.all([
      ...[...getAllProjectStores().values()].map((store) =>
        store.getState().flushPendingEdits().catch(() => false),
      ),
      useLooseFileStore.getState().flushAllDrafts().catch(() => {}),
    ]);
  },

  handleProjectKindChanged: (projectId, info) => {
    const store = getProjectStore(projectId);
    if (store) {
      store.getState().setProjectInfo(info);
      store.getState().bumpTreeRefresh();
    }
    const active = get().workspace.active;
    if (isProjectRef(active) && active.project === projectId) {
      const gitOk = computeGitAvailable({
        gitEnv: useAppConfigStore.getState().gitEnv,
        active,
        activeProjectKind: info.kind,
      });
      set((s) => ({
        leftPanel: !gitOk && s.leftPanel === "commit" ? "sidebar" : s.leftPanel,
        activeStoreVersion: s.activeStoreVersion + 1,
      }));
    }
  },

  handleProjectUnloaded: (projectId) => {
    destroyProjectStore(projectId);
    useGlobalTabsStore.getState().removeProjectDiffTabs(projectId);
  },
}));

/**
 * React hook returning the currently active project's store API (or null if active entry is not a loaded project).
 */
export function useActiveProjectStoreApi(): ProjectStoreApi | null {
  const active = useWorkspaceStore((s) => s.workspace.active);
  useWorkspaceStore((s) => s.activeStoreVersion);
  if (!isProjectRef(active)) return null;
  return getProjectStore(active.project) ?? null;
}

/**
 * Convenience hook selecting a slice from a given `ProjectStoreApi`.
 */
export function useProjectStoreSlice<T>(
  store: ProjectStoreApi,
  selector: (state: ProjectInstanceState) => T,
): T {
  return useStore(store, selector);
}

/**
 * Single unified selector for Git UI visibility (Rule 11 & Spec 4.11).
 * True ONLY when local Git is detected AND the active sidebar entry is a Git project.
 */
export function useGitAvailable(): boolean {
  const gitEnv = useAppConfigStore((s) => s.gitEnv);
  const active = useWorkspaceStore((s) => s.workspace.active);
  const projects = useWorkspaceStore((s) => s.workspace.projects);
  useWorkspaceStore((s) => s.activeStoreVersion);

  const activePid = isProjectRef(active) ? active.project : null;
  const loadedStore = activePid ? getProjectStore(activePid) : undefined;
  const loadedKind = loadedStore?.getState().projectInfo?.kind;
  const sidebarKind = activePid
    ? projects.find((p) => p.id === activePid)?.kind
    : undefined;

  return computeGitAvailable({
    gitEnv,
    active,
    activeProjectKind: loadedKind ?? sidebarKind,
  });
}
