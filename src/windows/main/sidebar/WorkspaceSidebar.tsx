import React, { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useStore } from "zustand";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FilePenLine,
  Files,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GripVertical,
  Layers,
  Minimize2,
  Plus,
} from "lucide-react";
import { api } from "@/ipc/client";
import {
  isFileRef,
  isProjectRef,
  type EntryRef,
  type LooseFileEntry,
  type ProjectEntry,
} from "@/ipc/types";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useDirtyRegistry } from "@/stores/dirtyRegistry";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { getProjectStore, type ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useGitAvailable, useWorkspaceStore } from "@/stores/workspaceStore";
import { getSidebarProjectRowHeight } from "@/theme/themeUtils";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";
import { PromptDialog } from "@/components/PromptDialog";
import { ProjectTree } from "@/windows/project/project-view/ProjectTree";

const SIDEBAR_SECTION_STICKY_HEIGHT = 42;

const CollapseDirsButton: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const hasExpandedDirs = useStore(store, (s) => s.expandedDirs.size > 0);
  const collapseAllDirs = useStore(store, (s) => s.collapseAllDirs);

  if (!hasExpandedDirs) return null;

  return (
    <button
      type="button"
      data-testid="sidebar-collapse-all-dirs"
      className="hm-sidebar-project-action"
      title={t("common.collapseAll")}
      aria-label={t("common.collapseAll")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        collapseAllDirs();
      }}
    >
      <Minimize2 size={12} />
    </button>
  );
};

function parentDirName(fullPath: string): string {
  const norm = fullPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const lastSlash = norm.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  const parent = norm.slice(0, lastSlash);
  const pSlash = parent.lastIndexOf("/");
  return pSlash >= 0 ? parent.slice(pSlash + 1) : parent;
}

function parentDirPath(fullPath: string): string {
  const norm = fullPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const lastSlash = norm.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  return fullPath.slice(0, lastSlash);
}

interface DragState {
  group: "projects" | "files";
  draggingId: string;
  overIndex: number;
}

interface SectionDragState {
  dragging: "projects" | "files";
  dropSide: "before" | "after" | null;
}

interface Props {
  activeProjectStore: ProjectStoreApi | null;
}

