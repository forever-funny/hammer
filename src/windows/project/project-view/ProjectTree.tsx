import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useStore } from "zustand";
import {
  ChevronDown,
  ChevronRight,
  File,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { FsEntry, Scope, StatusEntry } from "@/ipc/types";
import { useAppConfigStore } from "@/stores/appConfigStore";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";
import { getTreeRowHeight, normalizeUiFontSize } from "@/theme/themeUtils";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";
import { PromptDialog } from "@/components/PromptDialog";

interface FlatTreeRow {
  entry: FsEntry;
  depth: number;
  expanded: boolean;
}

function FileTypeIcon({
  entry,
  expanded,
  size,
}: {
  entry: FsEntry;
  expanded: boolean;
  size: number;
}) {
  if (entry.isDir) {
    return expanded ? (
      <FolderOpen size={size} color="#8c939e" style={{ flexShrink: 0 }} />
    ) : (
      <Folder size={size} color="#8c939e" style={{ flexShrink: 0 }} />
    );
  }
  const lower = entry.name.toLowerCase();
  if (/\.(png|jpg|jpeg|gif|svg|webp|ico|bmp)$/.test(lower)) {
    return <ImageIcon size={size} color="#c77dbb" style={{ flexShrink: 0 }} />;
  }
  if (/\.(json|jsonc|yaml|yml|toml|xml|properties|ini)$/.test(lower)) {
    return <FileJson size={size} color="#e0a84c" style={{ flexShrink: 0 }} />;
  }
  if (/\.(md|markdown|txt)$/.test(lower)) {
    return <FileText size={size} color="#6897bb" style={{ flexShrink: 0 }} />;
  }
  if (/\.(ts|tsx|js|jsx|rs|java|kt|go|py|c|cpp|cs|html|css|scss|sql|sh)$/.test(lower)) {
    return <FileCode2 size={size} color="#56a8f5" style={{ flexShrink: 0 }} />;
  }
  return <File size={size} color="#868a91" style={{ flexShrink: 0 }} />;
}

interface Props {
  store: ProjectStoreApi;
  gitAvailable: boolean;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  stickyTopOffset?: number;
  layoutKey?: string;
}

export const ProjectTree: React.FC<Props> = ({
  store,
  gitAvailable,
  scrollContainerRef,
  stickyTopOffset = 0,
  layoutKey,
}) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const projectInfo = useStore(store, (s) => s.projectInfo);
  const status = useStore(store, (s) => s.status);
  const expandedDirs = useStore(store, (s) => s.expandedDirs);
  const toggleExpandedDir = useStore(store, (s) => s.toggleExpandedDir);
  const setDirExpanded = useStore(store, (s) => s.setDirExpanded);
  const locateRequestNonce = useStore(store, (s) => s.locateRequestNonce);
  const treeRefreshNonce = useStore(store, (s) => s.treeRefreshNonce);
  const activeTabRelPath = useStore(
    store,
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.relPath ?? null,
  );
  const openFile = useStore(store, (s) => s.openFile);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const openRollbackModal = useStore(store, (s) => s.openRollbackModal);
  const openFileHistory = useStore(store, (s) => s.openFileHistory);
  const selectedTreeNode = useStore(store, (s) => s.selectedTreeNode);
  const setSelectedTreeNode = useStore(store, (s) => s.setSelectedTreeNode);
  const flashStatus = useAppConfigStore((s) => s.flashStatus);
  const rawUiFontSize = useAppConfigStore((s) => s.settings?.uiFontSize);
  const uiFontSize = normalizeUiFontSize(rawUiFontSize);
  const rowHeight = getTreeRowHeight(uiFontSize);
  const iconSize = Math.max(13, Math.round(uiFontSize * 1.08));
  const chevronSize = Math.max(12, Math.round(uiFontSize));

  const scope: Scope = useMemo(() => ({ project: projectId }), [projectId]);
  const rootPrefix = projectInfo?.viewPrefix ?? "";

  const [dirChildren, setDirChildren] = useState<Map<string, FsEntry[]>>(new Map());
  const selectedPath = selectedTreeNode?.relPath ?? null;
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: FsEntry | null } | null>(
    null,
  );
  const [prompt, setPrompt] = useState<{
    mode: "newFile" | "newFolder" | "rename";
    baseDir: string;
    targetEntry?: FsEntry;
  } | null>(null);

  const internalScrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const useExternalScroll = Boolean(scrollContainerRef);

  const updateScrollMargin = useCallback(() => {
    const scrollEl = scrollContainerRef?.current;
    const listEl = listRef.current;
    if (!scrollEl || !listEl) return;
    const next = Math.max(
      0,
      Math.round(
        listEl.getBoundingClientRect().top -
          scrollEl.getBoundingClientRect().top +
          scrollEl.scrollTop,
      ),
    );
    setScrollMargin((prev) => (prev === next ? prev : next));
  }, [scrollContainerRef]);

  useLayoutEffect(() => {
    if (!useExternalScroll) {
      setScrollMargin(0);
      return;
    }
    updateScrollMargin();
  }, [useExternalScroll, updateScrollMargin, projectId, rootPrefix, uiFontSize, layoutKey]);

  useEffect(() => {
    const scrollEl = scrollContainerRef?.current;
    if (!scrollEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      updateScrollMargin();
    });
    ro.observe(scrollEl);
    return () => ro.disconnect();
  }, [scrollContainerRef, updateScrollMargin]);

  const loadDir = useCallback(
    async (relPath: string) => {
      try {
        const entries = await api.fsListDir(projectId, relPath);
        setDirChildren((prev) => {
          const next = new Map(prev);
          next.set(relPath, entries);
          return next;
        });
      } catch {
        // ignore unreadable dirs
      }
    },
    [projectId],
  );

  // Reset cache when switching to another project or viewPrefix changes
  useEffect(() => {
    setDirChildren(new Map());
  }, [projectId, rootPrefix]);

  useEffect(() => {
    if (!projectInfo) return;
    void loadDir(rootPrefix);
    for (const dir of expandedDirs) {
      void loadDir(dir);
    }
  }, [projectInfo, rootPrefix, treeRefreshNonce, loadDir]); // eslint-disable-line react-hooks/exhaustive-deps

  const fileStatusMap = useMemo(() => {
    const map = new Map<string, StatusEntry>();
    if (!gitAvailable) return map;
    for (const e of status?.entries ?? []) {
      map.set(e.path, e);
    }
    return map;
  }, [status, gitAvailable]);

  const flatRows = useMemo(() => {
    const out: FlatTreeRow[] = [];
    const walk = (parentRel: string, depth: number) => {
      const items = dirChildren.get(parentRel);
      if (!items) return;
      for (const entry of items) {
        const expanded = entry.isDir && expandedDirs.has(entry.relPath);
        out.push({ entry, depth, expanded });
        if (expanded) {
          walk(entry.relPath, depth + 1);
        }
      }
    };
    walk(rootPrefix, 0);
    return out;
  }, [dirChildren, expandedDirs, rootPrefix]);

  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => scrollContainerRef?.current ?? internalScrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 16,
    scrollMargin: useExternalScroll ? scrollMargin : 0,
    scrollPaddingStart: useExternalScroll ? stickyTopOffset : 0,
    scrollPaddingEnd: useExternalScroll ? 12 : 0,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, scrollMargin, virtualizer]);

  const locateFile = useCallback(
    async (relPath: string) => {
      const parts = relPath.split("/");
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        if (!rootPrefix || acc === rootPrefix || acc.startsWith(`${rootPrefix}/`)) {
          if (acc !== rootPrefix) {
            setDirExpanded(acc, true);
          }
          await loadDir(acc);
        }
      }
      setSelectedTreeNode({ relPath, isDir: false });
    },
    [loadDir, setDirExpanded, setSelectedTreeNode, rootPrefix],
  );

  const refreshTree = useCallback(() => {
    void loadDir(rootPrefix);
    for (const dir of expandedDirs) {
      void loadDir(dir);
    }
  }, [loadDir, rootPrefix, expandedDirs]);

  useEffect(() => {
    if (!projectInfo || !activeTabRelPath) return;
    void locateFile(activeTabRelPath);
  }, [projectInfo, activeTabRelPath, locateFile]);

  useEffect(() => {
    if (locateRequestNonce === 0 || !activeTabRelPath) return;
    void locateFile(activeTabRelPath);
  }, [locateRequestNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedPath) return;
    const idx = flatRows.findIndex((r) => r.entry.relPath === selectedPath);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: "auto" });
    }
  }, [selectedPath, flatRows.length, locateRequestNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleToggleDir = async (relPath: string) => {
    const willExpand = !expandedDirs.has(relPath);
    toggleExpandedDir(relPath);
    if (willExpand) {
      await loadDir(relPath);
    }
  };

  const handleDelete = async (entry: FsEntry) => {
    const ok = window.confirm(t("projectTree.confirmDelete", { name: entry.name }));
    if (!ok) return;
    try {
      await api.fsDelete(projectId, entry.relPath);
      const parent = entry.relPath.includes("/")
        ? entry.relPath.slice(0, entry.relPath.lastIndexOf("/"))
        : "";
      await loadDir(parent);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const buildContextItems = (entry: FsEntry | null): ContextMenuItem[] => {
    const baseDir = !entry
      ? rootPrefix
      : entry.isDir
        ? entry.relPath
        : entry.relPath.includes("/")
          ? entry.relPath.slice(0, entry.relPath.lastIndexOf("/"))
          : "";

    const items: ContextMenuItem[] = [
      {
        id: "new-file",
        label: t("projectTree.newFile"),
        shortcut: "Alt+Insert",
        onClick: () => setPrompt({ mode: "newFile", baseDir }),
      },
      {
        id: "new-folder",
        label: t("projectTree.newFolder"),
        onClick: () => setPrompt({ mode: "newFolder", baseDir }),
      },
    ];

    if (entry) {
      items.push(
        { id: "sep1", separator: true },
        {
          id: "rename",
          label: t("projectTree.rename"),
          shortcut: "Shift+F6",
          onClick: () => setPrompt({ mode: "rename", baseDir, targetEntry: entry }),
        },
        {
          id: "delete",
          label: t("projectTree.deleteToTrash"),
          shortcut: "Delete",
          danger: true,
          onClick: () => void handleDelete(entry),
        },
        { id: "sep2", separator: true },
        {
          id: "copy-abs",
          label: t("projectTree.copyPath"),
          onClick: async () => {
            const abs = await api.fsAbsPath(scope, entry.relPath);
            await writeText(abs);
            flashStatus(t("projectTree.copied"));
          },
        },
        {
          id: "copy-rel",
          label: t("projectTree.copyRelPath"),
          onClick: async () => {
            await writeText(entry.relPath);
            flashStatus(t("projectTree.copied"));
          },
        },
        { id: "sep3", separator: true },
        {
          id: "reveal",
          label: t("projectTree.revealInExplorer"),
          onClick: () => void api.fsReveal(scope, entry.relPath),
        },
        {
          id: "terminal",
          label: t("projectTree.openInTerminal"),
          onClick: () => void api.fsOpenTerminal(projectId, entry.relPath),
        },
      );

      const st = fileStatusMap.get(entry.relPath);
      if (gitAvailable) {
        if (entry.isDir) {
          items.push(
            { id: "sep4", separator: true },
            {
              id: "git-dir-history",
              label: t("history.title"),
              onClick: () => openFileHistory(entry.relPath, true),
            },
          );
        } else {
          items.push({ id: "sep4", separator: true });
          if (st && !st.isUntracked) {
            items.push(
              {
                id: "git-diff",
                label: t("projectTree.showDiff"),
                onClick: () =>
                  openDiffTab({
                    relPath: entry.relPath,
                    origPath: st.origPath,
                    isDeleted: st.status === "deleted",
                  }),
              },
              {
                id: "git-rollback",
                label: t("projectTree.rollback"),
                danger: true,
                onClick: () => openRollbackModal([entry.relPath]),
              },
            );
          }
          if (st?.isUntracked) {
            items.push({
              id: "git-add",
              label: t("projectTree.addToVcs"),
              onClick: () => void api.gitAdd(projectId, [entry.relPath]),
            });
          } else {
            items.push({
              id: "git-history",
              label: t("history.title"),
              onClick: () => openFileHistory(entry.relPath, false),
            });
          }
          if (!entry.ignored) {
            items.push({
              id: "git-ignore",
              label: t("projectTree.addToGitignore"),
              onClick: () => void api.gitIgnoreAdd(projectId, [entry.relPath]),
            });
          }
        }
      }
    } else if (gitAvailable) {
      items.push(
        { id: "sep-root-hist", separator: true },
        {
          id: "git-root-history",
          label: t("history.title"),
          onClick: () => openFileHistory(rootPrefix, true),
        },
      );
    }

    items.push(
      { id: "sep-refresh", separator: true },
      {
        id: "refresh-tree",
        label: t("common.refresh"),
        onClick: refreshTree,
      },
    );

    return items;
  };

  const handlePromptConfirm = async (val: string) => {
    if (!prompt) return;
    try {
      if (prompt.mode === "newFile" || prompt.mode === "newFolder") {
        const cleanVal = val.replace(/\\/g, "/").replace(/^\/+/, "");
        const targetRel = prompt.baseDir ? `${prompt.baseDir}/${cleanVal}` : cleanVal;
        await api.fsCreate(projectId, targetRel, prompt.mode === "newFolder");
        if (prompt.baseDir && prompt.baseDir !== rootPrefix) {
          setDirExpanded(prompt.baseDir, true);
        }
        await loadDir(prompt.baseDir);
        if (prompt.mode === "newFile") {
          await openFile(targetRel);
        }
      } else if (prompt.mode === "rename" && prompt.targetEntry) {
        const oldRel = prompt.targetEntry.relPath;
        const parent = oldRel.includes("/") ? oldRel.slice(0, oldRel.lastIndexOf("/")) : "";
        const newRel = parent ? `${parent}/${val}` : val;
        await api.fsRename(projectId, oldRel, newRel);
        await loadDir(parent);
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    } finally {
      setPrompt(null);
    }
  };

  const getColorClass = (entry: FsEntry): string => {
    if (!gitAvailable) return "";
    if (entry.ignored) return "git-status-ignored";
    if (entry.isDir) {
      const ds = status?.dirStatuses[entry.relPath];
      return ds ? `git-status-${ds}` : "";
    }
    const st = fileStatusMap.get(entry.relPath);
    return st ? `git-status-${st.status}` : "";
  };

  return (
    <div
      data-testid="project-tree-container"
      style={
        useExternalScroll
          ? {
              display: "flex",
              flexDirection: "column",
              flex: "0 0 auto",
              background: "transparent",
            }
          : {
              display: "flex",
              flexDirection: "column",
              flex: "0 1 auto",
              minHeight:
                flatRows.length > 0 ? Math.min(rowHeight * 4, virtualizer.getTotalSize()) : 0,
              overflow: "hidden",
              background: "transparent",
            }
      }
      onKeyDown={(e) => {
        if (!selectedPath) return;
        const row = flatRows.find((r) => r.entry.relPath === selectedPath);
        if (!row) return;
        if (e.key === "F6" && e.shiftKey) {
          e.preventDefault();
          setPrompt({ mode: "rename", baseDir: rootPrefix, targetEntry: row.entry });
        } else if (e.key === "Delete") {
          e.preventDefault();
          void handleDelete(row.entry);
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (row.entry.isDir) void handleToggleDir(row.entry.relPath);
          else void openFile(row.entry.relPath);
        }
      }}
      tabIndex={0}
    >
      {/* Virtualized Tree Area (indented one level inside accordion project row) */}
      <div
        ref={useExternalScroll ? undefined : internalScrollRef}
        style={
          useExternalScroll
            ? { position: "relative", paddingTop: 2 }
            : { flex: "0 1 auto", minHeight: 0, overflow: "auto", position: "relative", paddingTop: 2 }
        }
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
      >
        <div ref={listRef}>
          {flatRows.length === 0 ? (
            <div style={{ padding: "10px 24px", fontSize: "var(--font-size-ui-sm)", color: "var(--text-muted)" }}>
              {t("projectTree.emptyDir")}
            </div>
          ) : (
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualizer.getVirtualItems().map((vItem) => {
                const row = flatRows[vItem.index];
                const { entry, depth, expanded } = row;
                const isSelected = selectedPath === entry.relPath;
                const colorClass = getColorClass(entry);
                const indentPx = depth <= 4 ? depth * 14 : 56 + (depth - 4) * 10;

                return (
                  <div
                    key={entry.relPath}
                    data-testid={`tree-node-${entry.relPath}`}
                    title={entry.relPath}
                    onClick={() => {
                      setSelectedTreeNode({ relPath: entry.relPath, isDir: entry.isDir });
                      if (entry.isDir) {
                        void handleToggleDir(entry.relPath);
                      } else {
                        void openFile(entry.relPath);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setSelectedTreeNode({ relPath: entry.relPath, isDir: entry.isDir });
                      setCtxMenu({ x: e.clientX, y: e.clientY, entry });
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 6,
                      width: "calc(100% - 12px)",
                      height: rowHeight,
                      transform: `translateY(${vItem.start - virtualizer.options.scrollMargin}px)`,
                      display: "flex",
                      alignItems: "center",
                      gap: 5,
                      paddingLeft: 12 + indentPx,
                      paddingRight: 8,
                      borderRadius: "var(--radius-sm)",
                      cursor: "pointer",
                      background: isSelected ? "var(--bg-selection)" : "transparent",
                      opacity: entry.hidden && !(gitAvailable && entry.ignored) ? 0.78 : 1,
                      transition: "background 0.12s ease",
                    }}
                    onMouseEnter={(e) => {
                      if (!isSelected) e.currentTarget.style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) => {
                      if (!isSelected) e.currentTarget.style.background = "transparent";
                    }}
                  >
                    <span
                      style={{
                        width: 14,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      {entry.isDir ? (
                        expanded ? (
                          <ChevronDown size={chevronSize} color="var(--text-secondary)" />
                        ) : (
                          <ChevronRight size={chevronSize} color="var(--text-secondary)" />
                        )
                      ) : null}
                    </span>
                    <FileTypeIcon entry={entry} expanded={expanded} size={iconSize} />
                    <span
                      className={colorClass}
                      style={{
                        fontSize: "var(--font-size-ui)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        color: isSelected && !colorClass ? "var(--bg-selection-text)" : undefined,
                      }}
                    >
                      {entry.name}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildContextItems(ctxMenu.entry)}
          onClose={() => setCtxMenu(null)}
        />
      )}

      {prompt && (
        <PromptDialog
          title={
            prompt.mode === "newFile"
              ? t("projectTree.newFile")
              : prompt.mode === "newFolder"
                ? t("projectTree.newFolder")
                : t("projectTree.rename")
          }
          label={
            prompt.mode === "newFile"
              ? t("projectTree.enterFileName")
              : prompt.mode === "newFolder"
                ? t("projectTree.enterFolderName")
                : t("projectTree.enterNewName")
          }
          initialValue={prompt.mode === "rename" ? prompt.targetEntry?.name ?? "" : ""}
          onConfirm={(v) => void handlePromptConfirm(v)}
          onCancel={() => setPrompt(null)}
        />
      )}
    </div>
  );
};
