import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useStore } from "zustand";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  FileCode2,
  Files,
  Folder,
  FolderTree,
  GitBranch,
  GitCompare,
  GitMerge,
  Hash,
  History,
  LocateFixed,
  RefreshCw,
  RotateCcw,
  Search,
  Tag,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type {
  CommitDetails,
  PathHistoryEntry,
  StatusEntry,
} from "@/ipc/types";
import {
  buildChangeSectionTree,
  type ChangeTreeNode,
} from "@/features/change-tree/buildTree";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useNotifications } from "@/stores/notifications";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";

const PAGE_LIMIT = 200;

function formatDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function baseNameOf(relPath: string): string {
  const parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

function isPathInsideDir(filePath: string, dirPath: string): boolean {
  const cleanDir = dirPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleanDir) return true;
  const cleanFile = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return cleanFile === cleanDir || cleanFile.startsWith(`${cleanDir}/`);
}

function fileStatusShortCode(status: string | null): { char: string; cls: string } | null {
  switch (status) {
    case "added":
      return { char: "A", cls: "git-status-added" };
    case "deleted":
      return { char: "D", cls: "git-status-deleted" };
    case "renamed":
      return { char: "R", cls: "git-status-renamed" };
    case "copied":
      return { char: "C", cls: "git-status-copied" };
    case "modified":
      return { char: "M", cls: "git-status-modified" };
    case "typechanged":
      return { char: "T", cls: "git-status-typechanged" };
    default:
      return null;
  }
}

