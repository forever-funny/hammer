import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useStore } from "zustand";
import {
  AlertTriangle,
  ChevronDown,
  FolderGit2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, events } from "@/ipc/client";
import { isFileRef, isProjectRef, type LooseFileEntry } from "@/ipc/types";
import { GIT_ONLY_COMMANDS, matchKeyEvent } from "@/keymap/registry";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useAppUpdateStore } from "@/stores/appUpdateStore";
import {
  makeLooseTabKey,
  makeProjectTabKey,
} from "@/stores/globalTabsStore";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { useNotifications } from "@/stores/notifications";
import {
  getProjectStore,
  type FileTab,
  type ProjectStoreApi,
} from "@/stores/projectStoreFactory";
import {
  computeGitAvailable,
  useActiveProjectStoreApi,
  useGitAvailable,
  useWorkspaceStore,
} from "@/stores/workspaceStore";
import { NotificationCenter } from "@/components/NotificationCenter";
import { TitleBar } from "@/windows/project/layout/TitleBar";
import { StatusBar } from "@/windows/project/layout/StatusBar";
import { CommitPanel } from "@/windows/project/commit/CommitPanel";
import { RollbackDialog } from "@/windows/project/commit/RollbackDialog";
import { EditorTabsBar } from "@/windows/project/editor/EditorTabsBar";
import {
  CodeEditorPane,
  type EditorDocumentProps,
} from "@/windows/project/editor/CodeEditorPane";
import {
  buildLooseModelUri,
  buildProjectModelUri,
} from "@/windows/project/editor/monacoModels";
import { ImageViewer } from "@/windows/project/viewers/ImageViewer";
import { BinaryHexViewer } from "@/windows/project/viewers/BinaryHexViewer";
import { LargeFileViewer } from "@/windows/project/viewers/LargeFileViewer";
import { IdeaDiffViewer } from "@/windows/project/diff/IdeaDiffViewer";
import {
  ClipboardDiffModal,
  type ClipboardDiffState,
} from "@/windows/project/diff/ClipboardDiffModal";
import { PushDialog } from "@/windows/project/remote/PushDialog";
import { UpdateProjectDialog } from "@/windows/project/remote/UpdateProjectDialog";
import { GitConsolePanel } from "@/windows/project/console/GitConsolePanel";
import { GitLogPanel } from "@/windows/project/log/GitLogPanel";
import {
  BranchCompareModal,
  BranchesPopup,
  SmartCheckoutDialog,
} from "@/windows/project/branches/BranchesPopup";
import { ConflictsDialog } from "@/windows/project/merge/ConflictsDialog";
import { ThreeWayMergeModal } from "@/windows/project/merge/ThreeWayMergeModal";
import { InteractiveRebaseDialog } from "@/windows/project/merge/InteractiveRebaseDialog";
import { FileHistoryPanel } from "@/windows/project/history/FileHistoryPanel";
import {
  CloneDialog,
  PullDialog,
  PushRejectedDialog,
} from "@/windows/project/remote/PullAndCloneDialogs";
import { FindFileModal } from "@/windows/project/search/FindFileModal";
import { FindInFilesPanel } from "@/windows/project/search/FindInFilesPanel";
import { SettingsDialog } from "@/windows/project/dialogs/SettingsDialog";
import { ProjectModals } from "@/windows/project/dialogs/ProjectModals";
import { RecentFilesModal } from "@/windows/project/dialogs/RecentFilesModal";
import { VcsOperationsPopup } from "@/windows/project/dialogs/VcsOperationsPopup";
import { WorkspaceSidebar } from "./sidebar/WorkspaceSidebar";
import { EmptyStateView } from "./empty-state/EmptyStateView";
import { LooseFileView } from "./loose-file/LooseFileView";
import { GitInitDialog } from "./dialogs/GitInitDialog";
import { ExitConfirmDialog } from "./dialogs/ExitConfirmDialog";

/**
 * Helper hook that subscribes to active project store state when present,
 * avoiding conditional hook violations.
 */
function useActiveProjectSnapshot(store: ProjectStoreApi | null) {
  const dummyStore = useMemo(
    () =>
      ({
        getState: () => null,
        subscribe: () => () => {},
        setState: () => {},
        getInitialState: () => null,
      }) as unknown as ProjectStoreApi,
    [],
  );
  return useStore(store ?? dummyStore, (s) => (store ? s : null));
}