export const WorkspaceSidebar: React.FC<Props> = ({ activeProjectStore }) => {
  const { t } = useTranslation();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const expandedProjectId = useWorkspaceStore((s) => s.expandedProjectId);
  const toggleProjectsCollapsed = useWorkspaceStore((s) => s.toggleProjectsCollapsed);
  const toggleFilesCollapsed = useWorkspaceStore((s) => s.toggleFilesCollapsed);
  const setFilesFirst = useWorkspaceStore((s) => s.setFilesFirst);
  const toggleExpandedProject = useWorkspaceStore((s) => s.toggleExpandedProject);
  const activateEntry = useWorkspaceStore((s) => s.activateEntry);
  const pickFolder = useWorkspaceStore((s) => s.pickFolder);
  const pickFiles = useWorkspaceStore((s) => s.pickFiles);
  const createTempFile = useWorkspaceStore((s) => s.createTempFile);
  const renameTempFile = useWorkspaceStore((s) => s.renameTempFile);
  const openPaths = useWorkspaceStore((s) => s.openPaths);
  const removeEntry = useWorkspaceStore((s) => s.removeEntry);
  const reorderEntries = useWorkspaceStore((s) => s.reorderEntries);
  const relocateEntry = useWorkspaceStore((s) => s.relocateEntry);
  const openRepoRoot = useWorkspaceStore((s) => s.openRepoRoot);
  const openGitInitModal = useWorkspaceStore((s) => s.openGitInitModal);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const setCloneDialogOpen = useWorkspaceStore((s) => s.setCloneDialogOpen);

  const gitEnv = useAppConfigStore((s) => s.gitEnv);
  const rawUiFontSize = useAppConfigStore((s) => s.settings?.uiFontSize);
  const flashStatus = useAppConfigStore((s) => s.flashStatus);
  const showMissingGitNotification = useAppConfigStore(
    (s) => s.showMissingGitNotification,
  );
  const dirtyProjects = useDirtyRegistry((s) => s.dirtyProjects);
  const dirtyFiles = useDirtyRegistry((s) => s.dirtyFiles);
  const gitAvailable = useGitAvailable();

  const [focusedEntry, setFocusedEntry] = useState<EntryRef | null>(null);
  const [renameTempTarget, setRenameTempTarget] = useState<LooseFileEntry | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    target: { kind: "project"; entry: ProjectEntry } | { kind: "file"; entry: LooseFileEntry };
  } | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [sectionDrag, setSectionDrag] = useState<SectionDragState | null>(null);

  const sidebarScrollRef = useRef<HTMLDivElement>(null);
  const projectRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const fileRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const sectionRefs = useRef<Record<"projects" | "files", HTMLDivElement | null>>({
    projects: null,
    files: null,
  });
  const dragJustFinishedRef = useRef(false);
  const sectionDragJustFinishedRef = useRef(false);

  // Detect duplicate project names for parent-directory disambiguation (F-PRJ-14)
  const duplicateProjectNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of workspace.projects) {
      const key = p.name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, c] of counts.entries()) {
      if (c > 1) dups.add(k);
    }
    return dups;
  }, [workspace.projects]);

  // Detect duplicate loose file names for parent-directory disambiguation
  const duplicateFileNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of workspace.files) {
      if (f.temporary) continue;
      const key = f.name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, c] of counts.entries()) {
      if (c > 1) dups.add(k);
    }
    return dups;
  }, [workspace.files]);

  const orderedEntries: EntryRef[] = useMemo(() => {
    const projectRefs = workspace.projects.map((p): EntryRef => ({ project: p.id }));
    const fileRefs = workspace.files.map((f): EntryRef => ({ file: f.id }));
    return workspace.filesFirst
      ? [...fileRefs, ...projectRefs]
      : [...projectRefs, ...fileRefs];
  }, [workspace.projects, workspace.files, workspace.filesFirst]);

  // Pointer-based drag-to-reorder between Projects and Files sections
  const startSectionDrag = (
    e: React.PointerEvent,
    section: "projects" | "files",
  ) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-section-action]")) return;

    const startY = e.clientY;
    const isTop = workspace.filesFirst ? section === "files" : section === "projects";
    const otherSection: "projects" | "files" =
      section === "projects" ? "files" : "projects";
    let dragging = false;
    let currentDropSide: "before" | "after" | null = null;

    const computeDropSide = (clientY: number): "before" | "after" | null => {
      const otherEl = sectionRefs.current[otherSection];
      if (!otherEl) return null;
      const rect = otherEl.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (isTop) {
        return clientY > midY ? "after" : null;
      }
      return clientY < midY ? "before" : null;
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 5) return;
      dragging = true;
      currentDropSide = computeDropSide(ev.clientY);
      setSectionDrag({ dragging: section, dropSide: currentDropSide });
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragging) {
        sectionDragJustFinishedRef.current = true;
        setTimeout(() => {
          sectionDragJustFinishedRef.current = false;
        }, 60);
        setSectionDrag(null);
        if (currentDropSide !== null) {
          setFilesFirst(!workspace.filesFirst);
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Pointer-based drag-to-reorder within a group (avoids WebView2 HTML5 drag conflict!)
  const startPointerDrag = (
    e: React.PointerEvent,
    group: "projects" | "files",
    id: string,
  ) => {
    if (e.button !== 0) return;
    const startY = e.clientY;
    const listIds =
      group === "projects"
        ? workspace.projects.map((p) => p.id)
        : workspace.files.map((f) => f.id);
    if (listIds.length <= 1) return;

    const origIdx = listIds.indexOf(id);
    let dragging = false;
    let currentOver = origIdx;

    const computeOverIndex = (clientY: number): number => {
      const refMap = group === "projects" ? projectRowRefs.current : fileRowRefs.current;
      for (let i = 0; i < listIds.length; i++) {
        const el = refMap.get(listIds[i]);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) {
          return i;
        }
      }
      return listIds.length;
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientY - startY) < 5) return;
      dragging = true;
      currentOver = computeOverIndex(ev.clientY);
      setDragState({ group, draggingId: id, overIndex: currentOver });
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragging) {
        dragJustFinishedRef.current = true;
        setTimeout(() => {
          dragJustFinishedRef.current = false;
        }, 60);
        setDragState(null);
        const filtered = listIds.filter((x) => x !== id);
        let insertAt = currentOver;
        if (origIdx < insertAt) insertAt -= 1;
        insertAt = Math.max(0, Math.min(filtered.length, insertAt));
        filtered.splice(insertAt, 0, id);
        if (filtered.some((val, idx) => val !== listIds[idx])) {
          void reorderEntries(group, filtered);
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const buildProjectMenu = (p: ProjectEntry): ContextMenuItem[] => {
    const loadedStore = getProjectStore(p.id);
    const info = loadedStore?.getState().projectInfo;
    const gitInstalled = Boolean(gitEnv?.available);
    const isGitProject = gitInstalled && p.kind === "git";
    const isSubdirRepo = Boolean(isGitProject && info?.viewPrefix);

    const items: ContextMenuItem[] = [];

    if (p.missing) {
      items.push(
        {
          id: "relocate",
          label: t("workspace.relocate"),
          onClick: () => void relocateEntry({ project: p.id }),
        },
        {
          id: "remove",
          label: t("workspace.removeFromList"),
          danger: true,
          onClick: () => void removeEntry({ project: p.id }),
        },
      );
      return items;
    }

    items.push(
      {
        id: "reveal",
        label: t("projectTree.revealInExplorer"),
        onClick: () => void api.fsReveal({ project: p.id }, ""),
      },
      {
        id: "terminal",
        label: t("projectTree.openInTerminal"),
        onClick: () => void api.fsOpenTerminal(p.id, ""),
      },
      {
        id: "copy-path",
        label: t("projectTree.copyPath"),
        onClick: async () => {
          await writeText(p.path);
          flashStatus(t("projectTree.copied"));
        },
      },
    );

    if (loadedStore) {
      items.push({
        id: "refresh-project",
        label: t("common.refresh"),
        onClick: () => {
          loadedStore.getState().bumpTreeRefresh();
          if (isGitProject) {
            void loadedStore.getState().refreshStatus();
          }
        },
      });
      if (isGitProject) {
        items.push({
          id: "project-git-history",
          label: t("history.title"),
          onClick: () => {
            void activateEntry({ project: p.id }, { forceExpand: true }).then(() => {
              loadedStore.getState().openFileHistory(info?.viewPrefix ?? "", true);
            });
          },
        });
      }
    }

    if (!isGitProject) {
      items.push(
        { id: "sep-git", separator: true },
        {
          id: "init-git",
          label: gitInstalled
            ? t("gitInit.menuItem")
            : `${t("gitInit.menuItem")}（${t("gitInit.needGitTooltip")}）`,
          onClick: () => {
            if (!gitInstalled) {
              showMissingGitNotification(() => setSettingsOpen(true));
              return;
            }
            openGitInitModal(p.id);
          },
        },
      );
    }

    if (isSubdirRepo) {
      items.push(
        { id: "sep-subdir", separator: true },
        {
          id: "open-repo-root",
          label: t("workspace.openRepoRoot"),
          onClick: () => void openRepoRoot(p.id),
        },
      );
    }

    items.push(
      { id: "sep-rm", separator: true },
      {
        id: "remove",
        label: t("workspace.removeFromList"),
        danger: true,
        onClick: () => void removeEntry({ project: p.id }),
      },
    );

    return items;
  };

  const buildFileMenu = (f: LooseFileEntry): ContextMenuItem[] => {
    if (f.temporary) {
      return [
        {
          id: "save-as",
          label: t("workspace.saveAs"),
          shortcut: "Ctrl+S",
          onClick: async () => {
            await activateEntry({ file: f.id });
            await useLooseFileStore.getState().saveTempFileAs(f.id);
          },
        },
        {
          id: "rename-temp",
          label: t("common.rename"),
          onClick: () => setRenameTempTarget(f),
        },
        { id: "sep-temp", separator: true },
        {
          id: "remove",
          label: t("workspace.closeTempFile"),
          danger: true,
          onClick: () => void removeEntry({ file: f.id }),
        },
      ];
    }
    if (f.missing) {
      return [
        {
          id: "relocate",
          label: t("workspace.relocate"),
          onClick: () => void relocateEntry({ file: f.id }),
        },
        {
          id: "remove",
          label: t("workspace.removeFromList"),
          danger: true,
          onClick: () => void removeEntry({ file: f.id }),
        },
      ];
    }
    const parent = parentDirPath(f.path);
    return [
      {
        id: "reveal",
        label: t("projectTree.revealInExplorer"),
        onClick: () => void api.fsReveal({ file: f.id }, ""),
      },
      {
        id: "copy-path",
        label: t("projectTree.copyPath"),
        onClick: async () => {
          await writeText(f.path);
          flashStatus(t("projectTree.copied"));
        },
      },
      {
        id: "open-default",
        label: t("workspace.openWithDefault"),
        onClick: () => void api.fsOpenDefault({ file: f.id }, ""),
      },
      { id: "sep1", separator: true },
      {
        id: "add-parent-project",
        label: t("workspace.addParentAsProject"),
        disabled: !parent,
        onClick: () => {
          if (parent) void openPaths([parent]);
        },
      },
      { id: "sep2", separator: true },
      {
        id: "remove",
        label: t("workspace.removeFromList"),
        danger: true,
        onClick: () => void removeEntry({ file: f.id }),
      },
    ];
  };

  const handleSidebarKeyDown = (e: React.KeyboardEvent) => {
    // Let focused child ProjectTree handle its own keys
    if (e.target !== e.currentTarget) return;
    if (orderedEntries.length === 0) return;

    const cur = focusedEntry ?? workspace.active;
    const curIdx = orderedEntries.findIndex((item) => {
      if (!cur) return false;
      if ("project" in item && "project" in cur) return item.project === cur.project;
      if ("file" in item && "file" in cur) return item.file === cur.file;
      return false;
    });

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = orderedEntries[(curIdx + 1 + orderedEntries.length) % orderedEntries.length];
      setFocusedEntry(next);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const next = orderedEntries[(curIdx - 1 + orderedEntries.length) % orderedEntries.length];
      setFocusedEntry(next);
    } else if (e.key === "Enter" && cur) {
      e.preventDefault();
      void activateEntry(cur, { forceExpand: true });
    } else if (e.key === "Delete" && cur) {
      e.preventDefault();
      const ok = window.confirm("确定要从侧栏移除该条目吗？（不会删除磁盘文件）");
      if (ok) void removeEntry(cur);
    }
  };

  const activeProjectId = isProjectRef(workspace.active) ? workspace.active.project : null;
  const activeFileId = isFileRef(workspace.active) ? workspace.active.file : null;
  const gitInstalled = Boolean(gitEnv?.available);
  const stickyProjectTreeOffset =
    SIDEBAR_SECTION_STICKY_HEIGHT + getSidebarProjectRowHeight(rawUiFontSize) + 6;
  const sectionOrder: ("projects" | "files")[] = workspace.filesFirst
    ? ["files", "projects"]
    : ["projects", "files"];

  const renderProjectsSection = (isSecondSection: boolean) => (
    <div
      key="projects"
      ref={(el) => {
        sectionRefs.current.projects = el;
      }}
      data-testid="sidebar-section-projects"
      style={{
        display: "flex",
        flexDirection: "column",
        flex: "0 0 auto",
        marginTop: isSecondSection ? 8 : 0,
      }}
    >
      <div className="hm-sidebar-sec-sticky">
        <div
          data-testid="sidebar-section-header-projects"
          className={`hm-sidebar-sec-header is-projects${sectionDrag ? " is-grabbing" : ""}${sectionDrag?.dragging === "projects" ? " is-dragging" : ""}`}
          onPointerDown={(e) => startSectionDrag(e, "projects")}
          title={t("workspace.sectionDragHint")}
        >
          <button
            type="button"
            data-testid="sidebar-section-toggle-projects"
            className="hm-sidebar-sec-toggle"
            aria-expanded={!workspace.projectsCollapsed}
            onClick={() => {
              if (sectionDragJustFinishedRef.current) return;
              toggleProjectsCollapsed();
            }}
          >
            <GripVertical size={12} className="hm-sidebar-sec-grip" />
            {workspace.projectsCollapsed ? (
              <ChevronRight size={13} strokeWidth={2.2} style={{ flexShrink: 0, opacity: 0.9 }} />
            ) : (
              <ChevronDown size={13} strokeWidth={2.2} style={{ flexShrink: 0, opacity: 0.9 }} />
            )}
            <Layers size={13.5} style={{ flexShrink: 0 }} />
            <span>{t("workspace.projectsGroup")}</span>
            <span className="hm-sidebar-sec-count">{workspace.projects.length}</span>
          </button>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 1, flexShrink: 0 }}>
            {gitInstalled && (
              <button
                type="button"
                data-section-action="clone"
                className="hm-sidebar-sec-btn"
                title={t("remoteExtra.cloneBtn")}
                onClick={() => setCloneDialogOpen(true)}
              >
                <GitBranch size={13} />
              </button>
            )}
            <button
              type="button"
              data-section-action="add-project"
              className="hm-sidebar-sec-btn"
              title={t("workspace.addProject")}
              onClick={() => void pickFolder()}
            >
              <Plus size={14} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div>

      {!workspace.projectsCollapsed && (
        <div
          style={{
            flex: "0 0 auto",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {workspace.projects.length === 0 ? (
            <div
              style={{
                padding: "14px 12px",
                fontSize: "var(--font-size-ui-sm)",
                color: "var(--text-muted)",
              }}
            >
              {t("workspace.noProjects")}
            </div>
          ) : (
            workspace.projects.map((p, idx) => {
              const isActive = activeProjectId === p.id;
              const isExpanded = isActive && expandedProjectId === p.id && !p.missing;
              const isFocused =
                isProjectRef(focusedEntry) && focusedEntry.project === p.id;
              const isDirty = dirtyProjects.has(p.id);
              const showGitMeta = gitInstalled && p.kind === "git" && !p.missing;
              const showParentDup = duplicateProjectNames.has(p.name.toLowerCase());
              const parentHint = showParentDup ? parentDirName(p.path) : "";
              const showDropBefore =
                dragState?.group === "projects" && dragState.overIndex === idx;
              const showDropAfter =
                dragState?.group === "projects" &&
                idx === workspace.projects.length - 1 &&
                dragState.overIndex === workspace.projects.length;
              const treeLayoutKey = `${workspace.filesFirst ? 1 : 0}:${workspace.filesCollapsed ? 1 : 0}:${workspace.files.length}:${idx}:${rawUiFontSize ?? 0}`;

              const projectRowNode = (
                <div
                  ref={(el) => {
                    if (el) projectRowRefs.current.set(p.id, el);
                    else projectRowRefs.current.delete(p.id);
                  }}
                  data-testid={`sidebar-project-${p.id}`}
                  className="hm-sidebar-project-row"
                  onPointerDown={(e) => startPointerDrag(e, "projects", p.id)}
                  onClick={() => {
                    if (dragJustFinishedRef.current) return;
                    setFocusedEntry({ project: p.id });
                    if (isActive && !p.missing) {
                      toggleExpandedProject(p.id);
                    } else {
                      void activateEntry({ project: p.id }, { forceExpand: true });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFocusedEntry({ project: p.id });
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      target: { kind: "project", entry: p },
                    });
                  }}
                  title={p.missing ? `${p.path}（${t("workspace.pathMissing")}）` : p.path}
                  style={{
                    height: "var(--sidebar-project-row-height)",
                    margin: isExpanded ? 0 : "1px 5px",
                    padding: "0 8px 0 6px",
                    borderRadius: "var(--radius-control)",
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    cursor: "pointer",
                    flexShrink: 0,
                    position: "relative",
                    background: isExpanded
                      ? "linear-gradient(var(--bg-selection), var(--bg-selection)), var(--bg-surface-solid)"
                      : isActive
                        ? "var(--bg-selection)"
                        : isFocused
                          ? "var(--bg-hover)"
                          : "transparent",
                    border: isActive
                      ? "1px solid var(--info-border)"
                      : "1px solid transparent",
                    opacity:
                      dragState?.draggingId === p.id
                        ? 0.45
                        : p.missing
                          ? 0.55
                          : 1,
                    transition: "background 0.14s ease, border-color 0.14s ease",
                  }}
                  onMouseEnter={(e) => {
                    if (!isActive) e.currentTarget.style.background = "var(--bg-hover)";
                  }}
                  onMouseLeave={(e) => {
                    if (!isActive) {
                      e.currentTarget.style.background = isFocused
                        ? "var(--bg-hover)"
                        : "transparent";
                    }
                  }}
                >
                  <span
                    style={{
                      width: 14,
                      display: "inline-flex",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {p.missing ? null : isExpanded ? (
                      <ChevronDown size={13} color="var(--text-secondary)" />
                    ) : (
                      <ChevronRight size={13} color="var(--text-secondary)" />
                    )}
                  </span>

                  {p.missing ? (
                    <AlertTriangle size={13} color="var(--warning)" style={{ flexShrink: 0 }} />
                  ) : showGitMeta ? (
                    <GitBranch size={13} color="var(--git-modified)" style={{ flexShrink: 0 }} />
                  ) : (
                    <Folder size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                  )}

                  <span
                    style={{
                      fontSize: "var(--font-size-ui)",
                      fontWeight: isActive ? 600 : 500,
                      color: isActive ? "var(--bg-selection-text)" : "var(--text-bright)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {p.name}
                  </span>

                  {parentHint && (
                    <span
                      style={{
                        fontSize: "var(--font-size-ui-xs)",
                        color: isActive ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        flexShrink: 1,
                      }}
                    >
                      {parentHint}
                    </span>
                  )}

                  <span style={{ flex: 1 }} />

                  {isExpanded && activeProjectStore && (
                    <CollapseDirsButton store={activeProjectStore} />
                  )}

                  {p.missing && (
                    <span
                      style={{
                        fontSize: "var(--font-size-ui-xs)",
                        color: "var(--warning)",
                        flexShrink: 0,
                      }}
                    >
                      {t("workspace.pathMissing")}
                    </span>
                  )}

                  {isDirty && (
                    <span
                      className="hm-dirty-dot"
                      title="包含未保存的文件"
                    />
                  )}
                </div>
              );

              return (
                <React.Fragment key={p.id}>
                  {showDropBefore && (
                    <div style={{ height: 2, background: "var(--accent)", flexShrink: 0 }} />
                  )}
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      flex: "0 0 auto",
                    }}
                  >
                    {isExpanded ? (
                      <div className="hm-sidebar-project-sticky">{projectRowNode}</div>
                    ) : (
                      projectRowNode
                    )}

                    {/* Accordion Embedded Project Tree (only for the single expanded active project) */}
                    {isExpanded && activeProjectStore && (
                      <ProjectTree
                        store={activeProjectStore}
                        gitAvailable={gitAvailable}
                        scrollContainerRef={sidebarScrollRef}
                        stickyTopOffset={stickyProjectTreeOffset}
                        layoutKey={treeLayoutKey}
                      />
                    )}
                  </div>
                  {showDropAfter && (
                    <div style={{ height: 2, background: "var(--accent)", flexShrink: 0 }} />
                  )}
                </React.Fragment>
              );
            })
          )}
        </div>
      )}
    </div>
  );

  const renderFilesSection = (isSecondSection: boolean) => (
    <div
      key="files"
      ref={(el) => {
        sectionRefs.current.files = el;
      }}
      data-testid="sidebar-section-files"
      style={{
        display: "flex",
        flexDirection: "column",
        flex: "0 0 auto",
        marginTop: isSecondSection ? 8 : 0,
      }}
    >
      <div className="hm-sidebar-sec-sticky">
        <div
          data-testid="sidebar-section-header-files"
          className={`hm-sidebar-sec-header is-files${sectionDrag ? " is-grabbing" : ""}${sectionDrag?.dragging === "files" ? " is-dragging" : ""}`}
          onPointerDown={(e) => startSectionDrag(e, "files")}
          title={t("workspace.sectionDragHint")}
        >
          <button
            type="button"
            data-testid="sidebar-section-toggle-files"
            className="hm-sidebar-sec-toggle"
            aria-expanded={!workspace.filesCollapsed}
            onClick={() => {
              if (sectionDragJustFinishedRef.current) return;
              toggleFilesCollapsed();
            }}
          >
            <GripVertical size={12} className="hm-sidebar-sec-grip" />
            {workspace.filesCollapsed ? (
              <ChevronRight size={13} strokeWidth={2.2} style={{ flexShrink: 0, opacity: 0.9 }} />
            ) : (
              <ChevronDown size={13} strokeWidth={2.2} style={{ flexShrink: 0, opacity: 0.9 }} />
            )}
            <Files size={13.5} style={{ flexShrink: 0 }} />
            <span>{t("workspace.filesGroup")}</span>
            <span className="hm-sidebar-sec-count">{workspace.files.length}</span>
          </button>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 1, flexShrink: 0 }}>
            <button
              type="button"
              data-section-action="open-file"
              data-testid="open-loose-file-btn"
              className="hm-sidebar-sec-btn"
              title={t("workspace.addFile")}
              onClick={() => void pickFiles()}
            >
              <FolderOpen size={12.5} />
            </button>
            <button
              type="button"
              data-section-action="new-temp-file"
              data-testid="create-temp-file-btn"
              className="hm-sidebar-sec-btn"
              title={t("workspace.newTempFile")}
              onClick={() => void createTempFile()}
            >
              <Plus size={14} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div>

      {!workspace.filesCollapsed && (
        <div style={{ flex: "0 0 auto", display: "flex", flexDirection: "column" }}>
          {workspace.files.length === 0 ? (
            <div
              style={{
                padding: "10px 12px",
                fontSize: "var(--font-size-ui-sm)",
                color: "var(--text-muted)",
              }}
            >
              {t("workspace.noFiles")}
            </div>
          ) : (
            workspace.files.map((f, idx) => {
              const isActive = activeFileId === f.id;
              const isFocused = isFileRef(focusedEntry) && focusedEntry.file === f.id;
              const isDirty = dirtyFiles.has(f.id);
              const showParentDup =
                !f.temporary && !f.missing && duplicateFileNames.has(f.name.toLowerCase());
              const parentHint = showParentDup ? parentDirName(f.path) : "";
              const showDropBefore =
                dragState?.group === "files" && dragState.overIndex === idx;
              const showDropAfter =
                dragState?.group === "files" &&
                idx === workspace.files.length - 1 &&
                dragState.overIndex === workspace.files.length;

              return (
                <React.Fragment key={f.id}>
                  {showDropBefore && (
                    <div style={{ height: 2, background: "var(--accent)" }} />
                  )}
                  <div
                    ref={(el) => {
                      if (el) fileRowRefs.current.set(f.id, el);
                      else fileRowRefs.current.delete(f.id);
                    }}
                    data-testid={`sidebar-file-${f.id}`}
                    onPointerDown={(e) => startPointerDrag(e, "files", f.id)}
                    onClick={() => {
                      if (dragJustFinishedRef.current) return;
                      setFocusedEntry({ file: f.id });
                      void activateEntry({ file: f.id });
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setFocusedEntry({ file: f.id });
                      setCtxMenu({
                        x: e.clientX,
                        y: e.clientY,
                        target: { kind: "file", entry: f },
                      });
                    }}
                    title={
                      f.temporary
                        ? `${f.name}（${t("workspace.tempFileLabel")}）`
                        : f.missing
                          ? `${f.path}（${t("workspace.pathMissing")}）`
                          : f.path
                    }
                    style={{
                      height: "var(--sidebar-file-row-height)",
                      margin: "1px 5px",
                      padding: "0 8px 0 10px",
                      borderRadius: "var(--radius-control)",
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      cursor: "pointer",
                      background: isActive
                        ? "var(--bg-selection)"
                        : isFocused
                          ? "var(--bg-hover)"
                          : "transparent",
                      border: isActive
                        ? "1px solid var(--info-border)"
                        : "1px solid transparent",
                      opacity:
                        dragState?.draggingId === f.id
                          ? 0.45
                          : f.missing
                            ? 0.55
                            : 1,
                      transition: "background 0.14s ease, border-color 0.14s ease",
                    }}
                    onMouseEnter={(e) => {
                      if (!isActive) e.currentTarget.style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) => {
                      if (!isActive) {
                        e.currentTarget.style.background = isFocused
                          ? "var(--bg-hover)"
                          : "transparent";
                      }
                    }}
                  >
                    {f.missing ? (
                      <AlertTriangle size={13} color="var(--warning)" style={{ flexShrink: 0 }} />
                    ) : f.temporary ? (
                      <FilePenLine size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                    ) : (
                      <FileText size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                    )}

                    <span
                      style={{
                        fontSize: "var(--font-size-ui)",
                        fontWeight: isActive ? 600 : 400,
                        color: isActive ? "var(--bg-selection-text)" : "var(--text-bright)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        minWidth: 0,
                      }}
                    >
                      {f.name}
                    </span>

                    {f.temporary ? (
                      <span
                        style={{
                          fontSize: "var(--font-size-ui-xs)",
                          color: isActive ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                          whiteSpace: "nowrap",
                          flexShrink: 0,
                        }}
                      >
                        {t("workspace.tempFileLabel")}
                      </span>
                    ) : parentHint ? (
                      <span
                        style={{
                          fontSize: "var(--font-size-ui-xs)",
                          color: isActive ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          flexShrink: 1,
                        }}
                      >
                        {parentHint}
                      </span>
                    ) : null}

                    <span style={{ flex: 1 }} />

                    {f.missing && (
                      <span
                        style={{
                          fontSize: "var(--font-size-ui-xs)",
                          color: "var(--warning)",
                          flexShrink: 0,
                        }}
                      >
                        {t("workspace.pathMissing")}
                      </span>
                    )}

                    {isDirty && (
                      <span
                        className="hm-dirty-dot"
                        title={t("editor.unsavedIndicator")}
                      />
                    )}
                  </div>
                  {showDropAfter && (
                    <div style={{ height: 2, background: "var(--accent)" }} />
                  )}
                </React.Fragment>
              );
            })
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={sidebarScrollRef}
      data-testid="workspace-sidebar-scroll"
      tabIndex={0}
      onKeyDown={handleSidebarKeyDown}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        position: "relative",
        background: "transparent",
        outline: "none",
        overflowY: "auto",
        overflowX: "hidden",
        paddingBottom: 12,
      }}
    >
      {sectionDrag?.dropSide === "before" && (
        <div style={{ height: 2, background: "var(--accent)", flexShrink: 0 }} />
      )}
      {sectionOrder.map((sec, idx) =>
        sec === "projects"
          ? renderProjectsSection(idx === 1)
          : renderFilesSection(idx === 1),
      )}
      {sectionDrag?.dropSide === "after" && (
        <div style={{ height: 2, background: "var(--accent)", flexShrink: 0 }} />
      )}

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={
            ctxMenu.target.kind === "project"
              ? buildProjectMenu(ctxMenu.target.entry)
              : buildFileMenu(ctxMenu.target.entry)
          }
          onClose={() => setCtxMenu(null)}
        />
      )}

      {renameTempTarget && (
        <PromptDialog
          title={t("workspace.renameTempFile")}
          label={t("workspace.renameTempFilePrompt")}
          initialValue={renameTempTarget.name}
          onConfirm={(val) => {
            const target = renameTempTarget;
            setRenameTempTarget(null);
            void renameTempFile(target.id, val);
          }}
          onCancel={() => setRenameTempTarget(null)}
        />
      )}
    </div>
  );
};