export const FileHistoryPanel: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const projectInfo = useStore(store, (s) => s.projectInfo);
  const refsVersion = useStore(store, (s) => s.refsVersion);
  const historyTarget = useStore(store, (s) => s.historyTarget);
  const historyTargetPath = useStore(store, (s) => s.historyTargetPath);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const openFile = useStore(store, (s) => s.openFile);
  const openFileHistory = useStore(store, (s) => s.openFileHistory);
  const jumpToLogCommit = useStore(store, (s) => s.jumpToLogCommit);
  const setCompareModal = useStore(store, (s) => s.setCompareModal);
  const flashStatus = useAppConfigStore((s) => s.flashStatus);

  const effectiveTarget = useMemo(() => {
    if (historyTarget) return historyTarget;
    if (historyTargetPath !== null) {
      return { relPath: historyTargetPath, isDir: historyTargetPath === "" };
    }
    return null;
  }, [historyTarget, historyTargetPath]);

  const targetPath = effectiveTarget?.relPath ?? "";
  const targetIsDir = effectiveTarget?.isDir ?? false;

  // JetBrains-style toolbar filters
  const [textQuery, setTextQuery] = useState("");
  const [allBranches, setAllBranches] = useState(false);
  const [followRenames, setFollowRenames] = useState(true);
  const [noMerges, setNoMerges] = useState(false);
  const [authorFilter, setAuthorFilter] = useState("");
  const [datePreset, setDatePreset] = useState("all");
  const [showHashCol, setShowHashCol] = useState(true);

  // History list state
  const [entries, setEntries] = useState<PathHistoryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [resolvedIsDir, setResolvedIsDir] = useState(targetIsDir);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Selection (supports single selection + JetBrains 2-commit comparison via Ctrl/Meta+Click)
  const [selectedShas, setSelectedShas] = useState<string[]>([]);
  const primarySha = selectedShas.length > 0 ? selectedShas[selectedShas.length - 1] : null;

  // Right details pane state
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsGroupByDir, setDetailsGroupByDir] = useState(true);
  const [showAllCommitFiles, setShowAllCommitFiles] = useState(false);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [leftRatio, setLeftRatio] = useState(0.58);

  // Context menus
  const [commitCtxMenu, setCommitCtxMenu] = useState<{
    x: number;
    y: number;
    entry: PathHistoryEntry;
  } | null>(null);
  const [fileCtxMenu, setFileCtxMenu] = useState<{
    x: number;
    y: number;
    file: StatusEntry;
  } | null>(null);

  const splitContainerRef = useRef<HTMLDivElement>(null);

  // Reset scope-specific state when target changes
  useEffect(() => {
    setSelectedShas([]);
    setDetails(null);
    setCollapsedDirs(new Set());
    setShowAllCommitFiles(false);
    setResolvedIsDir(targetIsDir);
  }, [targetPath, targetIsDir]);

  const dateFrom = useMemo(() => {
    if (datePreset === "7d") return daysAgoIso(7);
    if (datePreset === "30d") return daysAgoIso(30);
    if (datePreset === "90d") return daysAgoIso(90);
    return null;
  }, [datePreset]);

  const fetchHistory = useCallback(
    async (append: boolean) => {
      if (!effectiveTarget) {
        setEntries([]);
        setHasMore(false);
        return;
      }
      if (append) setLoadingMore(true);
      else setLoading(true);

      try {
        const skip = append ? entries.length : 0;
        const page = await api.gitPathHistory(projectId, {
          relPath: targetPath,
          isDir: targetIsDir,
          allBranches,
          followRenames,
          noMerges,
          text: textQuery.trim() || null,
          author: authorFilter.trim() || null,
          dateFrom,
          skip,
          limit: PAGE_LIMIT,
        });
        setResolvedIsDir(page.isDir);
        setHasMore(page.hasMore);
        if (append) {
          setEntries((prev) => {
            const seen = new Set(prev.map((x) => x.sha));
            return [...prev, ...page.entries.filter((x) => !seen.has(x.sha))];
          });
        } else {
          setEntries(page.entries);
          setSelectedShas((prev) => {
            const kept = prev.filter((sha) => page.entries.some((e) => e.sha === sha));
            if (kept.length > 0) return kept;
            return page.entries.length > 0 ? [page.entries[0].sha] : [];
          });
        }
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      } finally {
        if (append) setLoadingMore(false);
        else setLoading(false);
      }
    },
    [
      effectiveTarget,
      projectId,
      targetPath,
      targetIsDir,
      allBranches,
      followRenames,
      noMerges,
      textQuery,
      authorFilter,
      dateFrom,
      entries.length,
    ],
  );

  // Trigger initial load on target / filter / ref changes (debounced for typing)
  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchHistory(false);
    }, 100);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    projectId,
    targetPath,
    targetIsDir,
    allBranches,
    followRenames,
    noMerges,
    textQuery,
    authorFilter,
    dateFrom,
    refsVersion,
  ]);

  // Load selected commit details
  useEffect(() => {
    if (!primarySha) {
      setDetails(null);
      return;
    }
    let cancelled = false;
    setDetailsLoading(true);
    void api
      .gitCommitDetails(projectId, primarySha)
      .then((d) => {
        if (!cancelled) setDetails(d);
      })
      .catch((err) => {
        if (!cancelled) {
          const ae = parseAppError(err);
          useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, primarySha]);

  const primaryEntry = useMemo(
    () => (primarySha ? entries.find((e) => e.sha === primarySha) ?? null : null),
    [entries, primarySha],
  );

  // Resolve chronological order when 2 commits are selected (index in entries: smaller index = newer)
  const selectedPair = useMemo(() => {
    if (selectedShas.length !== 2) return null;
    const idxA = entries.findIndex((e) => e.sha === selectedShas[0]);
    const idxB = entries.findIndex((e) => e.sha === selectedShas[1]);
    if (idxA < 0 || idxB < 0) return null;
    const newer = idxA < idxB ? entries[idxA] : entries[idxB];
    const older = idxA < idxB ? entries[idxB] : entries[idxA];
    return { older, newer };
  }, [entries, selectedShas]);

  // Scoped files vs all affected files in the selected commit (JetBrains Show All Affected Files)
  const { displayedFiles, scopedFileCount, totalFileCount } = useMemo(() => {
    if (!details) {
      return { displayedFiles: [] as StatusEntry[], scopedFileCount: 0, totalFileCount: 0 };
    }
    const all = details.files;
    if (resolvedIsDir) {
      if (!targetPath) {
        return { displayedFiles: all, scopedFileCount: all.length, totalFileCount: all.length };
      }
      const scoped = all.filter(
        (f) =>
          isPathInsideDir(f.path, targetPath) ||
          (f.origPath ? isPathInsideDir(f.origPath, targetPath) : false),
      );
      return {
        displayedFiles: showAllCommitFiles || scoped.length === 0 ? all : scoped,
        scopedFileCount: scoped.length,
        totalFileCount: all.length,
      };
    }

    const matchPath = primaryEntry?.pathAtCommit || targetPath;
    const origMatch = primaryEntry?.origPath ?? null;
    const scoped = all.filter(
      (f) =>
        f.path === matchPath ||
        f.path === targetPath ||
        (origMatch ? f.origPath === origMatch || f.path === origMatch : false),
    );
    return {
      displayedFiles: showAllCommitFiles || scoped.length === 0 ? all : scoped,
      scopedFileCount: scoped.length,
      totalFileCount: all.length,
    };
  }, [details, resolvedIsDir, targetPath, showAllCommitFiles, primaryEntry]);

  const detailTreeNodes = useMemo(() => {
    if (displayedFiles.length === 0) return [];
    const root = buildChangeSectionTree({
      sectionId: "history-detail",
      sectionLabel: "files",
      entries: displayedFiles,
      checkedPaths: new Set<string>(),
      groupBy: { directory: detailsGroupByDir, module: false },
      modules: [],
      rootModuleLabel: "",
    });
    return root.children;
  }, [displayedFiles, detailsGroupByDir]);

  // --- JetBrains Actions ---
  const openSingleEntryDiff = useCallback(
    (entry: PathHistoryEntry) => {
      const parentSha = entry.parents[0] ?? "";
      if (!resolvedIsDir) {
        const pathAtCommit = entry.pathAtCommit || targetPath;
        openDiffTab({
          relPath: pathAtCommit,
          origPath: entry.origPath ?? pathAtCommit,
          leftRev: parentSha,
          rightRev: entry.sha,
          isUntracked: !parentSha,
          title: `${baseNameOf(pathAtCommit)} (${entry.shortSha})`,
        });
        return;
      }

      // Folder history: open diff for first displayed changed file in the selected commit
      if (details && details.sha === entry.sha && displayedFiles.length > 0) {
        const first = displayedFiles[0];
        openDiffTab({
          relPath: first.path,
          origPath: first.origPath,
          leftRev: parentSha,
          rightRev: entry.sha,
          isUntracked: !parentSha,
          title: `${baseNameOf(first.path)} (${entry.shortSha})`,
        });
        return;
      }

      // If details not yet fetched for this double-clicked commit, fetch and open first matching file
      void api
        .gitCommitDetails(projectId, entry.sha)
        .then((det) => {
          const matching = targetPath
            ? det.files.filter(
                (f) =>
                  isPathInsideDir(f.path, targetPath) ||
                  (f.origPath ? isPathInsideDir(f.origPath, targetPath) : false),
              )
            : det.files;
          const first = matching[0] ?? det.files[0];
          if (!first) return;
          openDiffTab({
            relPath: first.path,
            origPath: first.origPath,
            leftRev: det.parents[0] ?? "",
            rightRev: det.sha,
            isUntracked: !det.parents[0],
            title: `${baseNameOf(first.path)} (${det.shortSha})`,
          });
        })
        .catch(() => {});
    },
    [resolvedIsDir, targetPath, openDiffTab, details, displayedFiles, projectId],
  );

  const openPairCompare = useCallback(async () => {
    if (!selectedPair) return;
    const { older, newer } = selectedPair;
    if (!resolvedIsDir) {
      const newerPath = newer.pathAtCommit || targetPath;
      const olderPath = older.pathAtCommit || newerPath;
      openDiffTab({
        relPath: newerPath,
        origPath: olderPath,
        leftRev: older.sha,
        rightRev: newer.sha,
        title: `${baseNameOf(newerPath)} (${older.shortSha} ↔ ${newer.shortSha})`,
      });
      return;
    }

    try {
      const res = await api.gitCompareRefs(projectId, older.sha, newer.sha, false);
      const filteredFiles = targetPath
        ? res.files.filter(
            (f) =>
              isPathInsideDir(f.path, targetPath) ||
              (f.origPath ? isPathInsideDir(f.origPath, targetPath) : false),
          )
        : res.files;
      setCompareModal({
        ...res,
        baseRef: older.shortSha,
        targetRef: newer.shortSha,
        files: filteredFiles,
      });
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  }, [selectedPair, resolvedIsDir, targetPath, openDiffTab, projectId, setCompareModal]);

  const compareWithLocal = useCallback(
    async (entry: PathHistoryEntry) => {
      if (!resolvedIsDir) {
        const revPath = entry.pathAtCommit || targetPath;
        openDiffTab({
          relPath: targetPath,
          origPath: revPath,
          leftRev: entry.sha,
          title: `${baseNameOf(targetPath)} (${entry.shortSha} ↔ 本地)`,
        });
        return;
      }

      try {
        const res = await api.gitCompareRefs(projectId, "HEAD", entry.sha, true);
        const filteredFiles = targetPath
          ? res.files.filter(
              (f) =>
                isPathInsideDir(f.path, targetPath) ||
                (f.origPath ? isPathInsideDir(f.origPath, targetPath) : false),
            )
          : res.files;
        setCompareModal({
          ...res,
          targetRef: entry.shortSha,
          files: filteredFiles,
        });
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      }
    },
    [resolvedIsDir, targetPath, openDiffTab, projectId, setCompareModal],
  );

  const handleGetRevision = useCallback(
    async (entry: PathHistoryEntry) => {
      const displayTarget = targetPath || projectInfo?.name || t("history.repoRootLabel");
      const ok = window.confirm(
        t("history.getRevisionConfirm", {
          path: displayTarget,
          sha: entry.shortSha,
          subject: entry.subject,
        }),
      );
      if (!ok) return;

      const sourcePath = resolvedIsDir ? targetPath : (entry.pathAtCommit || targetPath);
      const destPath = resolvedIsDir ? null : targetPath;
      try {
        await api.gitCheckoutPathFromRev(projectId, entry.sha, sourcePath, destPath);
        if (!resolvedIsDir && targetPath) {
          void store.getState().handleExternalFsChanges([targetPath]);
        }
        await store.getState().refreshStatus();
        useNotifications.getState().push(
          "success",
          t("history.getRevisionDone", { path: displayTarget, sha: entry.shortSha }),
        );
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      }
    },
    [targetPath, projectInfo?.name, resolvedIsDir, projectId, store, t],
  );

  const openDetailFileDiff = (file: StatusEntry) => {
    if (!details) return;
    const parentRev = details.parents[0] ?? "";
    openDiffTab({
      relPath: file.path,
      origPath: file.origPath,
      leftRev: parentRev,
      rightRev: details.sha,
      isUntracked: !parentRev,
      title: `${baseNameOf(file.path)} (${details.shortSha})`,
    });
  };

  const handleRowClick = (e: React.MouseEvent, entry: PathHistoryEntry) => {
    if (e.ctrlKey || e.metaKey) {
      setSelectedShas((prev) => {
        if (prev.includes(entry.sha)) {
          const next = prev.filter((s) => s !== entry.sha);
          return next.length > 0 ? next : [entry.sha];
        }
        if (prev.length >= 2) {
          return [prev[prev.length - 1], entry.sha];
        }
        return [...prev, entry.sha];
      });
    } else {
      setSelectedShas([entry.sha]);
    }
  };

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (entries.length === 0) return;
    const curIdx = primarySha ? entries.findIndex((en) => en.sha === primarySha) : -1;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = entries[Math.min(entries.length - 1, curIdx + 1)];
      if (next) setSelectedShas([next.sha]);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = entries[Math.max(0, curIdx - 1)];
      if (prev) setSelectedShas([prev.sha]);
    } else if (e.key === "Enter" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d")) {
      e.preventDefault();
      if (selectedPair) {
        void openPairCompare();
      } else if (primaryEntry) {
        openSingleEntryDiff(primaryEntry);
      }
    }
  };

  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const ratio = (ev.clientX - rect.left) / Math.max(200, rect.width);
      setLeftRatio(Math.max(0.35, Math.min(0.78, ratio)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const buildCommitMenu = (entry: PathHistoryEntry): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    if (selectedPair && (selectedShas.includes(entry.sha))) {
      items.push({
        id: "compare-pair",
        label: `${t("history.compareSelectedTwo")} (${selectedPair.older.shortSha} ↔ ${selectedPair.newer.shortSha})`,
        onClick: () => void openPairCompare(),
      });
    }
    items.push(
      {
        id: "diff-parent",
        label: t("history.showDiffWithParent"),
        shortcut: "Ctrl+D",
        onClick: () => openSingleEntryDiff(entry),
      },
      {
        id: "compare-local",
        label: t("history.compareWithLocal"),
        onClick: () => void compareWithLocal(entry),
      },
      {
        id: "get-revision",
        label: t("history.getRevision"),
        onClick: () => void handleGetRevision(entry),
      },
      { id: "sep-1", separator: true },
      {
        id: "show-in-log",
        label: `在 Git ${t("log.tabTitle")}中定位`,
        onClick: () => jumpToLogCommit(entry.sha),
      },
      {
        id: "copy-hash",
        label: t("log.copyHash"),
        onClick: async () => {
          await writeText(entry.sha);
          flashStatus(`已复制提交哈希：${entry.shortSha}`);
        },
      },
      {
        id: "copy-msg",
        label: t("history.copyMessage"),
        onClick: async () => {
          await writeText(entry.subject);
          flashStatus(t("projectTree.copied"));
        },
      },
      { id: "sep-2", separator: true },
      {
        id: "cherry-pick",
        label: t("log.cherryPick"),
        onClick: async () => {
          try {
            const res = await api.gitCherryPick(projectId, entry.sha);
            useNotifications
              .getState()
              .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
          } catch (err) {
            const ae = parseAppError(err);
            useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          }
        },
      },
      {
        id: "revert",
        label: t("log.revertCommit"),
        onClick: async () => {
          try {
            const res = await api.gitRevertCommit(projectId, entry.sha);
            useNotifications
              .getState()
              .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
          } catch (err) {
            const ae = parseAppError(err);
            useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          }
        },
      },
    );
    return items;
  };

  const buildDetailFileMenu = (file: StatusEntry): ContextMenuItem[] => {
    if (!details) return [];
    return [
      {
        id: "diff-commit",
        label: t("history.showDiffWithParent"),
        onClick: () => openDetailFileDiff(file),
      },
      {
        id: "compare-local-file",
        label: t("history.compareWithLocal"),
        onClick: () =>
          openDiffTab({
            relPath: file.path,
            origPath: file.origPath ?? file.path,
            leftRev: details.sha,
            title: `${baseNameOf(file.path)} (${details.shortSha} ↔ 本地)`,
          }),
      },
      { id: "sep-f1", separator: true },
      {
        id: "file-history-drill",
        label: t("history.openFileHistory"),
        onClick: () => openFileHistory(file.path, false),
      },
      {
        id: "jump-source",
        label: t("commit.jumpToSource"),
        disabled: file.status === "deleted",
        onClick: () => void openFile(file.path),
      },
    ];
  };

  const renderDetailNodes = (nodes: ChangeTreeNode[], depth: number): React.ReactNode =>
    nodes.map((n) => {
      if (n.kind === "file" && n.entry) {
        const file = n.entry;
        const isTargetHighlight =
          !resolvedIsDir &&
          (file.path === (primaryEntry?.pathAtCommit || targetPath) || file.path === targetPath);
        return (
          <div
            key={n.id}
            className="hm-tree-row"
            style={{
              paddingLeft: 10 + depth * 16,
              paddingRight: 10,
              height: 24,
              fontSize: 12,
              background: isTargetHighlight ? "var(--accent-soft)" : undefined,
            }}
            onDoubleClick={() => openDetailFileDiff(file)}
            onContextMenu={(e) => {
              e.preventDefault();
              setFileCtxMenu({ x: e.clientX, y: e.clientY, file });
            }}
            title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
          >
            <span
              className={`git-status-${file.status}`}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                fontWeight: 700,
                width: 14,
                textAlign: "center",
                flexShrink: 0,
              }}
            >
              {file.indexCode}
            </span>
            <span
              className={`git-status-${file.status}`}
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontWeight: isTargetHighlight ? 600 : 400,
              }}
            >
              {file.origPath ? `${file.origPath} → ${file.path}` : n.label}
            </span>
            {n.sublabel && (
              <span
                style={{
                  fontSize: 11,
                  color: "var(--text-muted)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginLeft: 4,
                }}
              >
                {n.sublabel}
              </span>
            )}
          </div>
        );
      }

      const isCollapsed = collapsedDirs.has(n.id);
      return (
        <div key={n.id}>
          <div
            className="hm-tree-row"
            style={{
              paddingLeft: 6 + depth * 16,
              paddingRight: 10,
              height: 24,
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
            onClick={() =>
              setCollapsedDirs((prev) => {
                const next = new Set(prev);
                if (next.has(n.id)) next.delete(n.id);
                else next.add(n.id);
                return next;
              })
            }
          >
            <span style={{ width: 14, display: "inline-flex", justifyContent: "center", flexShrink: 0 }}>
              {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </span>
            <Folder size={13} style={{ flexShrink: 0, color: "var(--text-muted)" }} />
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                color: "var(--text-primary)",
                fontWeight: 500,
              }}
            >
              {n.label}
            </span>
            <span
              style={{
                fontSize: 10.5,
                color: "var(--text-muted)",
                padding: "0 5px",
                borderRadius: "var(--radius-pill)",
                background: "var(--bg-panel-sub)",
                flexShrink: 0,
              }}
            >
              {n.fileCount}
            </span>
          </div>
          {!isCollapsed && renderDetailNodes(n.children, depth + 1)}
        </div>
      );
    });

  const displayTargetLabel =
    targetPath || projectInfo?.name || t("history.repoRootLabel");

  return (
    <div
      data-testid="file-history-panel"
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-base)",
      }}
    >
      {/* Top Toolbar: Target Path + JetBrains Action Buttons + Filters */}
      <div
        style={{
          padding: "5px 10px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        {/* Target Path Badge */}
        <div
          data-testid="history-target-badge"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            padding: "2px 8px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            maxWidth: 320,
          }}
          title={displayTargetLabel}
        >
          {resolvedIsDir ? (
            <Folder size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
          ) : (
            <FileCode2 size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
          )}
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: "var(--text-bright)",
              fontFamily: "var(--font-mono)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {displayTargetLabel}
          </span>
          <span
            style={{
              fontSize: 10,
              color: "var(--text-muted)",
              padding: "0 4px",
              borderRadius: 4,
              background: "var(--bg-panel-sub)",
              flexShrink: 0,
            }}
          >
            {resolvedIsDir ? t("history.folderBadge") : t("history.fileBadge")}
          </span>
        </div>

        <div style={{ width: 1, height: 16, background: "var(--border-subtle)" }} />

        {/* Search input */}
        <div style={{ position: "relative" }}>
          <Search size={12} color="var(--text-muted)" style={{ position: "absolute", left: 7, top: 6 }} />
          <input
            className="hm-input"
            style={{ height: 24, width: 156, paddingLeft: 23, paddingRight: 20, fontSize: 11.5 }}
            placeholder={t("log.searchPlaceholder")}
            value={textQuery}
            onChange={(e) => setTextQuery(e.target.value)}
          />
          {textQuery && (
            <button
              type="button"
              className="hm-icon-btn"
              style={{ position: "absolute", right: 2, top: 2, width: 20, height: 20 }}
              onClick={() => setTextQuery("")}
            >
              <X size={11} />
            </button>
          )}
        </div>

        {/* Branch Scope: Current Branch vs All Branches */}
        <select
          className="hm-select"
          style={{ height: 24, fontSize: 11.5 }}
          value={allBranches ? "all" : "current"}
          onChange={(e) => setAllBranches(e.target.value === "all")}
        >
          <option value="current">{t("history.currentBranchOnly")}</option>
          <option value="all">{t("history.showAllBranches")}</option>
        </select>

        {/* Author filter */}
        <select
          className="hm-select"
          style={{ height: 24, fontSize: 11.5 }}
          value={authorFilter === "__ME__" ? "__ME__" : ""}
          onChange={(e) => setAuthorFilter(e.target.value)}
        >
          <option value="">{t("log.allUsers")}</option>
          <option value="__ME__">{t("log.meUser")}</option>
        </select>

        {/* Date filter */}
        <select
          className="hm-select"
          style={{ height: 24, fontSize: 11.5 }}
          value={datePreset}
          onChange={(e) => setDatePreset(e.target.value)}
        >
          <option value="all">{t("log.allDates")}</option>
          <option value="7d">{t("log.last7Days")}</option>
          <option value="30d">{t("log.last30Days")}</option>
          <option value="90d">{t("log.last90Days")}</option>
        </select>

        {/* Follow Renames (single file only) */}
        {!resolvedIsDir && (
          <button
            type="button"
            className={`hm-icon-btn${followRenames ? " active" : ""}`}
            style={{ width: "auto", height: 24, padding: "0 6px", fontSize: 11, gap: 4 }}
            title={t("history.followRenames")}
            onClick={() => setFollowRenames((v) => !v)}
          >
            <History size={12} />
            <span>跟踪重命名</span>
          </button>
        )}

        {/* Hide Merge Commits */}
        <button
          type="button"
          className={`hm-icon-btn${noMerges ? " active" : ""}`}
          style={{ width: 24, height: 24 }}
          title={t("history.hideMerges")}
          onClick={() => setNoMerges((v) => !v)}
        >
          <GitMerge size={12} />
        </button>

        {/* Right Actions (JetBrains History Action Bar) */}
        <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            data-testid="history-diff-btn"
            className="hm-btn"
            style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
            disabled={!primaryEntry && !selectedPair}
            title={selectedPair ? t("history.compareSelectedTwo") : t("history.showDiffWithParent")}
            onClick={() => {
              if (selectedPair) void openPairCompare();
              else if (primaryEntry) openSingleEntryDiff(primaryEntry);
            }}
          >
            <GitCompare size={12} />
            <span>
              {selectedPair ? t("history.compareSelectedTwo") : t("history.showDiffWithParent")}
            </span>
          </button>

          <button
            type="button"
            data-testid="history-compare-local-btn"
            className="hm-btn hm-btn-ghost"
            style={{ height: 24, padding: "0 7px", fontSize: 11.5 }}
            disabled={!primaryEntry}
            title={t("history.compareWithLocal")}
            onClick={() => {
              if (primaryEntry) void compareWithLocal(primaryEntry);
            }}
          >
            <Columns2 size={12} />
            <span>{t("history.compareWithLocal")}</span>
          </button>

          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 24, height: 24 }}
            disabled={!primaryEntry}
            title={t("history.getRevision")}
            onClick={() => {
              if (primaryEntry) void handleGetRevision(primaryEntry);
            }}
          >
            <RotateCcw size={12} />
          </button>

          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 24, height: 24 }}
            disabled={!primaryEntry}
            title={`在 Git ${t("log.tabTitle")}中定位`}
            onClick={() => {
              if (primaryEntry) jumpToLogCommit(primaryEntry.sha);
            }}
          >
            <LocateFixed size={12} />
          </button>

          <div style={{ width: 1, height: 14, background: "var(--border-subtle)" }} />

          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
            {entries.length}
            {hasMore ? "+" : ""} 条
          </span>

          <button
            type="button"
            className={`hm-icon-btn${showHashCol ? " active" : ""}`}
            style={{ width: 22, height: 22 }}
            title={t("log.showHash")}
            onClick={() => setShowHashCol((v) => !v)}
          >
            <Hash size={12} />
          </button>

          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 22, height: 22 }}
            title={t("common.refresh")}
            onClick={() => void fetchHistory(false)}
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {/* 2-commit comparison banner */}
      {selectedPair && (
        <div
          style={{
            padding: "4px 10px",
            background: "var(--info-bg)",
            borderBottom: "1px solid var(--info-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 11.5,
            color: "var(--text-bright)",
            flexShrink: 0,
          }}
        >
          <span>
            {t("history.selectedTwoHint")}（
            <code style={{ fontFamily: "var(--font-mono)" }}>{selectedPair.older.shortSha}</code>
            {" ↔ "}
            <code style={{ fontFamily: "var(--font-mono)" }}>{selectedPair.newer.shortSha}</code>）
          </span>
          <div style={{ display: "inline-flex", gap: 6 }}>
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              style={{ height: 20, padding: "0 8px", fontSize: 11 }}
              onClick={() => void openPairCompare()}
            >
              {t("history.compareSelectedTwo")}
            </button>
            <button
              type="button"
              className="hm-btn hm-btn-ghost"
              style={{ height: 20, padding: "0 6px", fontSize: 11 }}
              onClick={() => setSelectedShas([selectedPair.newer.sha])}
            >
              取消多选
            </button>
          </div>
        </div>
      )}

      {/* Main Split: Left Commit List | Right Changed Files + Commit Metadata */}
      <div ref={splitContainerRef} style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {/* Left Commit Table */}
        <div
          tabIndex={0}
          onKeyDown={handleListKeyDown}
          style={{
            width: `${leftRatio * 100}%`,
            display: "flex",
            flexDirection: "column",
            minWidth: 260,
            minHeight: 0,
            outline: "none",
          }}
        >
          {/* Table Header */}
          <div
            style={{
              height: 24,
              display: "flex",
              alignItems: "center",
              padding: "0 10px",
              fontSize: 11,
              color: "var(--text-muted)",
              background: "var(--bg-panel-sub)",
              borderBottom: "1px solid var(--border-subtle)",
              flexShrink: 0,
              gap: 8,
            }}
          >
            <div style={{ flex: 1, minWidth: 120 }}>提交信息</div>
            {showHashCol && <div style={{ width: 68, flexShrink: 0 }}>哈希</div>}
            <div style={{ width: 108, flexShrink: 0 }}>作者</div>
            <div style={{ width: 118, flexShrink: 0, textAlign: "right" }}>提交时间</div>
          </div>

          <div style={{ flex: 1, overflow: "auto" }}>
            {loading && entries.length === 0 ? (
              <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
                {t("common.loading")}
              </div>
            ) : entries.length === 0 ? (
              <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
                {t("history.empty")}
              </div>
            ) : (
              <>
                {entries.map((en) => {
                  const isSelected = selectedShas.includes(en.sha);
                  const stBadge = !resolvedIsDir ? fileStatusShortCode(en.fileStatus) : null;

                  return (
                    <div
                      key={en.sha}
                      data-testid={`history-row-${en.shortSha}`}
                      onClick={(e) => handleRowClick(e, en)}
                      onDoubleClick={() => openSingleEntryDiff(en)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        if (!selectedShas.includes(en.sha)) {
                          setSelectedShas([en.sha]);
                        }
                        setCommitCtxMenu({ x: e.clientX, y: e.clientY, entry: en });
                      }}
                      style={{
                        height: 26,
                        padding: "0 10px",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        cursor: "pointer",
                        fontSize: 12,
                        borderBottom: "1px solid var(--border-subtle)",
                        background: isSelected ? "var(--bg-selection)" : "transparent",
                        color: isSelected ? "var(--bg-selection-text)" : "var(--text-primary)",
                      }}
                      onMouseEnter={(e) => {
                        if (!isSelected) e.currentTarget.style.background = "var(--bg-hover)";
                      }}
                      onMouseLeave={(e) => {
                        if (!isSelected) e.currentTarget.style.background = "transparent";
                      }}
                    >
                      {/* Subject + Refs + Status/Rename Badges */}
                      <div
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          overflow: "hidden",
                        }}
                      >
                        {stBadge && (
                          <span
                            className={stBadge.cls}
                            style={{
                              fontFamily: "var(--font-mono)",
                              fontSize: 10.5,
                              fontWeight: 700,
                              width: 12,
                              textAlign: "center",
                              flexShrink: 0,
                            }}
                          >
                            {stBadge.char}
                          </span>
                        )}

                        {en.refs.map((rf, i) => {
                          const badgeStyle: React.CSSProperties =
                            rf.kind === "head"
                              ? {
                                  background: "var(--badge-head-bg)",
                                  color: "var(--badge-head-fg)",
                                  border: "1px solid var(--badge-head-border)",
                                }
                              : rf.kind === "local"
                                ? {
                                    background: "var(--badge-local-bg)",
                                    color: "var(--badge-local-fg)",
                                    border: "1px solid var(--badge-local-border)",
                                  }
                                : rf.kind === "remote"
                                  ? {
                                      background: "var(--badge-remote-bg)",
                                      color: "var(--badge-remote-fg)",
                                      border: "1px solid var(--badge-remote-border)",
                                    }
                                  : {
                                      background: "var(--badge-tag-bg)",
                                      color: "var(--badge-tag-fg)",
                                      border: "1px solid var(--badge-tag-border)",
                                    };
                          return (
                            <span
                              key={`${rf.kind}-${rf.name}-${i}`}
                              style={{
                                ...badgeStyle,
                                fontSize: 10,
                                lineHeight: "15px",
                                padding: "0 5px",
                                borderRadius: "var(--radius-sm)",
                                flexShrink: 0,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                fontWeight: 600,
                              }}
                            >
                              {rf.kind === "tag" ? <Tag size={9} /> : <GitBranch size={9} />}
                              {rf.name}
                            </span>
                          );
                        })}

                        {en.isMerge && (
                          <span
                            style={{
                              fontSize: 10,
                              lineHeight: "15px",
                              padding: "0 4px",
                              borderRadius: 4,
                              background: "var(--bg-panel-sub)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-muted)",
                              flexShrink: 0,
                            }}
                          >
                            Merge
                          </span>
                        )}

                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            color: isSelected ? "var(--bg-selection-text)" : "var(--text-bright)",
                          }}
                          title={en.subject}
                        >
                          {en.subject}
                        </span>

                        {en.origPath && (
                          <span
                            style={{
                              fontSize: 10.5,
                              color: isSelected ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                              flexShrink: 0,
                            }}
                          >
                            ({t("history.renamedFrom", { orig: en.origPath })})
                          </span>
                        )}
                      </div>

                      {showHashCol && (
                        <div
                          style={{
                            width: 68,
                            flexShrink: 0,
                            fontFamily: "var(--font-mono)",
                            fontSize: 11,
                            color: isSelected ? "var(--bg-selection-subtext)" : "var(--accent)",
                          }}
                        >
                          {en.shortSha}
                        </div>
                      )}

                      <div
                        style={{
                          width: 108,
                          flexShrink: 0,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          fontSize: 11.5,
                          color: isSelected ? "var(--bg-selection-subtext)" : "var(--text-secondary)",
                        }}
                      >
                        {en.authorName}
                      </div>

                      <div
                        style={{
                          width: 118,
                          flexShrink: 0,
                          textAlign: "right",
                          fontSize: 11,
                          color: isSelected ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                        }}
                      >
                        {formatDate(en.authorTime)}
                      </div>
                    </div>
                  );
                })}

                {hasMore && (
                  <div style={{ padding: "8px 10px", textAlign: "center" }}>
                    <button
                      type="button"
                      className="hm-btn"
                      style={{ height: 24, fontSize: 11.5 }}
                      disabled={loadingMore}
                      onClick={() => void fetchHistory(true)}
                    >
                      {loadingMore ? t("common.loading") : t("history.loadMore")}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Splitter */}
        <div onMouseDown={startSplitResize} className="hm-resizer-v" />

        {/* Right Details Pane (JetBrains Changed Files + Commit Metadata) */}
        <div
          style={{
            flex: 1,
            minWidth: 220,
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            padding: "6px 6px 6px 2px",
            gap: 6,
          }}
        >
          {!primarySha ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
              {t("log.selectCommitHint")}
            </div>
          ) : detailsLoading && !details ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
              {t("common.loading")}
            </div>
          ) : details ? (
            <>
              {/* Top Card: Changed Files */}
              <div
                className="hm-inner-card"
                style={{
                  flex: 1,
                  minHeight: 80,
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: 28,
                    padding: "0 10px",
                    background: "var(--bg-panel-header)",
                    borderBottom: "1px solid var(--border-subtle)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: 11.5,
                    color: "var(--text-secondary)",
                    flexShrink: 0,
                  }}
                >
                  <span style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {resolvedIsDir && targetPath && !showAllCommitFiles
                      ? `${t("history.scopedFilesTitle")} (${scopedFileCount}/${totalFileCount})`
                      : `${t("history.allFilesTitle")} (${displayedFiles.length})`}
                    {" · 双击查看差异"}
                  </span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                    {(targetPath || !resolvedIsDir) && totalFileCount > scopedFileCount && (
                      <button
                        type="button"
                        data-testid="history-toggle-all-files"
                        className={`hm-icon-btn${showAllCommitFiles ? " active" : ""}`}
                        style={{ width: 22, height: 22 }}
                        title={t("history.showAllAffectedFiles")}
                        onClick={() => setShowAllCommitFiles((v) => !v)}
                      >
                        <Files size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className={`hm-icon-btn${detailsGroupByDir ? " active" : ""}`}
                      style={{ width: 22, height: 22 }}
                      title={t("log.groupByDir")}
                      onClick={() => setDetailsGroupByDir((v) => !v)}
                    >
                      <FolderTree size={12} />
                    </button>
                  </div>
                </div>
                <div style={{ flex: 1, overflow: "auto", padding: "4px" }}>
                  {displayedFiles.length === 0 ? (
                    <div style={{ padding: 10, fontSize: 11.5, color: "var(--text-muted)" }}>
                      无文件改动
                    </div>
                  ) : (
                    renderDetailNodes(detailTreeNodes, 0)
                  )}
                </div>
              </div>

              {/* Bottom Card: Commit Metadata */}
              <div
                className="hm-inner-card"
                style={{
                  maxHeight: 150,
                  overflow: "auto",
                  padding: "10px 12px",
                  fontSize: 11.5,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  userSelect: "text",
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    whiteSpace: "pre-wrap",
                    color: "var(--text-bright)",
                    fontWeight: 600,
                    lineHeight: 1.5,
                  }}
                >
                  {details.fullMessage}
                </div>
                <div style={{ color: "var(--text-secondary)", display: "flex", flexWrap: "wrap", gap: "4px 12px" }}>
                  <span>
                    {t("log.authorLabel")}：{details.authorName} &lt;{details.authorEmail}&gt; ({details.authorDate})
                  </span>
                  {details.committerName !== details.authorName && (
                    <span>
                      {t("log.committerLabel")}：{details.committerName} ({details.committerDate})
                    </span>
                  )}
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    color: "var(--text-muted)",
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{details.sha}</span>
                  <button
                    type="button"
                    className="hm-icon-btn"
                    style={{ width: 20, height: 20, flexShrink: 0 }}
                    title={t("log.copyHash")}
                    onClick={() => void writeText(details.sha)}
                  >
                    <Copy size={11} />
                  </button>
                </div>
                {details.branches.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                    <span style={{ color: "var(--text-muted)" }}>{t("log.branchesLabel")}：</span>
                    {details.branches.slice(0, 12).map((b) => (
                      <span
                        key={b}
                        style={{
                          padding: "1px 7px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--bg-panel-sub)",
                          border: "1px solid var(--border-subtle)",
                          fontSize: 10.5,
                          color: "var(--text-primary)",
                        }}
                      >
                        {b}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Commit Row Context Menu */}
      {commitCtxMenu && (
        <ContextMenu
          x={commitCtxMenu.x}
          y={commitCtxMenu.y}
          items={buildCommitMenu(commitCtxMenu.entry)}
          onClose={() => setCommitCtxMenu(null)}
        />
      )}

      {/* Detail Changed File Context Menu */}
      {fileCtxMenu && (
        <ContextMenu
          x={fileCtxMenu.x}
          y={fileCtxMenu.y}
          items={buildDetailFileMenu(fileCtxMenu.file)}
          onClose={() => setFileCtxMenu(null)}
        />
      )}
    </div>
  );
};