export const MainWindow: React.FC = () => {
  const { t } = useTranslation();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const leftPanel = useWorkspaceStore((s) => s.leftPanel);
  const initWorkspace = useWorkspaceStore((s) => s.initWorkspace);
  const setWorkspaceDirect = useWorkspaceStore((s) => s.setWorkspaceDirect);
  const setLeftPanel = useWorkspaceStore((s) => s.setLeftPanel);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const activateEntry = useWorkspaceStore((s) => s.activateEntry);
  const handleOpenResults = useWorkspaceStore((s) => s.handleOpenResults);
  const openPaths = useWorkspaceStore((s) => s.openPaths);
  const pickFiles = useWorkspaceStore((s) => s.pickFiles);
  const createTempFile = useWorkspaceStore((s) => s.createTempFile);
  const relocateEntry = useWorkspaceStore((s) => s.relocateEntry);
  const removeEntry = useWorkspaceStore((s) => s.removeEntry);
  const openRepoRoot = useWorkspaceStore((s) => s.openRepoRoot);
  const cycleActiveEntry = useWorkspaceStore((s) => s.cycleActiveEntry);
  const setPushDialogOpen = useWorkspaceStore((s) => s.setPushDialogOpen);
  const setUpdateDialogOpen = useWorkspaceStore((s) => s.setUpdateDialogOpen);
  const setPullDialogOpen = useWorkspaceStore((s) => s.setPullDialogOpen);
  const setCloneDialogOpen = useWorkspaceStore((s) => s.setCloneDialogOpen);
  const setBranchesPopupOpen = useWorkspaceStore((s) => s.setBranchesPopupOpen);
  const setRecentFilesOpen = useWorkspaceStore((s) => s.setRecentFilesOpen);
  const setVcsPopupOpen = useWorkspaceStore((s) => s.setVcsPopupOpen);
  const setPushRejectedPrompt = useWorkspaceStore((s) => s.setPushRejectedPrompt);
  const setSmartCheckoutPrompt = useWorkspaceStore((s) => s.setSmartCheckoutPrompt);
  const setFindFileOpen = useWorkspaceStore((s) => s.setFindFileOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const closeGitInitModal = useWorkspaceStore((s) => s.closeGitInitModal);
  const collectBlockingGitDirtyItems = useWorkspaceStore(
    (s) => s.collectBlockingGitDirtyItems,
  );
  const setExitConfirmItems = useWorkspaceStore((s) => s.setExitConfirmItems);
  const saveAllDirtyAcrossWorkspace = useWorkspaceStore(
    (s) => s.saveAllDirtyAcrossWorkspace,
  );
  const flushAllWorkspaceState = useWorkspaceStore(
    (s) => s.flushAllWorkspaceState,
  );
  const handleProjectKindChanged = useWorkspaceStore(
    (s) => s.handleProjectKindChanged,
  );
  const handleProjectUnloaded = useWorkspaceStore(
    (s) => s.handleProjectUnloaded,
  );

  const settings = useAppConfigStore((s) => s.settings);
  const setSettingsDirect = useAppConfigStore((s) => s.setSettingsDirect);
  const setGitEnv = useAppConfigStore((s) => s.setGitEnv);
  const flashStatus = useAppConfigStore((s) => s.flashStatus);

  const looseSessions = useLooseFileStore((s) => s.sessions);

  const activeProjectStore = useActiveProjectStoreApi();
  const activeProjectSnap = useActiveProjectSnapshot(activeProjectStore);
  const gitAvailable = useGitAvailable();

  const [formatTriggerNonce, setFormatTriggerNonce] = useState(0);
  const [diffNavSignal, setDiffNavSignal] = useState<{
    dir: 1 | -1;
    nonce: number;
  } | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [editorToolbarHost, setEditorToolbarHost] = useState<HTMLDivElement | null>(null);
  const [clipboardDiff, setClipboardDiff] = useState<ClipboardDiffState | null>(null);

  const commitMsgInputRef = useRef<HTMLTextAreaElement | null>(null);
  const bypassExitGuardRef = useRef(false);
  const lastGitRedetectAtRef = useRef(0);

  // Initialize workspace & subscribe to ALL backend events routed by projectId / fileId
  useEffect(() => {
    let disposed = false;
    void initWorkspace();
    void useAppUpdateStore.getState().loadCurrentVersion();
    void useAppUpdateStore.getState().checkForUpdates({ silent: true });

    const unlisteners = [
      events.onWorkspaceChanged((ws) => {
        setWorkspaceDirect(ws);
      }),
      events.onWorkspaceActivate((ev) => {
        void activateEntry(ev.entry, {
          openFileRelPath: ev.relPath ?? undefined,
          forceExpand: true,
        });
      }),
      events.onWorkspaceOpenResults((results) => {
        void handleOpenResults(results);
      }),
      events.onProjectKindChanged((ev) => {
        handleProjectKindChanged(ev.projectId, ev.info);
      }),
      events.onProjectUnloaded((ev) => {
        handleProjectUnloaded(ev.projectId);
      }),
      events.onLooseChanged((ev) => {
        void useLooseFileStore
          .getState()
          .handleExternalChange(ev.fileId, ev.kind);
      }),
      events.onGitEnvChanged((env) => {
        setGitEnv(env, {
          notify: true,
          onOpenSettings: () => setSettingsOpen(true),
        });
      }),
      events.onFsChanged((ev) => {
        const store = getProjectStore(ev.projectId);
        if (!store) return;
        void store.getState().handleExternalFsChanges(ev.paths, ev.fullRefresh);
        if (ev.modulesChanged) {
          void api
            .projectInfo(ev.projectId)
            .then((info) => store.getState().setProjectModules(info.modules))
            .catch(() => {});
        }
      }),
      events.onGitStatusChanged((ev) => {
        const store = getProjectStore(ev.projectId);
        store?.getState().setStatusSnapshot(ev.snapshot);
      }),
      events.onGitRefsChanged((ev) => {
        const store = getProjectStore(ev.projectId);
        if (store) {
          store.getState().bumpRefsVersion();
          void store.getState().refreshStatus();
        }
      }),
      events.onGitConsole((ev) => {
        const store = getProjectStore(ev.projectId);
        store?.getState().appendConsoleLog(ev);
      }),
      events.onGitProgress((ev) => {
        const store = getProjectStore(ev.projectId);
        store?.getState().updateTaskProgress(ev);
      }),
      events.onGitTaskDone((ev) => {
        const store = getProjectStore(ev.projectId);
        store?.getState().completeTask(ev.taskId);
        if (!ev.ok && ev.action === "push" && ev.rejectedNonFf) {
          setPushRejectedPrompt({ projectId: ev.projectId, output: ev.output });
          return;
        }
        if (
          !ev.ok &&
          ev.action === "checkout" &&
          ev.conflictLocalChanges &&
          ev.checkoutTarget
        ) {
          setSmartCheckoutPrompt({
            projectId: ev.projectId,
            target: ev.checkoutTarget,
            isRemote: Boolean(ev.checkoutIsRemote),
            detach: Boolean(ev.checkoutDetach),
            output: ev.output,
          });
          return;
        }
        if (ev.ok && ev.action === "checkout" && ev.checkoutRecentBranch) {
          store?.getState().recordRecentBranch(ev.checkoutRecentBranch);
        }
        const level = ev.ok ? (ev.warning ? "warning" : "success") : "error";
        useNotifications
          .getState()
          .push(level, ev.summary, ev.output || undefined);
      }),
      events.onCloneDone((ev) => {
        useNotifications.getState().dismiss(`ntf-key-clone-${ev.taskId}`);
        useNotifications
          .getState()
          .push(ev.ok ? "success" : "error", ev.summary, ev.output || undefined);
        if (ev.ok && ev.targetDir) {
          void openPaths([ev.targetDir]);
        }
      }),
      events.onSettingsChanged((nextSettings) => {
        setSettingsDirect(nextSettings);
      }),
    ];

    // Native OS Drag-and-Drop onto window (folders & files -> 7.10 routing)
    const dragDropUnlisten = getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") {
        setIsDraggingFiles(true);
      } else if (payload.type === "leave") {
        setIsDraggingFiles(false);
      } else if (payload.type === "drop") {
        setIsDraggingFiles(false);
        if (payload.paths.length > 0) {
          void openPaths(payload.paths);
        }
      }
    });

    // Notepad++-style seamless exit: flush Git auto-saves & non-Git/loose drafts silently,
    // only prompt if a Git repo file failed to auto-save (e.g. encoding/conflict).
    const closeUnlisten = getCurrentWindow().onCloseRequested((event) => {
      if (disposed || bypassExitGuardRef.current) return;
      event.preventDefault();
      void (async () => {
        try {
          await flushAllWorkspaceState();
          const blockingGitDirty = collectBlockingGitDirtyItems();
          if (blockingGitDirty.length > 0) {
            setExitConfirmItems(blockingGitDirty);
            return;
          }
        } catch (err) {
          console.error("Failed to flush workspace state before closing:", err);
        }
        bypassExitGuardRef.current = true;
        await getCurrentWindow().destroy();
      })();
    });

    // Window focus: refresh active Git project status & auto-redetect missing Git (F-ENV-04, throttled 10s)
    const onFocus = () => {
      const wsActive = useWorkspaceStore.getState().workspace.active;
      const cfg = useAppConfigStore.getState();

      if (cfg.gitEnv && cfg.gitEnv.checked && !cfg.gitEnv.available) {
        const now = Date.now();
        if (now - lastGitRedetectAtRef.current >= 10_000) {
          lastGitRedetectAtRef.current = now;
          void api
            .gitenvRedetect()
            .then((env) =>
              cfg.setGitEnv(env, {
                notify: false,
                onOpenSettings: () => setSettingsOpen(true),
              }),
            )
            .catch(() => {});
        }
      }

      if (isProjectRef(wsActive) && cfg.gitEnv?.available) {
        const store = getProjectStore(wsActive.project);
        if (store?.getState().projectInfo?.kind === "git") {
          void store.getState().refreshStatus();
        }
      }
    };

    const onBlur = () => {
      // Auto-save Git repos and persist non-Git/loose Notepad++ drafts on blur
      void flushAllWorkspaceState();
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);

    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      unlisteners.forEach((p) => void p.then((fn) => fn()));
      void dragDropUnlisten.then((fn) => fn());
      void closeUnlisten.then((fn) => fn());
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync window title (Spec 4.1)
  useEffect(() => {
    const active = workspace.active;
    let title = "Hammer";
    if (isProjectRef(active)) {
      const proj = workspace.projects.find((p) => p.id === active.project);
      const tab = activeProjectSnap?.tabs.find(
        (x) => x.id === activeProjectSnap.activeTabId,
      );
      if (proj && tab) {
        title = `${proj.name} – ${tab.relPath} – Hammer`;
      } else if (proj) {
        title = `${proj.name} – Hammer`;
      }
    } else if (isFileRef(active)) {
      const f = workspace.files.find((x) => x.id === active.file);
      if (f) {
        title = f.temporary
          ? `${f.name} – ${t("workspace.tempFileLabel")} – Hammer`
          : `${f.name} – ${f.path} – Hammer`;
      }
    }
    void getCurrentWindow().setTitle(title);
  }, [workspace, activeProjectSnap?.tabs, activeProjectSnap?.activeTabId, t]);

  // Periodic background auto-fetch for active Git project (F-UX-04, Q5)
  useEffect(() => {
    const mins = settings?.autoFetchMinutes ?? 0;
    if (mins <= 0) return;
    const ms = mins * 60_000;
    const timer = setInterval(() => {
      const wsActive = useWorkspaceStore.getState().workspace.active;
      const cfg = useAppConfigStore.getState();
      if (!isProjectRef(wsActive) || !cfg.gitEnv?.available) return;
      const store = getProjectStore(wsActive.project);
      if (!store) return;
      const st = store.getState();
      if (st.projectInfo?.kind !== "git" || st.activeTask) return;
      void api.gitFetch(wsActive.project).catch(() => {});
    }, ms);
    return () => clearInterval(timer);
  }, [settings?.autoFetchMinutes]);

  // Global Keymap Handler (Section 5 & Spec 4.11)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cmd = matchKeyEvent(e);
      if (!cmd) return;

      const wsState = useWorkspaceStore.getState();
      const cfgState = useAppConfigStore.getState();
      const active = wsState.workspace.active;
      const projStore = isProjectRef(active)
        ? getProjectStore(active.project) ?? null
        : null;
      const projState = projStore?.getState() ?? null;
      const isGitOk = computeGitAvailable({
        gitEnv: cfgState.gitEnv,
        active,
        activeProjectKind: projState?.projectInfo?.kind,
      });

      // Enforce Git visibility rule for all Git-only shortcuts (Spec 4.11)
      if (GIT_ONLY_COMMANDS.has(cmd) && !isGitOk) {
        if (cmd === "showDiff") return; // Let Monaco handle Ctrl+D line duplication
        e.preventDefault();
        if (isProjectRef(active)) {
          flashStatus(
            cfgState.gitEnv?.available
              ? t("workspace.notGitShortcutHint")
              : t("workspace.gitUnavailableShortcutHint"),
          );
        }
        return;
      }

      switch (cmd) {
        case "openFile":
          e.preventDefault();
          void pickFiles();
          break;
        case "newTempFile":
          e.preventDefault();
          void createTempFile();
          break;
        case "toggleSidebar":
          e.preventDefault();
          setLeftPanel(wsState.leftPanel ? null : "sidebar");
          break;
        case "nextEntry":
          e.preventDefault();
          void cycleActiveEntry(1);
          break;
        case "prevEntry":
          e.preventDefault();
          void cycleActiveEntry(-1);
          break;
        case "openCommit":
          e.preventDefault();
          setLeftPanel("commit");
          setTimeout(() => commitMsgInputRef.current?.focus(), 40);
          break;
        case "openPush":
          e.preventDefault();
          setPushDialogOpen(true);
          break;
        case "openUpdate":
          e.preventDefault();
          setUpdateDialogOpen(true);
          break;
        case "rollback":
          e.preventDefault();
          if (projState) {
            void projState.flushPendingEdits().then(async () => {
              await projState.refreshStatus();
              const fresh = projStore?.getState();
              if (!fresh) return;
              if (fresh.selectedChangePath) {
                fresh.openRollbackModal([fresh.selectedChangePath]);
                return;
              }
              const activeTab = fresh.tabs.find(
                (x) => x.id === fresh.activeTabId,
              );
              const entries = fresh.status?.entries ?? [];
              if (activeTab && entries.some((en) => en.path === activeTab.relPath)) {
                fresh.openRollbackModal([activeTab.relPath]);
              } else if (entries.length > 0) {
                fresh.openRollbackModal(entries.map((en) => en.path));
              }
            });
          }
          break;
        case "toggleProjectPanel":
          e.preventDefault();
          setLeftPanel(wsState.leftPanel === "sidebar" ? null : "sidebar");
          break;
        case "toggleCommitPanel":
          e.preventDefault();
          setLeftPanel(wsState.leftPanel === "commit" ? null : "commit");
          break;
        case "toggleGitPanel":
          e.preventDefault();
          if (projState) {
            projState.setBottomPanel(
              projState.bottomPanel === "git" ? null : "git",
            );
          }
          break;
        case "nextDiff":
          if (
            projState?.tabs.find((x) => x.id === projState.activeTabId)
              ?.kind === "diff"
          ) {
            e.preventDefault();
            setDiffNavSignal({ dir: 1, nonce: Date.now() });
          }
          break;
        case "prevDiff":
          if (
            projState?.tabs.find((x) => x.id === projState.activeTabId)
              ?.kind === "diff"
          ) {
            e.preventDefault();
            setDiffNavSignal({ dir: -1, nonce: Date.now() });
          }
          break;
        case "formatDocument":
          e.preventDefault();
          setFormatTriggerNonce((n) => n + 1);
          break;
        case "saveActive":
          e.preventDefault();
          if (isFileRef(active)) {
            void useLooseFileStore.getState().saveLooseFile(active.file);
          } else if (projState?.activeTabId) {
            void projState.saveFileTab(projState.activeTabId);
          }
          break;
        case "saveAll":
          e.preventDefault();
          void saveAllDirtyAcrossWorkspace();
          break;
        case "findFile":
          if (projState) {
            e.preventDefault();
            setFindFileOpen(true);
          }
          break;
        case "findInFiles":
          if (projState) {
            e.preventDefault();
            projState.setBottomPanel("find");
          }
          break;
        case "recentFiles":
          if (projState) {
            e.preventDefault();
            setRecentFilesOpen(true);
          }
          break;
        case "vcsPopup":
          e.preventDefault();
          setVcsPopupOpen(true);
          break;
        case "locateInTree":
          if (projState) {
            e.preventDefault();
            setLeftPanel("sidebar");
            projState.triggerLocateCurrentFile();
          }
          break;
        case "closeTab":
          if (isFileRef(active)) {
            e.preventDefault();
            void wsState.closeGlobalTabs([makeLooseTabKey(active.file)]);
          } else if (isProjectRef(active) && projState?.activeTabId) {
            e.preventDefault();
            void wsState.closeGlobalTabs([
              makeProjectTabKey(active.project, projState.activeTabId),
            ]);
          }
          break;
        case "openSettings":
          e.preventDefault();
          setSettingsOpen(true);
          break;
        case "escape":
          if (wsState.findFileOpen) setFindFileOpen(false);
          else if (wsState.recentFilesOpen) setRecentFilesOpen(false);
          else if (wsState.vcsPopupOpen) setVcsPopupOpen(false);
          else if (wsState.smartCheckoutPrompt) setSmartCheckoutPrompt(null);
          else if (wsState.branchesPopupOpen) setBranchesPopupOpen(false);
          else if (wsState.pullDialogOpen) setPullDialogOpen(false);
          else if (wsState.cloneDialogOpen) setCloneDialogOpen(false);
          else if (wsState.pushDialogOpen) setPushDialogOpen(false);
          else if (wsState.updateDialogOpen) setUpdateDialogOpen(false);
          else if (wsState.settingsOpen) setSettingsOpen(false);
          else if (wsState.gitInitModalProjectId) closeGitInitModal();
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Resizers
  const startLeftResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = workspace.sidebarWidth;
    const onMove = (ev: MouseEvent) =>
      setSidebarWidth(startW + (ev.clientX - startX));
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startBottomResize = (e: React.MouseEvent) => {
    if (!activeProjectStore) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = activeProjectStore.getState().bottomHeight;
    const onMove = (ev: MouseEvent) =>
      activeProjectStore.getState().setBottomHeight(startH - (ev.clientY - startY));
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const active = workspace.active;
  const activeProjectEntry = isProjectRef(active)
    ? workspace.projects.find((p) => p.id === active.project) ?? null
    : null;
  const activeLooseEntry: LooseFileEntry | null = isFileRef(active)
    ? workspace.files.find((f) => f.id === active.file) ?? null
    : null;
  const activeLooseSession = activeLooseEntry
    ? looseSessions[activeLooseEntry.id] ?? null
    : null;

  const activeTab = activeProjectSnap
    ? activeProjectSnap.tabs.find(
        (x) => x.id === activeProjectSnap.activeTabId,
      ) ?? null
    : null;

  // Build unified document props for the SINGLE mounted CodeEditorPane (Spec 6.4)
  const activeTextDoc: EditorDocumentProps | null = useMemo(() => {
    if (
      isProjectRef(active) &&
      activeProjectStore &&
      activeTab &&
      activeTab.kind === "file" &&
      !activeTab.loading &&
      activeTab.content?.kind === "text"
    ) {
      const tab: FileTab = activeTab;
      const pid = active.project;
      return {
        scope: { project: pid },
        pathForDetect: tab.relPath,
        relPath: tab.relPath,
        modelUri: buildProjectModelUri(pid, tab.relPath),
        content: tab.content!,
        currentText: tab.currentText,
        markdownMode: tab.markdownMode,
        languageOverride: tab.languageOverride,
        wordWrapOverride: tab.wordWrapOverride,
        bannerDismissed: tab.bannerDismissed,
        deletedExternally: tab.deletedExternally,
        cursorLine: tab.cursorLine,
        cursorCol: tab.cursorCol,
        pendingJump: tab.pendingJump,
        gitAvailable,
        gitHeadOid: activeProjectSnap?.status?.headOid,
        onChangeText: (txt) => activeProjectStore.getState().updateTabText(tab.id, txt),
        onChangeCursor: (line, col) =>
          activeProjectStore.getState().updateTabCursor(tab.id, line, col),
        onSave: () => activeProjectStore.getState().saveFileTab(tab.id),
        onSetMarkdownMode: (mode) =>
          activeProjectStore.getState().setTabMarkdownMode(tab.id, mode),
        onSetWordWrap: (enabled) =>
          activeProjectStore.getState().setTabWordWrap(tab.id, enabled),
        onToggleSvgMode: tab.content?.isSvg
          ? () => activeProjectStore.getState().toggleTabSvgMode(tab.id)
          : undefined,
        onDismissFormatBanner: (perm) =>
          activeProjectStore.getState().dismissFormatBanner(tab.id, perm),
        onOpenDiff: gitAvailable
          ? () => activeProjectStore.getState().openDiffTab({ relPath: tab.relPath })
          : undefined,
        onJumpToLogCommit: gitAvailable
          ? (sha) => activeProjectStore.getState().jumpToLogCommit(sha)
          : undefined,
        onOpenFileHistory: gitAvailable
          ? () => activeProjectStore.getState().openFileHistory(tab.relPath)
          : undefined,
        onCompareClipboard: (clipText, currentEditorText) =>
          activeProjectStore.getState().openDiffTab({
            relPath: tab.relPath,
            leftRev: "CURRENT",
            leftTextOverride: currentEditorText,
            leftLabelOverride: t("editor.currentContentLabel", { name: tab.title }),
            rightTextOverride: clipText,
            rightLabelOverride: t("editor.clipboardLabel"),
            title: t("editor.compareClipboardTitle", { name: tab.title }),
          }),
      };
    }

    if (
      activeLooseEntry &&
      activeLooseSession &&
      !activeLooseSession.loading &&
      activeLooseSession.content?.kind === "text"
    ) {
      const fid = activeLooseEntry.id;
      const looseApi = useLooseFileStore.getState();
      return {
        scope: { file: fid },
        pathForDetect: activeLooseSession.name,
        relPath: "",
        modelUri: buildLooseModelUri(
          fid,
          activeLooseEntry.temporary ? "scratch" : activeLooseSession.name,
        ),
        content: activeLooseSession.content,
        currentText: activeLooseSession.currentText,
        markdownMode: activeLooseSession.markdownMode,
        languageOverride: activeLooseSession.languageOverride,
        wordWrapOverride: activeLooseSession.wordWrapOverride,
        bannerDismissed: activeLooseSession.bannerDismissed,
        deletedExternally: activeLooseSession.deletedExternally,
        cursorLine: activeLooseSession.cursorLine,
        cursorCol: activeLooseSession.cursorCol,
        initialScrollTop: activeLooseSession.scrollTop,
        gitAvailable: false,
        onChangeText: (txt) => looseApi.updateText(fid, txt),
        onChangeCursor: (line, col, scrollTop) =>
          looseApi.updateCursor(fid, line, col, scrollTop),
        onSave: () => looseApi.saveLooseFile(fid),
        onSetMarkdownMode: (mode) => looseApi.setMarkdownMode(fid, mode),
        onSetWordWrap: (enabled) => looseApi.setWordWrap(fid, enabled),
        onToggleSvgMode: activeLooseSession.content.isSvg
          ? () => looseApi.toggleSvgMode(fid)
          : undefined,
        onDismissFormatBanner: (perm) =>
          looseApi.dismissFormatBanner(fid, perm),
        onCompareClipboard: (clipText, currentEditorText) =>
          setClipboardDiff({
            title: t("editor.compareClipboardTitle", { name: activeLooseSession.name }),
            leftLabel: t("editor.currentContentLabel", { name: activeLooseSession.name }),
            rightLabel: t("editor.clipboardLabel"),
            leftText: currentEditorText,
            rightText: clipText,
            pathForDetect: activeLooseSession.name,
            languageOverride: activeLooseSession.languageOverride,
          }),
      };
    }

    return null;
  }, [
    active,
    activeProjectStore,
    activeProjectSnap?.status?.headOid,
    activeTab,
    activeLooseEntry,
    activeLooseSession,
    gitAvailable,
    t,
  ]);

  const showSubdirBanner = Boolean(
    gitAvailable &&
      activeProjectStore &&
      activeProjectSnap?.projectInfo?.viewPrefix &&
      (settings?.showSubdirRepoBanner ?? true) &&
      !activeProjectSnap.subdirBannerDismissed,
  );

  const effectiveBottomPanel =
    activeProjectStore && activeProjectSnap
      ? (activeProjectSnap.bottomPanel === "git" || activeProjectSnap.bottomPanel === "history") && !gitAvailable
        ? null
        : activeProjectSnap.bottomPanel
      : null;

  const isEmptyWorkspace =
    workspace.projects.length === 0 && workspace.files.length === 0;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        background: "var(--bg-canvas)",
        padding: "var(--workspace-padding)",
        gap: "var(--workspace-gap)",
        position: "relative",
      }}
    >
      <TitleBar activeProjectStore={activeProjectStore} />

      {/* Middle workspace: Cursor-style Collapsible Left Sidebar + Editor + Bottom Tool Window */}
      <div style={{ flex: 1, display: "flex", minHeight: 0, gap: "var(--workspace-gap)" }}>
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
          }}
        >
          <div style={{ flex: 1, display: "flex", minHeight: 0, minWidth: 0 }}>
            {/* Left Docked Panel Card: Accordion Sidebar or Commit Panel (0px when collapsed) */}
            {leftPanel && (
              <>
                <div
                  data-testid="left-sidebar-panel"
                  className="hm-panel-card"
                  style={{
                    width: workspace.sidebarWidth,
                    minWidth: 200,
                    maxWidth: 480,
                    height: "100%",
                    flexShrink: 0,
                  }}
                >
                  {leftPanel === "commit" && gitAvailable && activeProjectStore ? (
                    <CommitPanel
                      store={activeProjectStore}
                      commitMsgInputRef={commitMsgInputRef}
                    />
                  ) : (
                    <WorkspaceSidebar activeProjectStore={activeProjectStore} />
                  )}
                </div>
                <div
                  onMouseDown={startLeftResize}
                  className="hm-resizer-v"
                />
              </>
            )}

            {/* Center Content Area Card */}
            <div
              className="hm-panel-card"
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                minWidth: 0,
                minHeight: 0,
                background: "var(--bg-base)",
              }}
            >
              {/* Repo Subdirectory Banner (F-PRJ-12) */}
              {showSubdirBanner && activeProjectStore && activeProjectSnap?.projectInfo && (
                <div
                  style={{
                    padding: "6px 12px",
                    background: "var(--info-bg)",
                    borderBottom: "1px solid var(--info-border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    fontSize: 12,
                    color: "var(--text-bright)",
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <FolderGit2 size={14} color="var(--accent)" />
                    <span>
                      {t("workspace.subdirBanner", {
                        repoName:
                          activeProjectSnap.projectInfo.repoName ??
                          activeProjectSnap.projectInfo.name,
                      })}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="hm-btn hm-btn-primary"
                      style={{ height: 22, padding: "0 10px", fontSize: 11.5 }}
                      onClick={() =>
                        void openRepoRoot(activeProjectSnap.projectInfo!.id)
                      }
                    >
                      {t("workspace.subdirSwitchRoot")}
                    </button>
                    <button
                      type="button"
                      className="hm-btn hm-btn-ghost"
                      style={{ height: 22, fontSize: 11.5 }}
                      onClick={() =>
                        void activeProjectStore
                          .getState()
                          .dismissSubdirBanner(true)
                      }
                    >
                      {t("workspace.subdirNeverShow")}
                    </button>
                    <button
                      type="button"
                      className="hm-icon-btn"
                      style={{ width: 20, height: 20 }}
                      onClick={() =>
                        void activeProjectStore
                          .getState()
                          .dismissSubdirBanner(false)
                      }
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              )}

              {/* Unified Global Editor Tabs Bar (projects + loose/temp files) */}
              {!isEmptyWorkspace && (
                <EditorTabsBar
                  activeProjectStore={activeProjectStore}
                  toolbarSlotRef={setEditorToolbarHost}
                />
              )}

              {/* Main Body Viewport */}
              <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
                {/* 1. Empty Workspace */}
                {isEmptyWorkspace && <EmptyStateView />}

                {/* 2. Missing Project Directory */}
                {!isEmptyWorkspace && activeProjectEntry?.missing && (
                  <div
                    style={{
                      height: "100%",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 12,
                      padding: 24,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <AlertTriangle size={34} color="var(--warning)" />
                    <div style={{ fontSize: 13.5, color: "var(--text-bright)" }}>
                      {t("workspace.pathMissing")}：{activeProjectEntry.path}
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        type="button"
                        className="hm-btn hm-btn-primary"
                        onClick={() =>
                          void relocateEntry({ project: activeProjectEntry.id })
                        }
                      >
                        {t("workspace.relocate")}
                      </button>
                      <button
                        type="button"
                        className="hm-btn hm-btn-danger"
                        onClick={() =>
                          void removeEntry({ project: activeProjectEntry.id })
                        }
                      >
                        <Trash2 size={13} />
                        {t("workspace.removeFromList")}
                      </button>
                    </div>
                  </div>
                )}

                {/* 3. No active file/tab OR active project non-text viewers */}
                {!isEmptyWorkspace &&
                  !activeLooseEntry &&
                  !activeProjectEntry?.missing &&
                  !activeTextDoc && (
                    !activeTab ? (
                      <div
                        style={{
                          height: "100%",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          justifyContent: "center",
                          color: "var(--text-muted)",
                          gap: 14,
                        }}
                      >
                        <div style={{ fontSize: 13.5, color: "var(--text-secondary)" }}>
                          {t("editor.noOpenFiles")}
                        </div>
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "auto auto",
                            gap: "8px 20px",
                            fontSize: 12,
                          }}
                        >
                          <span>{t("editor.shortcutFindFile")}</span>
                          <kbd style={{ color: "var(--text-kbd)", fontFamily: "var(--font-mono)" }}>Ctrl+Shift+N</kbd>
                          <span>{t("editor.shortcutFindText")}</span>
                          <kbd style={{ color: "var(--text-kbd)", fontFamily: "var(--font-mono)" }}>Ctrl+Shift+F</kbd>
                          <span>{t("editor.shortcutOpenFile")}</span>
                          <kbd style={{ color: "var(--text-kbd)", fontFamily: "var(--font-mono)" }}>Ctrl+O</kbd>
                          <span>{t("editor.shortcutSwitchEntry")}</span>
                          <kbd style={{ color: "var(--text-kbd)", fontFamily: "var(--font-mono)" }}>Ctrl+Alt+] / [</kbd>
                          {gitAvailable && (
                            <>
                              <span>{t("editor.shortcutCommit")}</span>
                              <kbd style={{ color: "var(--text-kbd)", fontFamily: "var(--font-mono)" }}>Ctrl+K</kbd>
                              <span>{t("editor.shortcutPush")}</span>
                              <kbd style={{ color: "var(--text-kbd)", fontFamily: "var(--font-mono)" }}>Ctrl+Shift+K</kbd>
                            </>
                          )}
                        </div>
                      </div>
                    ) : activeTab.kind === "diff" ? (
                      activeProjectEntry && activeProjectStore ? (
                        <IdeaDiffViewer
                          key={`${activeProjectEntry.id}:${activeTab.id}`}
                          store={activeProjectStore}
                          tab={activeTab}
                          navSignal={diffNavSignal}
                        />
                      ) : null
                    ) : activeTab.loading || !activeTab.content ? (
                      <div
                        style={{
                          height: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {t("common.loading")}
                      </div>
                    ) : activeTab.content.kind === "image" && activeProjectStore ? (
                      <ImageViewer
                        content={activeTab.content}
                        onToggleSvgSource={
                          activeTab.content.isSvg
                            ? () =>
                                void activeProjectStore
                                  .getState()
                                  .toggleTabSvgMode(activeTab.id)
                            : undefined
                        }
                      />
                    ) : activeTab.content.kind === "binary" && activeProjectEntry ? (
                      <BinaryHexViewer
                        scope={{ project: activeProjectEntry.id }}
                        content={activeTab.content}
                      />
                    ) : activeTab.content.kind === "large" && activeProjectEntry ? (
                      <LargeFileViewer
                        scope={{ project: activeProjectEntry.id }}
                        content={activeTab.content}
                      />
                    ) : null
                  )}

                {/* 4. Active Loose File shell (non-text viewers; text editor rendered below at stable slot) */}
                {!isEmptyWorkspace && activeLooseEntry && (
                  <LooseFileView
                    entry={activeLooseEntry}
                    renderTextEditor={() => <div style={{ height: "100%" }} />}
                  />
                )}

                {/* 5. SINGLE mounted CodeEditorPane positioned over the text viewport so Monaco NEVER remounts */}
                {activeTextDoc && (
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      zIndex: 5,
                      background: "var(--bg-base)",
                    }}
                  >
                    <CodeEditorPane
                      doc={activeTextDoc}
                      formatTriggerNonce={formatTriggerNonce}
                      toolbarHost={editorToolbarHost}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Bottom Tool Window Card (Git Log / Console / File History / Find in Files) */}
          {effectiveBottomPanel && activeProjectStore && activeProjectSnap && (
            <>
              <div
                onMouseDown={startBottomResize}
                className="hm-resizer-h"
              />
              <div
                className="hm-panel-card"
                style={{
                  height: activeProjectSnap.bottomHeight,
                  display: "flex",
                  flexDirection: "column",
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    height: 34,
                    background: "var(--bg-panel-header)",
                    borderBottom: "1px solid var(--border-subtle)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "0 10px",
                    flexShrink: 0,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    {gitAvailable && (
                      <>
                        <button
                          type="button"
                          className={`hm-tab-pill${
                            effectiveBottomPanel === "git" &&
                            activeProjectSnap.gitBottomTab === "log"
                              ? " active"
                              : ""
                          }`}
                          onClick={() => {
                            activeProjectStore.getState().setBottomPanel("git");
                            activeProjectStore.getState().setGitBottomTab("log");
                          }}
                        >
                          Git {t("log.tabTitle")}
                        </button>
                        <button
                          type="button"
                          className={`hm-tab-pill${
                            effectiveBottomPanel === "git" &&
                            activeProjectSnap.gitBottomTab === "console"
                              ? " active"
                              : ""
                          }`}
                          onClick={() => {
                            activeProjectStore.getState().setBottomPanel("git");
                            activeProjectStore.getState().setGitBottomTab("console");
                          }}
                        >
                          {t("console.title")}
                        </button>
                        {(activeProjectSnap.historyTarget ||
                          activeProjectSnap.historyTargetPath !== null) && (
                          <div
                            className={`hm-tab-pill${effectiveBottomPanel === "history" ? " active" : ""}`}
                            style={{ paddingRight: 4 }}
                            onClick={() =>
                              activeProjectStore.getState().setBottomPanel("history")
                            }
                          >
                            <span>
                              {t("log.historyTabTitle")}
                              {(() => {
                                const hp =
                                  activeProjectSnap.historyTarget?.relPath ??
                                  activeProjectSnap.historyTargetPath ??
                                  "";
                                const seg = hp
                                  ? hp.split("/").filter(Boolean).pop() ?? hp
                                  : activeProjectSnap.projectInfo?.name ?? "";
                                return seg ? `：${seg}` : "";
                              })()}
                            </span>
                            <button
                              type="button"
                              className="hm-icon-btn"
                              style={{ width: 16, height: 16, borderRadius: 4 }}
                              title={t("common.close")}
                              onClick={(e) => {
                                e.stopPropagation();
                                activeProjectStore.getState().closeHistoryTab();
                              }}
                            >
                              <X size={10} />
                            </button>
                          </div>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      className={`hm-tab-pill${effectiveBottomPanel === "find" ? " active" : ""}`}
                      onClick={() =>
                        activeProjectStore.getState().setBottomPanel("find")
                      }
                    >
                      {t("sidebar.find")}
                    </button>
                  </div>
                  <button
                    type="button"
                    data-testid="collapse-bottom-panel-btn"
                    className="hm-icon-btn"
                    style={{ width: 24, height: 24 }}
                    aria-label={t("topbar.collapseBottomPanel")}
                    title={t("topbar.collapseBottomPanel")}
                    onClick={() =>
                      activeProjectStore.getState().setBottomPanel(null)
                    }
                  >
                    <ChevronDown size={14} />
                  </button>
                </div>

                <div style={{ flex: 1, minHeight: 0 }}>
                  {effectiveBottomPanel === "git" && gitAvailable ? (
                    activeProjectSnap.gitBottomTab === "log" ? (
                      <GitLogPanel
                        store={activeProjectStore}
                        onStartInteractiveRebase={(baseSha) =>
                          activeProjectStore.getState().openInteractiveRebase(baseSha)
                        }
                      />
                    ) : (
                      <GitConsolePanel store={activeProjectStore} />
                    )
                  ) : effectiveBottomPanel === "history" && gitAvailable ? (
                    <FileHistoryPanel store={activeProjectStore} />
                  ) : (
                    <FindInFilesPanel
                      store={activeProjectStore}
                      gitAvailable={gitAvailable}
                    />
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <StatusBar activeProjectStore={activeProjectStore} />

      {/* Drag-and-Drop Overlay */}
      {isDraggingFiles && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 4000,
            background: "rgba(53, 116, 240, 0.14)",
            border: "2px dashed var(--accent)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              padding: "16px 28px",
              borderRadius: 10,
              background: "var(--bg-surface)",
              border: "1px solid var(--accent)",
              boxShadow: "var(--shadow-modal)",
              display: "flex",
              alignItems: "center",
              gap: 10,
              color: "var(--text-bright)",
              fontSize: 14,
              fontWeight: 600,
            }}
          >
            <Upload size={18} color="var(--accent)" />
            <span>{t("workspace.dropOverlay")}</span>
          </div>
        </div>
      )}

      {/* Overlays & Dialogs */}
      <FindFileModal store={activeProjectStore} gitAvailable={gitAvailable} />
      <RecentFilesModal store={activeProjectStore} />
      <CloneDialog />
      {gitAvailable && <VcsOperationsPopup store={activeProjectStore} />}
      {gitAvailable && <BranchesPopup store={activeProjectStore} />}
      {gitAvailable && <SmartCheckoutDialog />}
      {gitAvailable && <BranchCompareModal store={activeProjectStore} />}
      {gitAvailable && <ConflictsDialog store={activeProjectStore} />}
      {gitAvailable && <ThreeWayMergeModal store={activeProjectStore} />}
      {gitAvailable && <InteractiveRebaseDialog store={activeProjectStore} />}
      {gitAvailable && <PullDialog store={activeProjectStore} />}
      {gitAvailable && <PushRejectedDialog store={activeProjectStore} />}
      {gitAvailable && <PushDialog store={activeProjectStore} />}
      {gitAvailable && <UpdateProjectDialog store={activeProjectStore} />}
      {gitAvailable && activeProjectStore && (
        <RollbackDialog store={activeProjectStore} />
      )}
      <GitInitDialog />
      <SettingsDialog />
      <ProjectModals store={activeProjectStore} />
      <ExitConfirmDialog
        onConfirmExit={async () => {
          bypassExitGuardRef.current = true;
          await getCurrentWindow().destroy();
        }}
      />
      <ClipboardDiffModal
        data={clipboardDiff}
        onClose={() => setClipboardDiff(null)}
      />
      <NotificationCenter />
    </div>
  );
};
