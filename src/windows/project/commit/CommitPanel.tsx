import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Eye,
  Folder,
  FolderTree,
  GitBranch,
  GitCompare,
  History,
  Maximize2,
  Minimize2,
  Package,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { api } from "@/ipc/client";
import type { StatusEntry } from "@/ipc/types";
import {
  buildChangeSectionTree,
  collectExpandableIds,
  type ChangeTreeNode,
} from "@/features/change-tree/buildTree";
import { useAppConfigStore } from "@/stores/appConfigStore";
import {
  isInsideViewPrefix,
  type ProjectStoreApi,
} from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";
import { GitOpBanner } from "@/windows/project/merge/ConflictsDialog";
import { StashTab } from "./StashTab";

const STATUS_BADGE: Record<string, { char: string; cls: string }> = {
  modified: { char: "M", cls: "git-status-modified" },
  added: { char: "A", cls: "git-status-added" },
  deleted: { char: "D", cls: "git-status-deleted" },
  renamed: { char: "R", cls: "git-status-renamed" },
  copied: { char: "C", cls: "git-status-copied" },
  untracked: { char: "U", cls: "git-status-untracked" },
  conflicted: { char: "!", cls: "git-status-conflicted" },
  typechanged: { char: "T", cls: "git-status-typechanged" },
};

function TriCheckbox({
  state,
  onChange,
}: {
  state: "checked" | "unchecked" | "indeterminate";
  onChange: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = state === "indeterminate";
    }
  }, [state]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={state === "checked"}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.checked)}
      style={{ margin: 0, cursor: "pointer", accentColor: "var(--accent)" }}
    />
  );
}

