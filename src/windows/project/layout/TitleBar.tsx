import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "zustand";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Download,
  FilePenLine,
  FilePlus2,
  FileSearch,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  GitCommitHorizontal,
  History,
  Loader2,
  Minus,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import { isFileRef, isProjectRef } from "@/ipc/types";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useAppUpdateStore } from "@/stores/appUpdateStore";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useGitAvailable, useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

interface Props {
  activeProjectStore: ProjectStoreApi | null;
}

/** Subscribes to active project's Git status & task only when a project store exists */
const ActiveProjectGitBar: React.FC<{
  store: ProjectStoreApi;
  gitAvailable: boolean;
}> = ({ store, gitAvailable }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const projectInfo = useStore(store, (s) => s.projectInfo);
  const status = useStore(store, (s) => s.status);
  const activeTask = useStore(store, (s) => s.activeTask);
  const bottomPanel = useStore(store, (s) => s.bottomPanel);
  const selectedTreeNode = useStore(store, (s) => s.selectedTreeNode);
  const selectedChangePath = useStore(store, (s) => s.selectedChangePath);
  const activeTabRelPath = useStore(
    store,
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.relPath ?? null,
  );
  const setActiveTask = useStore(store, (s) => s.setActiveTask);

  const leftPanel = useWorkspaceStore((s) => s.leftPanel);
  const setLeftPanel = useWorkspaceStore((s) => s.setLeftPanel);
  const setPushDialogOpen = useWorkspaceStore((s) => s.setPushDialogOpen);
  const setUpdateDialogOpen = useWorkspaceStore((s) => s.setUpdateDialogOpen);
  const branchesPopupOpen = useWorkspaceStore((s) => s.branchesPopupOpen);
  const setBranchesPopupOpen = useWorkspaceStore((s) => s.setBranchesPopupOpen);
  const openGitInitModal = useWorkspaceStore((s) => s.openGitInitModal);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);

  const gitEnv = useAppConfigStore((s) => s.gitEnv);
  const showMissingGitNotification = useAppConfigStore(
    (s) => s.showMissingGitNotification,
  );

  const resolvedHistoryLabel = useMemo(() => {
    if (leftPanel === "commit" && selectedChangePath) {
      return selectedChangePath;
    }
    if (selectedTreeNode) {
      return selectedTreeNode.relPath || projectInfo?.name || t("history.repoRootLabel");
    }
    if (activeTabRelPath) {
      return activeTabRelPath;
    }
    return projectInfo?.viewPrefix || projectInfo?.name || t("history.repoRootLabel");
  }, [leftPanel, selectedChangePath, selectedTreeNode, activeTabRelPath, projectInfo, t]);

  // Ordinary folder OR Git unavailable -> hide all Git controls, show subtle "Initialize Git Repository" button (Spec 4.11)
  if (!gitAvailable) {
    const gitInstalled = Boolean(gitEnv?.available);
    return (
      <button
        type="button"
        className="hm-btn hm-btn-ghost no-drag"
        style={{
          height: 26,
          padding: "0 8px",
          fontSize: 12,
          color: gitInstalled ? "var(--text-secondary)" : "var(--text-muted)",
          border: "1px dashed var(--border-subtle)",
          opacity: gitInstalled ? 1 : 0.65,
        }}
        title={
          gitInstalled
            ? t("gitInit.button")
            : t("gitInit.needGitTooltip")
        }
        onClick={() => {
          if (!gitInstalled) {
            showMissingGitNotification(() => setSettingsOpen(true));
            return;
          }
          openGitInitModal(projectId);
        }}
      >
        <GitBranchPlus size={13} />
        <span>{t("gitInit.button")}</span>
      </button>
    );
  }

  const changeCount = (status?.entries ?? []).filter((e) => !e.isUntracked).length;
  const totalChanges = (status?.entries ?? []).length;

  const handleShowHistory = () => {
    const st = store.getState();
    const target = st.resolveHistoryTarget(leftPanel);
    st.openFileHistory(target.relPath, target.isDir);
  };

  const handleQuickRollback = async () => {
    const st = store.getState();
    await st.flushPendingEdits();
    await st.refreshStatus();
    const fresh = store.getState();
    const entries = fresh.status?.entries ?? [];
    if (entries.length === 0) return;
    if (fresh.selectedChangePath && entries.some((e) => e.path === fresh.selectedChangePath)) {
      fresh.openRollbackModal([fresh.selectedChangePath]);
      return;
    }
    const activeTab = fresh.tabs.find((tab) => tab.id === fresh.activeTabId);
    if (activeTab && entries.some((e) => e.path === activeTab.relPath)) {
      fresh.openRollbackModal([activeTab.relPath]);
      return;
    }
    const tracked = entries.filter((e) => !e.isUntracked).map((e) => e.path);
    fresh.openRollbackModal(tracked.length > 0 ? tracked : entries.map((e) => e.path));
  };

  const handleFetch = async () => {
    if (activeTask) return;
    try {
      const taskId = await api.gitFetch(projectId);
      setActiveTask({
        taskId,
        action: "fetch",
        label: t("remote.taskFetch"),
        progress: null,
      });
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  return (
    <>
      <button
        type="button"
        data-branches-trigger="topbar"
        className="hm-btn no-drag"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          height: 28,
          padding: "0 10px",
          borderRadius: "var(--radius-control)",
          fontSize: 12,
          color: "var(--text-bright)",
          background: branchesPopupOpen ? "var(--bg-selection)" : undefined,
          borderColor: branchesPopupOpen ? "var(--info-border)" : undefined,
        }}
        title={
          status?.upstream
            ? `分支与标签 · 上游：${status.upstream}`
            : t("branches.title")
        }
        onClick={(e) => {
          if (branchesPopupOpen) {
            setBranchesPopupOpen(false);
            return;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          setBranchesPopupOpen(true, {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            placement: "below",
          });
        }}
      >
        {activeTask?.action === "checkout" ? (
          <Loader2 size={13} className="hm-spin" color="var(--accent)" />
        ) : (
          <GitBranch size={13} color="var(--git-modified)" />
        )}
        <span>
          {status?.isDetached
            ? `${t("topbar.detachedHead")} ${status.branch}`
            : status?.branch || "HEAD"}
        </span>
        {(status?.ahead ?? 0) > 0 && (
          <span style={{ color: "var(--git-added)", fontSize: 11, fontWeight: 600 }}>
            ↑{status!.ahead}
          </span>
        )}
        {(status?.behind ?? 0) > 0 && (
          <span style={{ color: "var(--git-modified)", fontSize: 11, fontWeight: 600 }}>
            ↓{status!.behind}
          </span>
        )}
        {changeCount > 0 && (
          <span style={{ color: "var(--text-secondary)", fontSize: 11, fontWeight: 600 }}>
            •{changeCount}
          </span>
        )}
        <ChevronDown size={11} color="var(--text-secondary)" />
      </button>

      <div style={{ width: 1, height: 18, background: "var(--border-subtle)", margin: "0 2px" }} />

      <div className="no-drag" style={{ display: "flex", alignItems: "center", gap: 3 }}>
        <button
          type="button"
          className="hm-icon-btn"
          style={{ width: 28, height: 28 }}
          disabled={activeTask !== null}
          title={t("topbar.fetch")}
          onClick={() => void handleFetch()}
        >
          <RefreshCw size={14} />
        </button>
        <button
          type="button"
          className="hm-icon-btn"
          style={{ width: 28, height: 28 }}
          disabled={activeTask !== null}
          title={`${t("topbar.updateProject")} (Ctrl+T)`}
          onClick={() => setUpdateDialogOpen(true)}
        >
          <ArrowDown size={15} color="var(--git-modified)" />
        </button>
        <button
          type="button"
          className={`hm-icon-btn${leftPanel === "commit" ? " active" : ""}`}
          style={{ width: "auto", padding: "0 7px", height: 28, gap: 4 }}
          title={`${t("topbar.commit")} (Ctrl+K)`}
          onClick={() => setLeftPanel(leftPanel === "commit" ? "sidebar" : "commit")}
        >
          <GitCommitHorizontal size={15} color="var(--git-added)" />
          {changeCount > 0 && (
            <span style={{ fontSize: 11, color: "var(--text-bright)", fontWeight: 600 }}>
              {changeCount}
            </span>
          )}
        </button>
        <button
          type="button"
          className="hm-icon-btn"
          style={{ width: 28, height: 28 }}
          disabled={activeTask !== null}
          title={`${t("topbar.push")} (Ctrl+Shift+K)`}
          onClick={() => setPushDialogOpen(true)}
        >
          <ArrowUp size={15} color="var(--git-added)" />
        </button>
        <button
          type="button"
          className="hm-icon-btn"
          style={{ width: 28, height: 28 }}
          disabled={activeTask !== null || totalChanges === 0}
          title={`${t("commit.rollbackSelected")} (Ctrl+Alt+Z)`}
          onClick={() => void handleQuickRollback()}
        >
          <RotateCcw size={14} color={totalChanges > 0 ? "var(--danger)" : undefined} />
        </button>
        <button
          type="button"
          data-testid="topbar-show-history-btn"
          className={`hm-icon-btn${bottomPanel === "history" ? " active" : ""}`}
          style={{ width: 28, height: 28 }}
          title={`${t("topbar.showHistory")}：${resolvedHistoryLabel}`}
          onClick={handleShowHistory}
        >
          <History size={14} color={bottomPanel === "history" ? "var(--accent)" : "var(--git-modified)"} />
        </button>
      </div>
    </>
  );
};

