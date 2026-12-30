import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  FileCode2,
  FilePenLine,
  FileText,
  GitCompare,
  X,
} from "lucide-react";
import { useStore } from "zustand";
import { api } from "@/ipc/client";
import { isFileRef, isProjectRef, type LooseFileEntry, type ProjectEntry } from "@/ipc/types";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useDirtyRegistry } from "@/stores/dirtyRegistry";
import {
  makeLooseTabKey,
  makeProjectTabKey,
  useGlobalTabsStore,
  type GlobalLooseFileTab,
  type GlobalProjectTab,
  type GlobalTab,
} from "@/stores/globalTabsStore";
import { useLooseFileStore } from "@/stores/looseFileStore";
import {
  getProjectStore,
  type ProjectStoreApi,
} from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";

interface Props {
  activeProjectStore: ProjectStoreApi | null;
  toolbarSlotRef?: React.Ref<HTMLDivElement>;
}

const DUMMY_PROJECT_STORE = {
  getState: () => null,
  subscribe: () => () => {},
  setState: () => {},
  getInitialState: () => null,
} as unknown as ProjectStoreApi;

function parentDirOf(pathStr: string): string {
  const norm = pathStr.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = norm.lastIndexOf("/");
  if (idx <= 0) return "";
  const parent = norm.slice(0, idx);
  const pIdx = parent.lastIndexOf("/");
  return pIdx >= 0 ? parent.slice(pIdx + 1) : parent;
}

interface ProjectTabChipProps {
  tab: GlobalProjectTab;
  projectEntry: ProjectEntry | undefined;
  store: ProjectStoreApi | null;
  gitInstalled: boolean;
  isActive: boolean;
  disambiguation: string | null;
  tabRef: (el: HTMLDivElement | null) => void;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

const ProjectTabChip: React.FC<ProjectTabChipProps> = ({
  tab,
  projectEntry,
  store,
  gitInstalled,
  isActive,
  disambiguation,
  tabRef,
  onActivate,
  onClose,
  onContextMenu,
}) => {
  const { t } = useTranslation();
  const liveTab = useStore(store ?? DUMMY_PROJECT_STORE, (s) =>
    store ? s.tabs.find((x) => x.id === tab.tabId) ?? null : null,
  );
  const liveStatus = useStore(store ?? DUMMY_PROJECT_STORE, (s) =>
    store ? s.status : null,
  );
  const liveKind = useStore(store ?? DUMMY_PROJECT_STORE, (s) =>
    store ? s.projectInfo?.kind : undefined,
  );

  const displayTitle = liveTab?.title ?? tab.title;
  const isDirty = Boolean(
    liveTab &&
      liveTab.kind === "file" &&
      liveTab.content?.kind === "text" &&
      liveTab.currentText !== liveTab.savedText,
  );
  const isGitProject =
    gitInstalled && (liveKind ?? projectEntry?.kind) === "git";
  const gitSt = useMemo(() => {
    if (!isGitProject || tab.tabKind !== "file" || !liveStatus) return undefined;
    return liveStatus.entries.find((e) => e.path === tab.relPath)?.status;
  }, [isGitProject, tab.tabKind, tab.relPath, liveStatus]);

  const baseTooltip = projectEntry
    ? `${projectEntry.name} · ${tab.relPath}`
    : tab.relPath;
  const tooltip = isDirty
    ? `${baseTooltip} · ${t("editor.unsavedIndicator")}`
    : baseTooltip;

  return (
    <div
      ref={tabRef}
      data-testid={`editor-tab-${tab.key}`}
      data-active={isActive ? "true" : "false"}
      data-dirty={isDirty ? "true" : "false"}
      className={isDirty ? "hm-editor-tab is-dirty" : "hm-editor-tab"}
      title={tooltip}
      onClick={onActivate}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onClose();
        }
      }}
      onContextMenu={onContextMenu}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 26,
        padding: "0 9px",
        borderRadius: "var(--radius-sm)",
        cursor: "pointer",
        background: isActive ? "var(--bg-elevated)" : "transparent",
        border: isActive ? "1px solid var(--border-subtle)" : "1px solid transparent",
        boxShadow: isActive ? "var(--shadow-btn)" : "none",
        fontSize: 12,
        fontWeight: isActive ? 600 : 400,
        whiteSpace: "nowrap",
        flexShrink: 0,
        maxWidth: 260,
        transition: "background 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease",
      }}
      onMouseEnter={(e) => {
        if (!isActive) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        if (!isActive) e.currentTarget.style.background = "transparent";
      }}
    >
      {tab.tabKind === "diff" ? (
        <GitCompare size={13} color="var(--git-modified)" style={{ flexShrink: 0 }} />
      ) : (
        <FileCode2
          size={13}
          color={isDirty ? "var(--dirty-indicator)" : "var(--text-secondary)"}
          style={{ flexShrink: 0 }}
        />
      )}
      <span
        className={gitSt ? `git-status-${gitSt}` : ""}
        style={{
          overflow: "hidden",
          textOverflow: "ellipsis",
          color: !gitSt
            ? isActive
              ? "var(--text-bright)"
              : "var(--text-secondary)"
            : undefined,
        }}
      >
        {displayTitle}
      </span>
      {disambiguation && (
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 400,
            color: "var(--text-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: 90,
            flexShrink: 1,
          }}
        >
          {disambiguation}
        </span>
      )}
      <button
        type="button"
        data-testid={`editor-tab-close-${tab.key}`}
        className="hm-icon-btn hm-editor-tab-close"
        aria-label={t("editor.closeTab")}
        title={
          isDirty
            ? `${t("editor.unsavedIndicator")} · ${t("editor.closeTab")}`
            : t("editor.closeTab")
        }
        style={{
          width: 18,
          height: 18,
          marginLeft: 2,
          borderRadius: "var(--radius-sm)",
          flexShrink: 0,
        }}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        {isDirty ? (
          <>
            <span
              data-testid={`editor-tab-dirty-dot-${tab.key}`}
              className="hm-dirty-dot"
              aria-hidden="true"
            />
            <span className="hm-editor-tab-close-icon">
              <X size={11} />
            </span>
          </>
        ) : (
          <X size={11} />
        )}
      </button>
    </div>
  );
};