interface Props {
  store: ProjectStoreApi;
  commitMsgInputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

export const CommitPanel: React.FC<Props> = ({ store, commitMsgInputRef }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const projectInfo = useStore(store, (s) => s.projectInfo);
  const status = useStore(store, (s) => s.status);
  const commitPanelTab = useStore(store, (s) => s.commitPanelTab);
  const setCommitPanelTab = useStore(store, (s) => s.setCommitPanelTab);
  const partialSelections = useStore(store, (s) => s.partialSelections);
  const openFileHistory = useStore(store, (s) => s.openFileHistory);
  const groupBy = useStore(store, (s) => s.groupBy);
  const setGroupBy = useStore(store, (s) => s.setGroupBy);
  const checkedPaths = useStore(store, (s) => s.checkedPaths);
  const toggleCheckedPaths = useStore(store, (s) => s.toggleCheckedPaths);
  const commitExpandedNodes = useStore(store, (s) => s.commitExpandedNodes);
  const toggleCommitNodeExpanded = useStore(store, (s) => s.toggleCommitNodeExpanded);
  const setAllCommitNodesExpanded = useStore(store, (s) => s.setAllCommitNodesExpanded);
  const selectedChangePath = useStore(store, (s) => s.selectedChangePath);
  const setSelectedChangePath = useStore(store, (s) => s.setSelectedChangePath);
  const showDiffPreview = useStore(store, (s) => s.showDiffPreview);
  const toggleShowDiffPreview = useStore(store, (s) => s.toggleShowDiffPreview);
  const amendMode = useStore(store, (s) => s.amendMode);
  const amendInfo = useStore(store, (s) => s.amendInfo);
  const setAmendMode = useStore(store, (s) => s.setAmendMode);
  const commitMessage = useStore(store, (s) => s.commitMessage);
  const setCommitMessage = useStore(store, (s) => s.setCommitMessage);
  const isCommitting = useStore(store, (s) => s.isCommitting);
  const executeCommit = useStore(store, (s) => s.executeCommit);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const openFile = useStore(store, (s) => s.openFile);
  const openRollbackModal = useStore(store, (s) => s.openRollbackModal);
  const refreshStatus = useStore(store, (s) => s.refreshStatus);

  const commitHistory = useAppConfigStore((s) => s.commitHistory);
  const projects = useWorkspaceStore((s) => s.workspace.projects);
  const activateEntry = useWorkspaceStore((s) => s.activateEntry);
  const setLeftPanel = useWorkspaceStore((s) => s.setLeftPanel);
  const setPushDialogOpen = useWorkspaceStore((s) => s.setPushDialogOpen);

  const gitProjects = useMemo(
    () => projects.filter((p) => p.kind === "git" && !p.missing),
    [projects],
  );

  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [projSwitchOpen, setProjSwitchOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: StatusEntry } | null>(
    null,
  );
  const groupBtnRef = useRef<HTMLDivElement>(null);
  const historyBtnRef = useRef<HTMLDivElement>(null);
  const projSwitchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (groupBtnRef.current && !groupBtnRef.current.contains(e.target as Node)) {
        setGroupMenuOpen(false);
      }
      if (historyBtnRef.current && !historyBtnRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
      if (projSwitchRef.current && !projSwitchRef.current.contains(e.target as Node)) {
        setProjSwitchOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, []);

  const viewPrefix = projectInfo?.viewPrefix ?? "";

  // Partition entries for repo-subdir projects (Spec 4.3 & 7.9 #4)
  const { trackedInside, untrackedInside, outsideEntries } = useMemo(() => {
    const entries = status?.entries ?? [];
    const trackedIn: StatusEntry[] = [];
    const untrackedIn: StatusEntry[] = [];
    const outside: StatusEntry[] = [];
    for (const e of entries) {
      if (viewPrefix && !isInsideViewPrefix(e.path, viewPrefix)) {
        outside.push(e);
      } else if (e.isUntracked) {
        untrackedIn.push(e);
      } else {
        trackedIn.push(e);
      }
    }
    return {
      trackedInside: trackedIn,
      untrackedInside: untrackedIn,
      outsideEntries: outside,
    };
  }, [status, viewPrefix]);

  const amendOnlyEntries = useMemo(() => {
    if (!amendMode || !amendInfo) return [];
    const currentSet = new Set((status?.entries ?? []).map((e) => e.path));
    return amendInfo.files.filter((f) => !currentSet.has(f.path));
  }, [amendMode, amendInfo, status]);

  const modules = useMemo(() => projectInfo?.modules ?? [], [projectInfo?.modules]);

  const sections = useMemo(() => {
    const list: ChangeTreeNode[] = [];
    if (
      trackedInside.length > 0 ||
      (untrackedInside.length === 0 && amendOnlyEntries.length === 0 && outsideEntries.length === 0)
    ) {
      list.push(
        buildChangeSectionTree({
          sectionId: "changes",
          sectionLabel: t("commit.changesRoot"),
          entries: trackedInside,
          checkedPaths,
          groupBy,
          modules,
          rootModuleLabel: t("commit.rootModule"),
        }),
      );
    }
    if (amendOnlyEntries.length > 0) {
      list.push(
        buildChangeSectionTree({
          sectionId: "amend",
          sectionLabel: t("commit.amendFilesRoot"),
          entries: amendOnlyEntries,
          checkedPaths,
          groupBy,
          modules,
          rootModuleLabel: t("commit.rootModule"),
        }),
      );
    }
    if (untrackedInside.length > 0) {
      list.push(
        buildChangeSectionTree({
          sectionId: "unversioned",
          sectionLabel: t("commit.unversionedRoot"),
          entries: untrackedInside,
          checkedPaths,
          groupBy,
          modules,
          rootModuleLabel: t("commit.rootModule"),
        }),
      );
    }
    if (outsideEntries.length > 0) {
      list.push(
        buildChangeSectionTree({
          sectionId: "outside",
          sectionLabel: t("commit.outsideRoot"),
          entries: outsideEntries,
          checkedPaths,
          groupBy,
          modules,
          rootModuleLabel: t("commit.rootModule"),
        }),
      );
    }
    return list;
  }, [
    trackedInside,
    untrackedInside,
    outsideEntries,
    amendOnlyEntries,
    checkedPaths,
    groupBy,
    modules,
    t,
  ]);

  const allExpandableIds = useMemo(() => {
    const ids: string[] = [];
    for (const sec of sections) collectExpandableIds(sec, ids);
    return ids;
  }, [sections]);

  const seenNodeIdsRef = useRef<Set<string>>(
    new Set(["changes", "unversioned", "amend", "outside"]),
  );
  useEffect(() => {
    const newlyDiscovered = allExpandableIds.filter((id) => !seenNodeIdsRef.current.has(id));
    if (newlyDiscovered.length > 0) {
      for (const id of newlyDiscovered) seenNodeIdsRef.current.add(id);
      setAllCommitNodesExpanded(newlyDiscovered, true);
    }
  }, [allExpandableIds, setAllCommitNodesExpanded]);

  const openEntryDiff = (entry: StatusEntry) => {
    openDiffTab({
      relPath: entry.path,
      origPath: entry.origPath,
      isUntracked: entry.isUntracked,
      isDeleted: entry.status === "deleted",
    });
  };

  const handleToolbarRollback = async () => {
    await store.getState().flushPendingEdits();
    await refreshStatus();
    const entries = store.getState().status?.entries ?? [];
    const targetPaths = selectedChangePath && entries.some((e) => e.path === selectedChangePath)
      ? [selectedChangePath]
      : entries.filter((e) => checkedPaths.has(e.path)).map((e) => e.path);
    const fallback = targetPaths.length > 0 ? targetPaths : entries.map((e) => e.path);
    if (fallback.length > 0) {
      openRollbackModal(fallback);
    }
  };

  const renderNode = (node: ChangeTreeNode, depth: number): React.ReactNode => {
    const isExpanded = commitExpandedNodes.has(node.id);

    if (node.kind === "file" && node.entry) {
      const entry = node.entry;
      const badge = STATUS_BADGE[entry.status] ?? STATUS_BADGE.modified;
      const isSelected = selectedChangePath === entry.path;
      const partial = partialSelections[entry.path];
      const fileCheckState =
        partial && partial.selectedLines > 0 && partial.selectedLines < partial.totalLines
          ? "indeterminate"
          : node.checkState;

      return (
        <div
          key={node.id}
          onClick={() => {
            setSelectedChangePath(entry.path);
            if (showDiffPreview) openEntryDiff(entry);
          }}
          onDoubleClick={() => openEntryDiff(entry)}
          onContextMenu={(e) => {
            e.preventDefault();
            setSelectedChangePath(entry.path);
            setCtxMenu({ x: e.clientX, y: e.clientY, entry });
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            height: 26,
            margin: "1px 6px",
            paddingLeft: 8 + depth * 14,
            paddingRight: 8,
            borderRadius: "var(--radius-sm)",
            cursor: "pointer",
            background: isSelected ? "var(--bg-selection)" : "transparent",
            transition: "background 0.12s ease",
          }}
          onMouseEnter={(e) => {
            if (!isSelected) e.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(e) => {
            if (!isSelected) e.currentTarget.style.background = "transparent";
          }}
          title={entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
        >
          <span style={{ width: 12, flexShrink: 0 }} />
          <TriCheckbox
            state={fileCheckState}
            onChange={(checked) => toggleCheckedPaths([entry.path], checked)}
          />
          <span
            className={badge.cls}
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              fontWeight: 700,
              width: 12,
              textAlign: "center",
              flexShrink: 0,
            }}
          >
            {badge.char}
          </span>
          <span
            className={badge.cls}
            style={{
              fontSize: 12.5,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {node.label}
          </span>
          {partial && partial.selectedLines > 0 && partial.selectedLines < partial.totalLines && (
            <span
              style={{
                fontSize: 10,
                padding: "0 4px",
                borderRadius: 3,
                background: "var(--accent-soft)",
                color: "var(--accent)",
                flexShrink: 0,
              }}
              title={`已勾选 ${partial.selectedLines}/${partial.totalLines} 处改动行`}
            >
              {partial.selectedLines}/{partial.totalLines}行
            </span>
          )}
          {node.sublabel && (
            <span
              style={{
                fontSize: 11,
                color: isSelected ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {node.sublabel}
            </span>
          )}
        </div>
      );
    }

    return (
      <div key={node.id}>
        <div
          onClick={() => toggleCommitNodeExpanded(node.id)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            height: 26,
            margin: "1px 6px",
            paddingLeft: 6 + depth * 14,
            paddingRight: 8,
            borderRadius: "var(--radius-sm)",
            cursor: "pointer",
            transition: "background 0.12s ease",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          <span style={{ width: 14, display: "inline-flex", justifyContent: "center", flexShrink: 0 }}>
            {isExpanded ? (
              <ChevronDown size={13} color="var(--text-secondary)" />
            ) : (
              <ChevronRight size={13} color="var(--text-secondary)" />
            )}
          </span>
          <TriCheckbox
            state={node.checkState}
            onChange={(checked) => toggleCheckedPaths(node.filePaths, checked)}
          />
          {node.kind === "module" && <Package size={13} color="var(--git-modified)" style={{ flexShrink: 0 }} />}
          {node.kind === "dir" && <Folder size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />}
          <span
            style={{
              fontSize: 12.5,
              fontWeight: node.kind === "root" ? 600 : 500,
              color: node.kind === "root" ? "var(--text-bright)" : "var(--text-primary)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {node.label}
          </span>
          {node.sublabel && (
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>({node.sublabel})</span>
          )}
          <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 4, flexShrink: 0 }}>
            {t("commit.filesCount", { count: node.fileCount })}
          </span>
        </div>
        {isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  const buildEntryMenu = (entry: StatusEntry): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "diff",
        label: t("commit.showDiff"),
        shortcut: "Ctrl+D",
        onClick: () => openEntryDiff(entry),
      },
      {
        id: "jump",
        label: t("commit.jumpToSource"),
        shortcut: "F4",
        disabled: entry.status === "deleted",
        onClick: () => void openFile(entry.path),
      },
      {
        id: "history",
        label: t("history.title"),
        disabled: entry.isUntracked,
        onClick: () => openFileHistory(entry.path),
      },
      { id: "sep1", separator: true },
      {
        id: "rollback",
        label: t("commit.rollbackSelected"),
        shortcut: "Ctrl+Alt+Z",
        danger: true,
        onClick: () => openRollbackModal([entry.path]),
      },
    ];
    if (entry.isUntracked) {
      items.push(
        {
          id: "add",
          label: t("commit.addToVcs"),
          onClick: () => void api.gitAdd(projectId, [entry.path]),
        },
        {
          id: "ignore",
          label: t("commit.addToGitignore"),
          onClick: () => void api.gitIgnoreAdd(projectId, [entry.path]),
        },
      );
    }
    return items;
  };

  const checkedCount = (status?.entries ?? []).filter((e) => checkedPaths.has(e.path)).length;
  const totalEntryCount = (status?.entries ?? []).length;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        background: "transparent",
      }}
      onKeyDown={(e) => {
        if (!selectedChangePath) return;
        const entry = (status?.entries ?? []).find((x) => x.path === selectedChangePath);
        if (!entry) return;
        if (e.key === "F4") {
          e.preventDefault();
          if (entry.status !== "deleted") void openFile(entry.path);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
          e.preventDefault();
          openEntryDiff(entry);
        }
      }}
      tabIndex={0}
    >
      {/* Current Git Project · Branch selector header (Spec 4.3) */}
      <div
        ref={projSwitchRef}
        style={{
          height: 28,
          padding: "0 8px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          position: "relative",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          className="hm-btn hm-btn-ghost"
          style={{
            height: 22,
            padding: "0 6px",
            fontSize: 11.5,
            maxWidth: "100%",
            overflow: "hidden",
          }}
          onClick={() => setProjSwitchOpen((v) => !v)}
          title={projectInfo?.root}
        >
          <GitBranch size={12} color="var(--git-modified)" style={{ flexShrink: 0 }} />
          <span
            style={{
              fontWeight: 600,
              color: "var(--text-bright)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {projectInfo?.name ?? ""}
          </span>
          {status?.branch && (
            <span style={{ color: "var(--text-secondary)", flexShrink: 0 }}>
              · {status.branch}
            </span>
          )}
          {gitProjects.length > 1 && <ChevronDown size={11} color="var(--text-muted)" />}
        </button>

        <button
          type="button"
          className="hm-icon-btn"
          style={{ width: 22, height: 22, flexShrink: 0 }}
          title={t("sidebar.backToProjects")}
          onClick={() => setLeftPanel("sidebar")}
        >
          <FolderTree size={12} />
        </button>

        {projSwitchOpen && gitProjects.length > 0 && (
          <div
            className="hm-menu"
            style={{ position: "absolute", left: 8, top: 28, minWidth: 210 }}
          >
            {gitProjects.map((p) => (
              <button
                key={p.id}
                type="button"
                className="hm-menu-item"
                onClick={() => {
                  setProjSwitchOpen(false);
                  if (p.id !== projectId) {
                    void activateEntry({ project: p.id }, { forceExpand: true });
                  }
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <GitBranch size={12} color="var(--git-modified)" />
                  <span>{p.name}</span>
                </span>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {p.id === projectId ? "✓" : (p.cachedBranch ?? "")}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* In-Progress Git Op Banner (F-ADV-01) */}
      <GitOpBanner store={store} />

      {/* Header: Commit | Stash tabs & IDEA Commit Toolbar (F-CMT-10 & F-CMT-19) */}
      <div
        style={{
          height: 36,
          padding: "0 8px",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className={`hm-tab-pill${commitPanelTab === "changes" ? " active" : ""}`}
            onClick={() => setCommitPanelTab("changes")}
          >
            {t("commit.title")}
          </button>
          <button
            type="button"
            className={`hm-tab-pill${commitPanelTab === "stash" ? " active" : ""}`}
            onClick={() => setCommitPanelTab("stash")}
          >
            {t("stash.tabTitle")}
          </button>
        </div>
        {commitPanelTab === "changes" && (
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("common.refresh")}
            onClick={() => void store.getState().flushPendingEdits().then(() => refreshStatus())}
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("commit.rollbackSelected")}
            disabled={totalEntryCount === 0}
            onClick={() => void handleToolbarRollback()}
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("commit.showDiff")}
            disabled={!selectedChangePath}
            onClick={() => {
              const entry = (status?.entries ?? []).find((x) => x.path === selectedChangePath);
              if (entry) openEntryDiff(entry);
            }}
          >
            <GitCompare size={13} />
          </button>
          <button
            type="button"
            className={`hm-icon-btn${showDiffPreview ? " active" : ""}`}
            title={t("commit.diffPreview")}
            onClick={toggleShowDiffPreview}
          >
            <Columns2 size={13} />
          </button>

          <div ref={groupBtnRef} style={{ position: "relative" }}>
            <button
              type="button"
              className={`hm-icon-btn${groupMenuOpen ? " active" : ""}`}
              title={t("commit.groupBy")}
              onClick={() => setGroupMenuOpen((v) => !v)}
            >
              <Eye size={13} />
            </button>
            {groupMenuOpen && (
              <div
                className="hm-menu"
                style={{ position: "absolute", right: 0, top: 28, minWidth: 168 }}
              >
                <div style={{ padding: "4px 10px", fontSize: 11, color: "var(--text-muted)", fontWeight: 600 }}>
                  {t("commit.groupBy")}
                </div>
                <button
                  type="button"
                  className="hm-menu-item"
                  onClick={() => setGroupBy({ directory: !groupBy.directory })}
                >
                  <span>{t("commit.groupByDir")}</span>
                  <span>{groupBy.directory ? "✓" : ""}</span>
                </button>
                <button
                  type="button"
                  className="hm-menu-item"
                  onClick={() => setGroupBy({ module: !groupBy.module })}
                >
                  <span>{t("commit.groupByModule")}</span>
                  <span>{groupBy.module ? "✓" : ""}</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="hm-icon-btn"
            title={t("common.expandAll")}
            onClick={() => setAllCommitNodesExpanded(allExpandableIds, true)}
          >
            <Maximize2 size={12} />
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("common.collapseAll")}
            onClick={() => setAllCommitNodesExpanded(allExpandableIds, false)}
          >
            <Minimize2 size={12} />
          </button>
        </div>
        )}
      </div>

      {commitPanelTab === "stash" ? (
        <StashTab store={store} />
      ) : (
      <>
      <div style={{ flex: 1, overflow: "auto", padding: "4px 0" }}>
        {totalEntryCount === 0 && !amendMode ? (
          <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
            {t("commit.noChanges")}
          </div>
        ) : (
          sections.map((sec) => renderNode(sec, 0))
        )}
      </div>

      {/* Bottom Commit Composer */}
      <div
        style={{
          borderTop: "1px solid var(--border-subtle)",
          padding: 10,
          background: "var(--bg-panel-header)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: "var(--text-primary)",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={amendMode}
              onChange={(e) => void setAmendMode(e.target.checked)}
              style={{ margin: 0, accentColor: "var(--accent)" }}
            />
            {t("commit.amend")}
          </label>

          <div ref={historyBtnRef} style={{ position: "relative" }}>
            <button
              type="button"
              className="hm-icon-btn"
              title={`${t("commit.history")} (Ctrl+M)`}
              onClick={() => setHistoryOpen((v) => !v)}
            >
              <History size={13} />
            </button>
            {historyOpen && (
              <div
                className="hm-menu"
                style={{
                  position: "absolute",
                  right: 0,
                  bottom: 28,
                  width: 300,
                  maxHeight: 240,
                  overflow: "auto",
                }}
              >
                <div style={{ padding: "4px 10px", fontSize: 11, color: "var(--text-muted)", fontWeight: 600 }}>
                  {t("commit.history")}
                </div>
                {commitHistory.length === 0 ? (
                  <div style={{ padding: 10, fontSize: 11, color: "var(--text-muted)" }}>
                    {t("commit.noHistory")}
                  </div>
                ) : (
                  commitHistory.map((msg, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="hm-menu-item"
                      onClick={() => {
                        setCommitMessage(msg);
                        setHistoryOpen(false);
                      }}
                    >
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {msg.split("\n")[0]}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div style={{ position: "relative" }}>
          <textarea
            ref={commitMsgInputRef}
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void executeCommit(false);
              } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "m") {
                e.preventDefault();
                setHistoryOpen((v) => !v);
              }
            }}
            placeholder={t("commit.messagePlaceholder")}
            rows={4}
            style={{
              width: "100%",
              resize: "vertical",
              minHeight: 76,
              maxHeight: 200,
              padding: "9px 11px",
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--border-strong)",
              background: "var(--bg-input)",
              color: "var(--text-bright)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.5,
              outline: "none",
              backgroundImage:
                "linear-gradient(to right, transparent 72ch, var(--border-subtle) 72ch, var(--border-subtle) calc(72ch + 1px), transparent calc(72ch + 1px))",
            }}
          />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            style={{ flex: 1, height: 28 }}
            disabled={isCommitting || (!amendMode && checkedCount === 0)}
            onClick={() => void executeCommit(false)}
          >
            {isCommitting
              ? t("commit.committing")
              : `${t("commit.commitBtn")}${checkedCount > 0 ? ` (${checkedCount})` : ""}`}
          </button>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 28 }}
            disabled={isCommitting || (!amendMode && checkedCount === 0)}
            onClick={() => void executeCommit(true, () => setPushDialogOpen(true))}
          >
            {t("commit.commitAndPushBtn")}
          </button>
        </div>
      </div>
      </>
      )}

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildEntryMenu(ctxMenu.entry)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
};
