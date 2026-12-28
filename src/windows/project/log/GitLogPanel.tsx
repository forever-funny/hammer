import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useStore } from "zustand";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderTree,
  GitBranch,
  Hash,
  LocateFixed,
  RefreshCw,
  Search,
  Tag,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type {
  BranchesSnapshot,
  CommitDetails,
  LogFilter,
  LogRow,
  StatusEntry,
} from "@/ipc/types";
import {
  buildChangeSectionTree,
  type ChangeTreeNode,
} from "@/features/change-tree/buildTree";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";

const LANE_COLORS = [
  "#3574f0",
  "#59a869",
  "#d9822b",
  "#a367dc",
  "#2ea8b8",
  "#e05d6f",
  "#c4a000",
  "#6b8e23",
];

const ROW_HEIGHT = 26;
const LANE_SPACING = 14;
const PAGE_SIZE = 500;

function formatUnixDate(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

interface Props {
  store: ProjectStoreApi;
  onStartInteractiveRebase?: (baseSha: string) => void;
}

export const GitLogPanel: React.FC<Props> = ({ store, onStartInteractiveRebase }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const refsVersion = useStore(store, (s) => s.refsVersion);
  const logLocateTarget = useStore(store, (s) => s.logLocateTarget);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const setCommitMessage = useStore(store, (s) => s.setCommitMessage);
  const setCompareModal = useStore(store, (s) => s.setCompareModal);
  const setLeftPanel = useWorkspaceStore((s) => s.setLeftPanel);

  // Filters
  const [textQuery, setTextQuery] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [branchFilter, setBranchFilter] = useState<string>("__ALL__");
  const [userFilter, setUserFilter] = useState<string>("");
  const [datePreset, setDatePreset] = useState<string>("all");
  const [pathFilter, setPathFilter] = useState("");
  const [locateQuery, setLocateQuery] = useState("");
  const [showHashCol, setShowHashCol] = useState(false);

  const [branchesSnap, setBranchesSnap] = useState<BranchesSnapshot | null>(null);
  const [rows, setRows] = useState<LogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [maxLanes, setMaxLanes] = useState(1);
  const [loading, setLoading] = useState(false);
  const loadingMoreRef = useRef(false);

  const [selectedSha, setSelectedSha] = useState<string | null>(null);
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsGroupByDir, setDetailsGroupByDir] = useState(true);
  const [detailsExpandedDirs, setDetailsExpandedDirs] = useState<Set<string>>(new Set());
  const [leftRatio, setLeftRatio] = useState(0.6);

  // Context menu & action modals
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; row: LogRow } | null>(null);
  const [resetModal, setResetModal] = useState<{
    row: LogRow;
    mode: "soft" | "mixed" | "hard" | "keep";
  } | null>(null);
  const [editMsgModal, setEditMsgModal] = useState<{ row: LogRow; message: string } | null>(null);
  const [newBranchAtRow, setNewBranchAtRow] = useState<{ row: LogRow; name: string } | null>(null);
  const [newTagAtRow, setNewTagAtRow] = useState<{
    row: LogRow;
    name: string;
    message: string;
  } | null>(null);

  const scrollParentRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  const activeFilter: LogFilter = useMemo(() => {
    let dateFrom: string | null = null;
    if (datePreset === "7d") dateFrom = daysAgoIso(7);
    else if (datePreset === "30d") dateFrom = daysAgoIso(30);
    else if (datePreset === "90d") dateFrom = daysAgoIso(90);

    return {
      text: textQuery,
      useRegex,
      caseSensitive,
      branch: branchFilter === "__ALL__" ? null : branchFilter,
      user: userFilter.trim() ? userFilter.trim() : null,
      dateFrom,
      dateTo: null,
      path: pathFilter.trim() ? pathFilter.trim() : null,
    };
  }, [textQuery, useRegex, caseSensitive, branchFilter, userFilter, datePreset, pathFilter]);

  const loadFirstPage = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const page = await api.gitLog(projectId, activeFilter, 0, PAGE_SIZE, forceRefresh);
        setRows(page.rows);
        setTotal(page.total);
        setTruncated(Boolean(page.truncated));
        setMaxLanes(page.maxLanes);
        if (page.rows.length > 0) {
          setSelectedSha((prev) =>
            prev && page.rows.some((r) => r.sha === prev) ? prev : page.rows[0].sha,
          );
        } else {
          setSelectedSha(null);
          setDetails(null);
        }
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      } finally {
        setLoading(false);
      }
    },
    [projectId, activeFilter],
  );

  const loadMoreUntil = useCallback(
    async (targetCount: number) => {
      if (loadingMoreRef.current || rows.length >= total) return;
      loadingMoreRef.current = true;
      try {
        let curLen = rows.length;
        const appended: LogRow[] = [];
        while (curLen < targetCount && curLen < total) {
          const page = await api.gitLog(projectId, activeFilter, curLen, PAGE_SIZE, false);
          if (page.rows.length === 0) break;
          appended.push(...page.rows);
          curLen += page.rows.length;
        }
        if (appended.length > 0) {
          setRows((prev) => [...prev, ...appended]);
        }
      } finally {
        loadingMoreRef.current = false;
      }
    },
    [projectId, activeFilter, rows.length, total],
  );

  // Fetch branches for dropdown
  useEffect(() => {
    void api
      .gitBranches(projectId)
      .then(setBranchesSnap)
      .catch(() => {});
  }, [projectId, refsVersion]);

  // Reload log when filters or refs change
  useEffect(() => {
    const timer = setTimeout(() => {
      void loadFirstPage(true);
    }, 120);
    return () => clearTimeout(timer);
  }, [loadFirstPage, refsVersion]);

  // Fetch details when selectedSha changes
  useEffect(() => {
    if (!selectedSha) {
      setDetails(null);
      return;
    }
    let cancelled = false;
    setDetailsLoading(true);
    void api
      .gitCommitDetails(projectId, selectedSha)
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
  }, [projectId, selectedSha]);

  const virtualizer = useVirtualizer({
    count: total,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
  });

  const virtualItems = virtualizer.getVirtualItems();

  // Lazily fetch next pages as user scrolls near bottom
  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (!last) return;
    if (last.index + 80 >= rows.length && rows.length < total) {
      void loadMoreUntil(Math.min(total, last.index + PAGE_SIZE));
    }
  }, [virtualItems, rows.length, total, loadMoreUntil]);

  // External locate request (e.g., from Annotate click)
  const locateByQuery = useCallback(
    async (q: string) => {
      if (!q.trim()) return;
      try {
        const idx = await api.gitLogLocate(projectId, q.trim());
        if (idx === null) {
          useNotifications.getState().push("info", `当前日志列表中未找到「${q}」`);
          return;
        }
        if (idx >= rows.length) {
          await loadMoreUntil(idx + 50);
        }
        virtualizer.scrollToIndex(idx, { align: "center" });
        setTimeout(() => {
          setRows((current) => {
            if (current[idx]) setSelectedSha(current[idx].sha);
            return current;
          });
        }, 30);
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      }
    },
    [projectId, rows.length, loadMoreUntil, virtualizer],
  );

  useEffect(() => {
    if (logLocateTarget) {
      void locateByQuery(logLocateTarget.sha);
    }
  }, [logLocateTarget, locateByQuery]);

  const graphWidth = Math.min(220, Math.max(44, maxLanes * LANE_SPACING + 18));

  // Paint visible branch graph rows onto Canvas (Spec 7.3 — 60fps virtualized)
  useEffect(() => {
    const canvas = canvasRef.current;
    const scroller = scrollParentRef.current;
    if (!canvas || !scroller) return;

    const dpr = window.devicePixelRatio || 1;
    const viewH = scroller.clientHeight || 200;
    canvas.width = Math.round(graphWidth * dpr);
    canvas.height = Math.round(viewH * dpr);
    canvas.style.width = `${graphWidth}px`;
    canvas.style.height = `${viewH}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, graphWidth, viewH);

    const scrollTop = scroller.scrollTop;
    const bgBase = getComputedStyle(document.documentElement)
      .getPropertyValue("--bg-base")
      .trim() || "#1e1f22";

    for (const vItem of virtualItems) {
      const row = rows[vItem.index];
      if (!row) continue;
      const yTop = vItem.start - scrollTop;
      const yMid = yTop + ROW_HEIGHT / 2;
      const yBot = yTop + ROW_HEIGHT;
      const laneX = (col: number) => 12 + col * LANE_SPACING;

      // Draw edges
      ctx.lineWidth = 1.75;
      for (const edge of row.edges) {
        const color = LANE_COLORS[edge.color % LANE_COLORS.length];
        ctx.strokeStyle = color;
        ctx.beginPath();
        const x1 = laneX(edge.fromCol);
        const x2 = laneX(edge.toCol);

        if (edge.kind === "pass") {
          ctx.moveTo(x1, yTop);
          ctx.lineTo(x1, yBot);
        } else if (edge.kind === "in") {
          if (x1 === x2) {
            ctx.moveTo(x1, yTop);
            ctx.lineTo(x2, yMid);
          } else {
            ctx.moveTo(x1, yTop);
            ctx.bezierCurveTo(x1, yTop + ROW_HEIGHT * 0.35, x2, yMid - 4, x2, yMid);
          }
        } else {
          // "out"
          if (x1 === x2) {
            ctx.moveTo(x1, yMid);
            ctx.lineTo(x2, yBot);
          } else {
            ctx.moveTo(x1, yMid);
            ctx.bezierCurveTo(x1, yMid + 6, x2, yBot - ROW_HEIGHT * 0.3, x2, yBot);
          }
        }
        ctx.stroke();
      }

      // Draw commit dot (hollow circle for merge commits per Spec 4.6)
      const cx = laneX(row.col);
      const nodeColor = LANE_COLORS[row.color % LANE_COLORS.length];
      ctx.beginPath();
      const radius = row.isHead ? 4.4 : 3.6;
      ctx.arc(cx, yMid, radius, 0, Math.PI * 2);
      if (row.isMerge) {
        ctx.fillStyle = bgBase;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = nodeColor;
        ctx.stroke();
      } else {
        ctx.fillStyle = nodeColor;
        ctx.fill();
      }
    }
  }, [virtualItems, rows, graphWidth]);

  // Split resizer
  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const ratio = (ev.clientX - rect.left) / Math.max(200, rect.width);
      setLeftRatio(Math.max(0.35, Math.min(0.8, ratio)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Build changed-file tree for selected commit
  const detailTreeNodes = useMemo(() => {
    if (!details) return [];
    const rootNode = buildChangeSectionTree({
      sectionId: "logdetail",
      sectionLabel: "files",
      entries: details.files,
      checkedPaths: new Set<string>(),
      groupBy: { directory: detailsGroupByDir, module: false },
      modules: [],
      rootModuleLabel: "",
    });
    return rootNode.children;
  }, [details, detailsGroupByDir]);

  const openCommitFileDiff = (file: StatusEntry) => {
    if (!details) return;
    const parentRev = details.parents[0] ?? "";
    openDiffTab({
      relPath: file.path,
      origPath: file.origPath,
      leftRev: parentRev,
      rightRev: details.sha,
      isUntracked: !parentRev,
      title: `${file.path} (${details.shortSha})`,
    });
  };

  const renderDetailNodes = (nodes: ChangeTreeNode[], depth: number): React.ReactNode => {
    return nodes.map((n) => {
      if (n.kind === "file" && n.entry) {
        const entry = n.entry;
        return (
          <div
            key={n.id}
            className="hm-tree-row"
            style={{
              paddingLeft: 10 + depth * 16,
              paddingRight: 10,
              height: 24,
              fontSize: 12,
            }}
            onDoubleClick={() => openCommitFileDiff(entry)}
            title={entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
          >
            <span
              className={`git-status-${entry.status}`}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                fontWeight: 700,
                width: 14,
                textAlign: "center",
                flexShrink: 0,
              }}
            >
              {entry.indexCode}
            </span>
            <span
              className={`git-status-${entry.status}`}
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {entry.origPath ? `${entry.origPath} → ${entry.path}` : n.label}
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

      const isCollapsed = detailsExpandedDirs.has(n.id);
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
              setDetailsExpandedDirs((prev) => {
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
  };

  const buildRowContextMenu = (row: LogRow): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "copy-hash",
        label: t("log.copyHash"),
        onClick: async () => {
          await writeText(row.sha);
          useNotifications.getState().push("info", `已复制提交哈希：${row.shortSha}`);
        },
      },
      { id: "sep-1", separator: true },
      {
        id: "cherry-pick",
        label: t("log.cherryPick"),
        onClick: async () => {
          try {
            const res = await api.gitCherryPick(projectId, row.sha);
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
        id: "checkout-rev",
        label: t("log.checkoutRevision"),
        onClick: async () => {
          if (store.getState().activeTask) {
            useNotifications.getState().push("info", t("remote.taskBusy"));
            return;
          }
          try {
            const taskId = await api.gitCheckoutStart(projectId, row.sha, {
              detach: true,
              mode: "normal",
            });
            store.getState().setActiveTask({
              taskId,
              action: "checkout",
              label: t("remote.taskCheckout", { target: row.shortSha }),
              progress: null,
            });
          } catch (err) {
            const ae = parseAppError(err);
            useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          }
        },
      },
      {
        id: "compare-local",
        label: t("log.compareWithLocal"),
        onClick: async () => {
          try {
            const res = await api.gitCompareRefs(projectId, "HEAD", row.sha, true);
            setCompareModal(res);
          } catch (err) {
            const ae = parseAppError(err);
            useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          }
        },
      },
      { id: "sep-2", separator: true },
      {
        id: "reset",
        label: t("log.resetHere"),
        onClick: () => setResetModal({ row, mode: "mixed" }),
      },
      {
        id: "revert",
        label: t("log.revertCommit"),
        onClick: async () => {
          try {
            const res = await api.gitRevertCommit(projectId, row.sha);
            useNotifications
              .getState()
              .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
          } catch (err) {
            const ae = parseAppError(err);
            useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          }
        },
      },
    ];

    if (row.isHead) {
      items.push({
        id: "undo",
        label: t("log.undoCommit"),
        onClick: async () => {
          try {
            const oldMsg = await api.gitUndoCommit(projectId);
            setCommitMessage(oldMsg);
            setLeftPanel("commit");
            useNotifications.getState().push("success", "已撤销最新提交，改动已保留到工作区");
          } catch (err) {
            const ae = parseAppError(err);
            useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          }
        },
      });
    }

    items.push(
      {
        id: "edit-msg",
        label: t("log.editMessage"),
        onClick: async () => {
          try {
            const det = await api.gitCommitDetails(projectId, row.sha);
            setEditMsgModal({ row, message: det.fullMessage });
          } catch {
            setEditMsgModal({ row, message: row.subject });
          }
        },
      },
      ...(row.parents.length === 1
        ? [
            {
              id: "fixup",
              label: t("log.fixupIntoParent"),
              onClick: async () => {
                try {
                  const res = await api.gitFixupCommit(projectId, row.sha, row.parents[0], false);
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
              id: "squash",
              label: t("log.squashIntoParent"),
              onClick: async () => {
                try {
                  const res = await api.gitFixupCommit(projectId, row.sha, row.parents[0], true);
                  useNotifications
                    .getState()
                    .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
                } catch (err) {
                  const ae = parseAppError(err);
                  useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                }
              },
            },
          ]
        : []),
      {
        id: "drop",
        label: t("log.dropCommit"),
        danger: true,
        onClick: async () => {
          if (!window.confirm(t("log.dropConfirm", { sha: row.shortSha, subject: row.subject }))) {
            return;
          }
          try {
            const res = await api.gitDropCommit(projectId, row.sha);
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

    if (onStartInteractiveRebase) {
      items.push({
        id: "irebase",
        label: t("log.interactiveRebaseFrom"),
        onClick: () => onStartInteractiveRebase(row.sha),
      });
    }

    items.push(
      { id: "sep-3", separator: true },
      {
        id: "new-branch",
        label: t("log.newBranchHere"),
        onClick: () => setNewBranchAtRow({ row, name: "" }),
      },
      {
        id: "new-tag",
        label: t("log.newTagHere"),
        onClick: () => setNewTagAtRow({ row, name: "", message: "" }),
      },
    );

    return items;
  };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg-base)" }}>
      {/* Filter Toolbar (F-LOG-03 & F-LOG-07) */}
      <div
        style={{
          padding: "6px 10px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        {/* Text / Hash search */}
        <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <div style={{ position: "relative" }}>
            <Search size={12} color="var(--text-muted)" style={{ position: "absolute", left: 8, top: 6 }} />
            <input
              className="hm-input"
              style={{ height: 24, width: 174, paddingLeft: 24, fontSize: 11.5 }}
              placeholder={t("log.searchPlaceholder")}
              value={textQuery}
              onChange={(e) => setTextQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={`hm-icon-btn${caseSensitive ? " active" : ""}`}
            style={{ width: 24, height: 24, fontSize: 10, fontWeight: 700 }}
            title="区分大小写"
            onClick={() => setCaseSensitive((v) => !v)}
          >
            Aa
          </button>
          <button
            type="button"
            className={`hm-icon-btn${useRegex ? " active" : ""}`}
            style={{ width: 24, height: 24, fontSize: 10, fontWeight: 700 }}
            title="正则表达式"
            onClick={() => setUseRegex((v) => !v)}
          >
            .*
          </button>
        </div>

        {/* Branch filter */}
        <select
          className="hm-select"
          style={{ height: 24, fontSize: 11.5, maxWidth: 144 }}
          value={branchFilter}
          onChange={(e) => setBranchFilter(e.target.value)}
        >
          <option value="__ALL__">{t("log.allBranches")}</option>
          <option value="HEAD">{t("log.currentBranch")}</option>
          {(branchesSnap?.local ?? []).map((b) => (
            <option key={`l-${b.name}`} value={b.name}>
              {b.name}
            </option>
          ))}
          {(branchesSnap?.remote ?? []).map((b) => (
            <option key={`r-${b.name}`} value={b.name}>
              {b.name}
            </option>
          ))}
        </select>

        {/* User filter */}
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <select
            className="hm-select"
            style={{ height: 24, fontSize: 11.5 }}
            value={userFilter === "__ME__" ? "__ME__" : userFilter ? "__CUSTOM__" : ""}
            onChange={(e) => {
              if (e.target.value === "__ME__") setUserFilter("__ME__");
              else if (e.target.value === "") setUserFilter("");
            }}
          >
            <option value="">{t("log.allUsers")}</option>
            <option value="__ME__">{t("log.meUser")}</option>
            {userFilter && userFilter !== "__ME__" && (
              <option value="__CUSTOM__">{userFilter}</option>
            )}
          </select>
          <input
            className="hm-input"
            style={{ height: 24, width: 92, fontSize: 11.5 }}
            placeholder="作者名…"
            value={userFilter === "__ME__" ? "" : userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
          />
        </div>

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

        {/* Path filter */}
        <input
          className="hm-input"
          style={{ height: 24, width: 118, fontSize: 11.5 }}
          placeholder={t("log.pathPlaceholder")}
          value={pathFilter}
          onChange={(e) => setPathFilter(e.target.value)}
        />

        {/* Jump to revision (F-LOG-07) */}
        <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <input
            className="hm-input"
            style={{ height: 24, width: 122, fontSize: 11.5 }}
            placeholder={t("log.locatePlaceholder")}
            value={locateQuery}
            onChange={(e) => setLocateQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void locateByQuery(locateQuery);
            }}
          />
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 24, height: 24 }}
            title="定位"
            onClick={() => void locateByQuery(locateQuery)}
          >
            <LocateFixed size={12} />
          </button>
        </div>

        <div style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span
            style={{ fontSize: 11, color: "var(--text-muted)" }}
            title={truncated ? "为控制内存占用，仅加载最近 50,000 条提交" : undefined}
          >
            {truncated ? `${total}+ 条（已截断）` : `${total} 条`}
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
            onClick={() => void loadFirstPage(true)}
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      {/* Main Split: Left Graph+Table (~60%) | Right Details (~40%) */}
      <div ref={splitContainerRef} style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {/* Left Graph & Virtualized Commit Table */}
        <div
          style={{
            width: `${leftRatio * 100}%`,
            display: "flex",
            flexDirection: "column",
            minWidth: 260,
            minHeight: 0,
          }}
        >
          {/* Column Header */}
          <div
            style={{
              height: 22,
              display: "flex",
              alignItems: "center",
              fontSize: 11,
              color: "var(--text-muted)",
              background: "var(--bg-panel-sub)",
              borderBottom: "1px solid var(--border-subtle)",
              paddingRight: 10,
              flexShrink: 0,
            }}
          >
            <div style={{ width: graphWidth, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 120 }}>提交信息</div>
            {showHashCol && <div style={{ width: 68, flexShrink: 0 }}>哈希</div>}
            <div style={{ width: 105, flexShrink: 0 }}>作者</div>
            <div style={{ width: 118, flexShrink: 0, textAlign: "right" }}>提交时间</div>
          </div>

          <div style={{ flex: 1, position: "relative", minHeight: 0 }}>
            {/* Overlay Canvas pinned to viewport left */}
            <canvas
              ref={canvasRef}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                pointerEvents: "none",
                zIndex: 2,
              }}
            />

            <div
              ref={scrollParentRef}
              style={{ height: "100%", overflow: "auto", position: "relative" }}
            >
              {loading && rows.length === 0 ? (
                <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)" }}>
                  {t("common.loading")}
                </div>
              ) : total === 0 ? (
                <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)" }}>
                  {t("log.noCommits")}
                </div>
              ) : (
                <div
                  style={{
                    height: virtualizer.getTotalSize(),
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {virtualItems.map((vItem) => {
                    const row = rows[vItem.index];
                    if (!row) {
                      return (
                        <div
                          key={vItem.key}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: ROW_HEIGHT,
                            transform: `translateY(${vItem.start}px)`,
                            paddingLeft: graphWidth,
                            display: "flex",
                            alignItems: "center",
                            fontSize: 11,
                            color: "var(--text-muted)",
                          }}
                        >
                          加载中…
                        </div>
                      );
                    }
                    const isSelected = row.sha === selectedSha;
                    const dimmed = !row.onCurrentBranch && !isSelected;

                    return (
                      <div
                        key={row.sha}
                        onClick={() => setSelectedSha(row.sha)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedSha(row.sha);
                          setCtxMenu({ x: e.clientX, y: e.clientY, row });
                        }}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          height: ROW_HEIGHT,
                          transform: `translateY(${vItem.start}px)`,
                          display: "flex",
                          alignItems: "center",
                          paddingRight: 10,
                          cursor: "pointer",
                          background: isSelected ? "var(--bg-selection)" : "transparent",
                          color: isSelected
                            ? "var(--bg-selection-text)"
                            : dimmed
                              ? "var(--text-muted)"
                              : "var(--text-primary)",
                          fontWeight: row.isHead ? 600 : 400,
                          fontSize: 12,
                          opacity: dimmed ? 0.72 : 1,
                        }}
                      >
                        <div style={{ width: graphWidth, flexShrink: 0 }} />

                        {/* Refs + Subject */}
                        <div
                          style={{
                            flex: 1,
                            minWidth: 0,
                            display: "flex",
                            alignItems: "center",
                            gap: 5,
                            overflow: "hidden",
                            paddingRight: 8,
                          }}
                        >
                          {row.refs.map((rf, i) => {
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
                                  fontSize: 10.5,
                                  lineHeight: "16px",
                                  padding: "0 6px",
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
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={row.subject}
                          >
                            {row.subject}
                          </span>
                        </div>

                        {showHashCol && (
                          <div
                            style={{
                              width: 68,
                              flexShrink: 0,
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              color: isSelected ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                            }}
                          >
                            {row.shortSha}
                          </div>
                        )}
                        <div
                          style={{
                            width: 105,
                            flexShrink: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: 11.5,
                            color: isSelected ? "var(--bg-selection-subtext)" : "var(--text-secondary)",
                          }}
                        >
                          {row.authorName}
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
                          {formatUnixDate(row.authorTime)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Splitter */}
        <div
          onMouseDown={startSplitResize}
          className="hm-resizer-v"
        />

        {/* Right Commit Details (F-LOG-04) */}
        <div style={{ flex: 1, minWidth: 220, display: "flex", flexDirection: "column", minHeight: 0, padding: "6px 6px 6px 2px", gap: 6 }}>
          {!selectedSha ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
              {t("log.selectCommitHint")}
            </div>
          ) : detailsLoading && !details ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
              {t("common.loading")}
            </div>
          ) : details ? (
            <>
              {/* Top: Changed Files */}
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
                  <span style={{ fontWeight: 500 }}>改动文件 ({details.files.length}) · 双击查看差异</span>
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
                <div style={{ flex: 1, overflow: "auto", padding: "4px" }}>
                  {details.files.length === 0 ? (
                    <div style={{ padding: 10, fontSize: 11.5, color: "var(--text-muted)" }}>
                      无文件改动
                    </div>
                  ) : (
                    renderDetailNodes(detailTreeNodes, 0)
                  )}
                </div>
              </div>

              {/* Bottom: Commit Metadata */}
              <div
                className="hm-inner-card"
                style={{
                  maxHeight: 146,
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
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 11 }}>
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

      {/* Context Menu */}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildRowContextMenu(ctxMenu.row)}
          onClose={() => setCtxMenu(null)}
        />
      )}

      {/* Reset Modal */}
      {resetModal && (
        <div className="hm-modal-backdrop" onClick={() => setResetModal(null)}>
          <div className="hm-modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("log.resetTitle")}</span>
              <button type="button" className="hm-icon-btn" onClick={() => setResetModal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12.5 }}>
                {t("log.resetDesc", {
                  sha: resetModal.row.shortSha,
                  subject: resetModal.row.subject,
                })}
              </div>
              {(["soft", "mixed", "hard", "keep"] as const).map((m) => (
                <label key={m} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 12 }}>
                  <input
                    type="radio"
                    name="reset-mode"
                    checked={resetModal.mode === m}
                    onChange={() => setResetModal({ ...resetModal, mode: m })}
                    style={{ accentColor: "var(--accent)" }}
                  />
                  <span style={{ color: m === "hard" ? "var(--danger)" : "var(--text-primary)" }}>
                    {m === "soft"
                      ? t("log.resetSoft")
                      : m === "mixed"
                        ? t("log.resetMixed")
                        : m === "hard"
                          ? t("log.resetHard")
                          : t("log.resetKeep")}
                  </span>
                </label>
              ))}
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setResetModal(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className={resetModal.mode === "hard" ? "hm-btn hm-btn-danger" : "hm-btn hm-btn-primary"}
                onClick={async () => {
                  try {
                    await api.gitReset(projectId, resetModal.row.sha, resetModal.mode);
                    useNotifications.getState().push(
                      "success",
                      `已将当前分支重置到 ${resetModal.row.shortSha} (${resetModal.mode})`,
                    );
                    setResetModal(null);
                  } catch (err) {
                    const ae = parseAppError(err);
                    useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                  }
                }}
              >
                {t("common.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Commit Message Modal */}
      {editMsgModal && (
        <div className="hm-modal-backdrop" onClick={() => setEditMsgModal(null)}>
          <div className="hm-modal" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("log.editMessageTitle")} ({editMsgModal.row.shortSha})</span>
              <button type="button" className="hm-icon-btn" onClick={() => setEditMsgModal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="hm-modal-body">
              <textarea
                autoFocus
                className="hm-input"
                style={{ width: "100%", height: 110, fontFamily: "var(--font-mono)", resize: "vertical" }}
                value={editMsgModal.message}
                onChange={(e) => setEditMsgModal({ ...editMsgModal, message: e.target.value })}
              />
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setEditMsgModal(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                disabled={!editMsgModal.message.trim()}
                onClick={async () => {
                  try {
                    const res = await api.gitEditCommitMessage(
                      projectId,
                      editMsgModal.row.sha,
                      editMsgModal.message,
                    );
                    useNotifications
                      .getState()
                      .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
                    setEditMsgModal(null);
                  } catch (err) {
                    const ae = parseAppError(err);
                    useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                  }
                }}
              >
                {t("common.save")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Branch at Commit Modal */}
      {newBranchAtRow && (
        <div className="hm-modal-backdrop" onClick={() => setNewBranchAtRow(null)}>
          <div className="hm-modal" style={{ width: 400 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>基于 {newBranchAtRow.row.shortSha} 新建分支</span>
            </div>
            <div className="hm-modal-body">
              <input
                autoFocus
                className="hm-input"
                style={{ width: "100%" }}
                placeholder="输入新分支名称…"
                value={newBranchAtRow.name}
                onChange={(e) => setNewBranchAtRow({ ...newBranchAtRow, name: e.target.value })}
              />
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setNewBranchAtRow(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                disabled={!newBranchAtRow.name.trim()}
                onClick={async () => {
                  try {
                    await api.gitBranchCreate(projectId, {
                      name: newBranchAtRow.name.trim(),
                      startPoint: newBranchAtRow.row.sha,
                      checkout: true,
                    });
                    useNotifications.getState().push("success", `已创建并切换到分支「${newBranchAtRow.name.trim()}」`);
                    setNewBranchAtRow(null);
                  } catch (err) {
                    const ae = parseAppError(err);
                    useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                  }
                }}
              >
                {t("common.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New Tag at Commit Modal */}
      {newTagAtRow && (
        <div className="hm-modal-backdrop" onClick={() => setNewTagAtRow(null)}>
          <div className="hm-modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>基于 {newTagAtRow.row.shortSha} 新建标签</span>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <input
                autoFocus
                className="hm-input"
                placeholder={t("branches.tagName")}
                value={newTagAtRow.name}
                onChange={(e) => setNewTagAtRow({ ...newTagAtRow, name: e.target.value })}
              />
              <input
                className="hm-input"
                placeholder={t("branches.tagMessage")}
                value={newTagAtRow.message}
                onChange={(e) => setNewTagAtRow({ ...newTagAtRow, message: e.target.value })}
              />
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setNewTagAtRow(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                disabled={!newTagAtRow.name.trim()}
                onClick={async () => {
                  try {
                    await api.gitTagCreate(
                      projectId,
                      newTagAtRow.name.trim(),
                      newTagAtRow.row.sha,
                      newTagAtRow.message.trim() || null,
                    );
                    useNotifications.getState().push("success", `已创建标签「${newTagAtRow.name.trim()}」`);
                    setNewTagAtRow(null);
                  } catch (err) {
                    const ae = parseAppError(err);
                    useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                  }
                }}
              >
                {t("common.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