interface LooseFileTabChipProps {
  tab: GlobalLooseFileTab;
  fileEntry: LooseFileEntry | undefined;
  isActive: boolean;
  disambiguation: string | null;
  tabRef: (el: HTMLDivElement | null) => void;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

const LooseFileTabChip: React.FC<LooseFileTabChipProps> = ({
  tab,
  fileEntry,
  isActive,
  disambiguation,
  tabRef,
  onActivate,
  onClose,
  onContextMenu,
}) => {
  const { t } = useTranslation();
  const session = useLooseFileStore((s) => s.sessions[tab.fileId]);
  const isDirtyRegistry = useDirtyRegistry((s) => s.dirtyFiles.has(tab.fileId));

  const isTemp = Boolean(
    fileEntry?.temporary && (session ? session.temporary : true),
  );
  const isMissing = Boolean(
    !isTemp &&
      (fileEntry?.missing ||
        (session?.deletedExternally && !session?.content)),
  );
  const displayName = session?.name ?? fileEntry?.name ?? tab.fileId;
  const isDirty = Boolean(
    isDirtyRegistry ||
      (session &&
        session.content?.kind === "text" &&
        session.currentText !== session.savedText),
  );
  const baseTooltip = isTemp
    ? `${displayName}（${t("workspace.tempFileLabel")}）`
    : fileEntry?.path || session?.path || displayName;
  const tooltip = isDirty
    ? `${baseTooltip} · ${t("editor.unsavedIndicator")}`
    : baseTooltip;

  return (
    <div
      ref={tabRef}
      data-testid={`editor-tab-${tab.key}`}
      data-active={isActive ? "true" : "false"}
      data-dirty={isDirty ? "true" : "false"}
      className={isDirty ? "hm-editor-tab is-dirty" : "hm-editor-tab"}
      title={tooltip}
      onClick={onActivate}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onClose();
        }
      }}
      onContextMenu={onContextMenu}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 26,
        padding: "0 9px",
        borderRadius: "var(--radius-sm)",
        cursor: "pointer",
        background: isActive ? "var(--bg-elevated)" : "transparent",
        border: isActive ? "1px solid var(--border-subtle)" : "1px solid transparent",
        boxShadow: isActive ? "var(--shadow-btn)" : "none",
        fontSize: 12,
        fontWeight: isActive ? 600 : 400,
        whiteSpace: "nowrap",
        flexShrink: 0,
        maxWidth: 260,
        transition: "background 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease",
      }}
      onMouseEnter={(e) => {
        if (!isActive) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        if (!isActive) e.currentTarget.style.background = "transparent";
      }}
    >
      {isMissing ? (
        <AlertTriangle size={13} color="var(--warning)" style={{ flexShrink: 0 }} />
      ) : isTemp ? (
        <FilePenLine
          size={13}
          color={isDirty ? "var(--dirty-indicator)" : "var(--accent)"}
          style={{ flexShrink: 0 }}
        />
      ) : (
        <FileText
          size={13}
          color={isDirty ? "var(--dirty-indicator)" : "var(--text-secondary)"}
          style={{ flexShrink: 0 }}
        />
      )}
      <span
        style={{
          overflow: "hidden",
          textOverflow: "ellipsis",
          color: isActive ? "var(--text-bright)" : "var(--text-secondary)",
        }}
      >
        {displayName}
      </span>
      {disambiguation && (
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 400,
            color: "var(--text-muted)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: 90,
            flexShrink: 1,
          }}
        >
          {disambiguation}
        </span>
      )}
      <button
        type="button"
        data-testid={`editor-tab-close-${tab.key}`}
        className="hm-icon-btn hm-editor-tab-close"
        aria-label={t("editor.closeTab")}
        title={
          isDirty
            ? `${t("editor.unsavedIndicator")} · ${t("editor.closeTab")}`
            : t("editor.closeTab")
        }
        style={{
          width: 18,
          height: 18,
          marginLeft: 2,
          borderRadius: "var(--radius-sm)",
          flexShrink: 0,
        }}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        {isDirty ? (
          <>
            <span
              data-testid={`editor-tab-dirty-dot-${tab.key}`}
              className="hm-dirty-dot"
              aria-hidden="true"
            />
            <span className="hm-editor-tab-close-icon">
              <X size={11} />
            </span>
          </>
        ) : (
          <X size={11} />
        )}
      </button>
    </div>
  );
};