export const TitleBar: React.FC<Props> = ({ activeProjectStore }) => {
  const { t } = useTranslation();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const leftPanel = useWorkspaceStore((s) => s.leftPanel);
  const setLeftPanel = useWorkspaceStore((s) => s.setLeftPanel);
  const activateEntry = useWorkspaceStore((s) => s.activateEntry);
  const pickFolder = useWorkspaceStore((s) => s.pickFolder);
  const pickFiles = useWorkspaceStore((s) => s.pickFiles);
  const createTempFile = useWorkspaceStore((s) => s.createTempFile);
  const setFindFileOpen = useWorkspaceStore((s) => s.setFindFileOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const flushAllWorkspaceState = useWorkspaceStore(
    (s) => s.flushAllWorkspaceState,
  );

  const gitAvailable = useGitAvailable();
  const updatePhase = useAppUpdateStore((s) => s.phase);
  const pendingUpdate = useAppUpdateStore((s) => s.pendingUpdate);
  const updateDownloaded = useAppUpdateStore((s) => s.downloaded);
  const updateProgress = useAppUpdateStore((s) => s.progress);
  const updateErrorMsg = useAppUpdateStore((s) => s.errorMsg);
  const downloadUpdate = useAppUpdateStore((s) => s.downloadUpdate);
  const installAndRelaunch = useAppUpdateStore((s) => s.installAndRelaunch);

  const [maximized, setMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const win = getCurrentWindow();
    void win.isMaximized().then(setMaximized);
    const unlisten = win.onResized(() => {
      void win.isMaximized().then(setMaximized);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    setFilterText("");
    setTimeout(() => filterInputRef.current?.focus(), 20);
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const activeName = useMemo(() => {
    const act = workspace.active;
    if (isProjectRef(act)) {
      return workspace.projects.find((p) => p.id === act.project)?.name ?? "Hammer";
    }
    if (isFileRef(act)) {
      return workspace.files.find((f) => f.id === act.file)?.name ?? "Hammer";
    }
    return "Hammer";
  }, [workspace]);

  const filteredProjects = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return workspace.projects;
    return workspace.projects.filter(
      (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
    );
  }, [workspace.projects, filterText]);

  const filteredFiles = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return workspace.files;
    return workspace.files.filter(
      (f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q),
    );
  }, [workspace.files, filterText]);

  const toggleMax = async () => {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    setMaximized(await win.isMaximized());
  };

  const isProjectActive = isProjectRef(workspace.active) && Boolean(activeProjectStore);
  const showUpdateButton = Boolean(
    pendingUpdate &&
      (updatePhase === "available" ||
        updatePhase === "downloading" ||
        updatePhase === "ready" ||
        updatePhase === "installing" ||
        updatePhase === "error"),
  );

  return (
    <div
      data-tauri-drag-region
      className="hm-panel-card"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button, input, .no-drag")) return;
        void toggleMax();
      }}
      style={{
        height: "var(--topbar-height)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 8px 0 10px",
        flexShrink: 0,
        overflow: "visible",
        position: "relative",
        zIndex: 40,
      }}
    >
      {/* Left: Cursor-style Sidebar Toggle + Entry Quick Switcher + Branch/Init + Git Quick Actions */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
        <button
          type="button"
          data-testid="toggle-sidebar-btn"
          className={`hm-icon-btn no-drag${leftPanel ? " active" : ""}`}
          style={{ width: 28, height: 28, flexShrink: 0 }}
          aria-label={leftPanel ? t("topbar.hideSidebar") : t("topbar.showSidebar")}
          aria-pressed={Boolean(leftPanel)}
          title={leftPanel ? t("topbar.hideSidebar") : t("topbar.showSidebar")}
          onClick={() => setLeftPanel(leftPanel ? null : "sidebar")}
        >
          <PanelLeft size={15} />
        </button>

        <div ref={menuRef} className="no-drag" style={{ position: "relative" }}>
          <button
            type="button"
            className="hm-btn hm-btn-ghost"
            style={{
              height: 28,
              padding: "0 8px",
              fontWeight: 600,
              color: "var(--text-bright)",
              fontSize: 13,
              maxWidth: 220,
            }}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {activeName}
            </span>
            <ChevronDown size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
          </button>

          {menuOpen && (
            <div
              className="hm-menu"
              style={{
                position: "absolute",
                left: 0,
                top: 32,
                width: 290,
                maxHeight: 420,
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div style={{ padding: "4px 6px 6px" }}>
                <input
                  ref={filterInputRef}
                  className="hm-input"
                  style={{ width: "100%" }}
                  placeholder={t("workspace.quickSwitchPlaceholder")}
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setMenuOpen(false);
                  }}
                />
              </div>

              <div style={{ overflow: "auto", flex: 1 }}>
                {filteredProjects.length > 0 && (
                  <>
                    <div
                      style={{
                        padding: "4px 10px",
                        fontSize: 11,
                        color: "var(--text-muted)",
                        fontWeight: 600,
                      }}
                    >
                      {t("workspace.projectsGroup")}
                    </div>
                    {filteredProjects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="hm-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          void activateEntry({ project: p.id }, { forceExpand: true });
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          {p.kind === "git" ? (
                            <GitBranch size={13} color="var(--git-modified)" style={{ flexShrink: 0 }} />
                          ) : (
                            <Folder size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                          )}
                          <div style={{ minWidth: 0, overflow: "hidden" }}>
                            <div style={{ color: "var(--text-bright)" }}>{p.name}</div>
                            <div
                              style={{
                                fontSize: 10,
                                color: "var(--text-muted)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                maxWidth: 230,
                              }}
                            >
                              {p.path}
                            </div>
                          </div>
                        </div>
                      </button>
                    ))}
                  </>
                )}

                {filteredFiles.length > 0 && (
                  <>
                    <div className="hm-menu-sep" />
                    <div
                      style={{
                        padding: "4px 10px",
                        fontSize: 11,
                        color: "var(--text-muted)",
                        fontWeight: 600,
                      }}
                    >
                      {t("workspace.filesGroup")}
                    </div>
                    {filteredFiles.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        className="hm-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          void activateEntry({ file: f.id });
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          {f.temporary ? (
                            <FilePenLine size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                          ) : (
                            <FileText size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                          )}
                          <div style={{ minWidth: 0, overflow: "hidden" }}>
                            <div style={{ color: "var(--text-bright)" }}>{f.name}</div>
                            <div
                              style={{
                                fontSize: 10,
                                color: "var(--text-muted)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                maxWidth: 230,
                              }}
                            >
                              {f.temporary ? t("workspace.tempFileLabel") : f.path}
                            </div>
                          </div>
                        </div>
                      </button>
                    ))}
                  </>
                )}

                {filteredProjects.length === 0 && filteredFiles.length === 0 && (
                  <div style={{ padding: "8px 10px", fontSize: 11.5, color: "var(--text-muted)" }}>
                    {t("workspace.quickSwitchEmpty")}
                  </div>
                )}
              </div>

              <div className="hm-menu-sep" />
              <button
                type="button"
                className="hm-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  void pickFolder();
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <FolderOpen size={13} />
                  {t("workspace.openFolder")}
                </span>
              </button>
              <button
                type="button"
                className="hm-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  void pickFiles();
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <FilePlus2 size={13} />
                  {t("workspace.openFile")}
                </span>
              </button>
              <button
                type="button"
                className="hm-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  void createTempFile();
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <FilePenLine size={13} />
                  {t("workspace.newTempFile")}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Project-specific Branch / Git Actions OR Initialize Git button (Spec 4.11 & 4.12) */}
        {isProjectActive && activeProjectStore && (
          <ActiveProjectGitBar
            store={activeProjectStore}
            gitAvailable={gitAvailable}
          />
        )}
      </div>

      {/* Center: Draggable spacer + Project Search shortcuts (only when a project is active) */}
      <div
        data-tauri-drag-region
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          height: "100%",
          padding: "0 12px",
        }}
      >
        {isProjectActive && activeProjectStore && (
          <>
            <button
              type="button"
              className="hm-btn no-drag"
              style={{
                height: 28,
                color: "var(--text-secondary)",
                padding: "0 12px",
                fontSize: 11.5,
              }}
              title={t("topbar.searchFiles")}
              onClick={() => setFindFileOpen(true)}
            >
              <FileSearch size={12} />
              <span>查找文件</span>
              <span style={{ color: "var(--text-muted)", marginLeft: 4, fontSize: 10.5 }}>Ctrl+Shift+N</span>
            </button>
            <button
              type="button"
              className="hm-btn no-drag"
              style={{
                height: 28,
                color: "var(--text-secondary)",
                padding: "0 12px",
                fontSize: 11.5,
              }}
              title={t("topbar.searchText")}
              onClick={() => activeProjectStore.getState().setBottomPanel("find")}
            >
              <Search size={12} />
              <span>全文搜索</span>
              <span style={{ color: "var(--text-muted)", marginLeft: 4, fontSize: 10.5 }}>Ctrl+Shift+F</span>
            </button>
          </>
        )}
      </div>

      {/* Right: Update Prompt + Settings + Window Controls */}
      <div className="no-drag" style={{ display: "flex", alignItems: "center", gap: 3 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginRight: 6 }}>
          {showUpdateButton && pendingUpdate && (
            <button
              type="button"
              data-testid="topbar-update-btn"
              className="hm-btn hm-btn-primary"
              disabled={updatePhase === "downloading" || updatePhase === "installing"}
              style={{
                height: 26,
                padding: "0 10px",
                fontSize: 11.5,
                gap: 5,
                whiteSpace: "nowrap",
              }}
              title={
                updatePhase === "ready" || (updatePhase === "error" && updateDownloaded)
                  ? t("topbar.updateNowTitle", { version: pendingUpdate.version })
                  : updatePhase === "error"
                    ? t("topbar.updateRetryTitle", { message: updateErrorMsg ?? "" })
                    : t("topbar.updateAvailableTitle", { version: pendingUpdate.version })
              }
              onClick={() => {
                if (updatePhase === "ready" || (updatePhase === "error" && updateDownloaded)) {
                  void installAndRelaunch(() => flushAllWorkspaceState());
                } else {
                  void downloadUpdate();
                }
              }}
            >
              {updatePhase === "downloading" ? (
                <>
                  <Loader2 size={12} className="hm-spin" />
                  <span>
                    {updateProgress !== null
                      ? t("topbar.updateDownloadingProgress", { percent: updateProgress })
                      : t("topbar.updateDownloading")}
                  </span>
                </>
              ) : updatePhase === "installing" ? (
                <>
                  <Loader2 size={12} className="hm-spin" />
                  <span>{t("topbar.updateInstalling")}</span>
                </>
              ) : updatePhase === "ready" || (updatePhase === "error" && updateDownloaded) ? (
                <>
                  <RotateCw size={12} />
                  <span>{t("topbar.updateNow")}</span>
                </>
              ) : updatePhase === "error" ? (
                <>
                  <Download size={12} />
                  <span>{t("topbar.updateRetryDownload")}</span>
                </>
              ) : (
                <>
                  <Download size={12} />
                  <span>{t("topbar.updateAvailableBtn")}</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 28, height: 28 }}
            title={`${t("common.settings")} (Ctrl+Alt+S)`}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={14} />
          </button>
        </div>

        <div style={{ width: 1, height: 16, background: "var(--border-subtle)", marginRight: 4 }} />

        <button
          type="button"
          className="hm-icon-btn"
          title={t("topbar.minimize")}
          onClick={() => void getCurrentWindow().minimize()}
          style={{ width: 32, height: 28 }}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className="hm-icon-btn"
          title={maximized ? t("topbar.restore") : t("topbar.maximize")}
          onClick={() => void toggleMax()}
          style={{ width: 32, height: 28 }}
        >
          {maximized ? <Copy size={12} /> : <Square size={12} />}
        </button>
        <button
          type="button"
          title={t("topbar.closeWindow")}
          onClick={() => {
            void getCurrentWindow()
              .close()
              .catch((err) => {
                console.error("Failed to close window:", err);
              });
          }}
          style={{
            width: 32,
            height: 28,
            border: "none",
            borderRadius: "var(--radius-control)",
            background: "transparent",
            color: "var(--text-secondary)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            transition: "background 0.14s ease, color 0.14s ease",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--danger)";
            e.currentTarget.style.color = "#fff";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "transparent";
            e.currentTarget.style.color = "var(--text-secondary)";
          }}
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
};