export const EditorTabsBar: React.FC<Props> = ({
  activeProjectStore,
  toolbarSlotRef,
}) => {
  const { t } = useTranslation();
  const globalTabs = useGlobalTabsStore((s) => s.tabs);
  const workspace = useWorkspaceStore((s) => s.workspace);
  useWorkspaceStore((s) => s.activeStoreVersion);
  const activateGlobalTab = useWorkspaceStore((s) => s.activateGlobalTab);
  const closeGlobalTabs = useWorkspaceStore((s) => s.closeGlobalTabs);
  const activateEntry = useWorkspaceStore((s) => s.activateEntry);
  const gitEnv = useAppConfigStore((s) => s.gitEnv);
  const looseSessions = useLooseFileStore((s) => s.sessions);

  const activeProjectTabId = useStore(
    activeProjectStore ?? DUMMY_PROJECT_STORE,
    (s) => (activeProjectStore ? s.activeTabId : null),
  );

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    tab: GlobalTab;
  } | null>(null);

  const tabElMapRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const projectMap = useMemo(
    () => new Map(workspace.projects.map((p) => [p.id, p])),
    [workspace.projects],
  );
  const fileMap = useMemo(
    () => new Map(workspace.files.map((f) => [f.id, f])),
    [workspace.files],
  );

  const activeGlobalKey = useMemo(() => {
    const active = workspace.active;
    if (isProjectRef(active) && activeProjectTabId) {
      return makeProjectTabKey(active.project, activeProjectTabId);
    }
    if (isFileRef(active)) {
      return makeLooseTabKey(active.file);
    }
    return null;
  }, [workspace.active, activeProjectTabId]);

  useEffect(() => {
    if (!activeGlobalKey) return;
    const el = tabElMapRef.current.get(activeGlobalKey);
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeGlobalKey, globalTabs.length]);

  const disambiguationMap = useMemo(() => {
    const labelOf = (tab: GlobalTab): string => {
      if (tab.kind === "projectTab") return tab.title.toLowerCase();
      const name =
        looseSessions[tab.fileId]?.name ??
        fileMap.get(tab.fileId)?.name ??
        tab.fileId;
      return name.toLowerCase();
    };

    const nameCounts = new Map<string, number>();
    const perProjectCounts = new Map<string, number>();
    for (const tab of globalTabs) {
      const label = labelOf(tab);
      nameCounts.set(label, (nameCounts.get(label) ?? 0) + 1);
      if (tab.kind === "projectTab") {
        const pk = `${tab.projectId}::${label}`;
        perProjectCounts.set(pk, (perProjectCounts.get(pk) ?? 0) + 1);
      }
    }

    const result = new Map<string, string | null>();
    for (const tab of globalTabs) {
      const label = labelOf(tab);
      if ((nameCounts.get(label) ?? 0) <= 1) {
        result.set(tab.key, null);
        continue;
      }
      if (tab.kind === "projectTab") {
        const projName = projectMap.get(tab.projectId)?.name ?? "";
        const sameProjDup =
          (perProjectCounts.get(`${tab.projectId}::${label}`) ?? 0) > 1;
        const parent = parentDirOf(tab.relPath);
        if (sameProjDup && parent) {
          result.set(tab.key, projName ? `${projName}/${parent}` : parent);
        } else {
          result.set(tab.key, projName || parent || null);
        }
      } else {
        const f = fileMap.get(tab.fileId);
        if (f?.temporary) {
          result.set(tab.key, t("workspace.tempFileLabel"));
        } else {
          const parent = f?.path ? parentDirOf(f.path) : "";
          result.set(tab.key, parent || t("workspace.filesGroup"));
        }
      }
    }
    return result;
  }, [globalTabs, looseSessions, fileMap, projectMap, t]);

  if (globalTabs.length === 0) return null;

  const gitInstalled = Boolean(gitEnv?.available);

  const buildMenu = (tab: GlobalTab): ContextMenuItem[] => {
    const idx = globalTabs.findIndex((item) => item.key === tab.key);
    const items: ContextMenuItem[] = [
      {
        id: "close",
        label: t("editor.closeTab"),
        shortcut: "Ctrl+F4",
        onClick: () => void closeGlobalTabs([tab.key]),
      },
      {
        id: "close-others",
        label: t("editor.closeOtherTabs"),
        disabled: globalTabs.length <= 1,
        onClick: () =>
          void closeGlobalTabs(
            globalTabs.filter((x) => x.key !== tab.key).map((x) => x.key),
          ),
      },
      {
        id: "close-right",
        label: t("editor.closeRightTabs"),
        disabled: idx === globalTabs.length - 1,
        onClick: () =>
          void closeGlobalTabs(globalTabs.slice(idx + 1).map((x) => x.key)),
      },
      {
        id: "close-all",
        label: t("editor.closeAllTabs"),
        onClick: () => void closeGlobalTabs(globalTabs.map((x) => x.key)),
      },
    ];

    if (tab.kind === "projectTab" && tab.tabKind === "file") {
      const projEntry = projectMap.get(tab.projectId);
      const store = getProjectStore(tab.projectId);
      const isGitProj =
        gitInstalled &&
        (store?.getState().projectInfo?.kind ?? projEntry?.kind) === "git";
      if (isGitProj) {
        items.push({ id: "sep-git", separator: true });
        const hasChanges = Boolean(
          store?.getState().status?.entries.some((e) => e.path === tab.relPath),
        );
        if (hasChanges) {
          items.push({
            id: "show-diff",
            label: t("projectTree.showDiff"),
            onClick: () => {
              void activateEntry(
                { project: tab.projectId },
                { forceExpand: true },
              ).then(() => {
                getProjectStore(tab.projectId)
                  ?.getState()
                  .openDiffTab({ relPath: tab.relPath });
              });
            },
          });
        }
        items.push({
          id: "show-history",
          label: t("history.title"),
          onClick: () => {
            void activateEntry(
              { project: tab.projectId },
              { forceExpand: true },
            ).then(() => {
              getProjectStore(tab.projectId)
                ?.getState()
                .openFileHistory(tab.relPath, false);
            });
          },
        });
      }
    } else if (tab.kind === "looseFile") {
      const f = fileMap.get(tab.fileId);
      if (f && !f.temporary && !f.missing) {
        items.push(
          { id: "sep-loose", separator: true },
          {
            id: "reveal",
            label: t("projectTree.revealInExplorer"),
            onClick: () => void api.fsReveal({ file: tab.fileId }, ""),
          },
        );
      }
    }

    return items;
  };

  return (
    <div
      data-testid="editor-tabs-bar"
      style={{
        height: 35,
        background: "var(--bg-panel-header)",
        borderBottom: "1px solid var(--border-subtle)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 6,
        padding: "0 8px",
        overflow: "visible",
        position: "relative",
        zIndex: 20,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          height: "100%",
          display: "flex",
          alignItems: "center",
          gap: 4,
          overflowX: "auto",
          overflowY: "hidden",
        }}
      >
        {globalTabs.map((tab) => {
          const isActive = tab.key === activeGlobalKey;
          const disambiguation = disambiguationMap.get(tab.key) ?? null;
          const setRef = (el: HTMLDivElement | null) => {
            if (el) tabElMapRef.current.set(tab.key, el);
            else tabElMapRef.current.delete(tab.key);
          };

          if (tab.kind === "projectTab") {
            return (
              <ProjectTabChip
                key={tab.key}
                tab={tab}
                projectEntry={projectMap.get(tab.projectId)}
                store={getProjectStore(tab.projectId) ?? null}
                gitInstalled={gitInstalled}
                isActive={isActive}
                disambiguation={disambiguation}
                tabRef={setRef}
                onActivate={() => void activateGlobalTab(tab.key)}
                onClose={() => void closeGlobalTabs([tab.key])}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtxMenu({ x: e.clientX, y: e.clientY, tab });
                }}
              />
            );
          }

          return (
            <LooseFileTabChip
              key={tab.key}
              tab={tab}
              fileEntry={fileMap.get(tab.fileId)}
              isActive={isActive}
              disambiguation={disambiguation}
              tabRef={setRef}
              onActivate={() => void activateGlobalTab(tab.key)}
              onClose={() => void closeGlobalTabs([tab.key])}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtxMenu({ x: e.clientX, y: e.clientY, tab });
              }}
            />
          );
        })}
      </div>

      <div
        ref={toolbarSlotRef}
        data-testid="editor-tabs-toolbar-slot"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
          position: "relative",
        }}
      />

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildMenu(ctxMenu.tab)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
};
