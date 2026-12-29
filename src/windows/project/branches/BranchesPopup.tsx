import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  GitBranch,
  Globe,
  Plus,
  Search,
  Star,
  Tag,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type {
  BranchCompareResult,
  BranchItem,
  BranchesSnapshot,
  DeleteBranchResult,
  TagItem,
} from "@/ipc/types";
import { getProjectStore, type ProjectStoreApi } from "@/stores/projectStoreFactory";
import { type BranchesPopupAnchor, useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

interface Props {
  store: ProjectStoreApi | null;
}

const POPOVER_WIDTH = 360;
const SUBMENU_MIN_WIDTH = 228;
const VIEWPORT_PAD = 8;

type SubmenuEntry =
  | { kind: "sep"; id: string }
  | {
      kind: "action";
      id: string;
      label: string;
      shortcut?: string;
      danger?: boolean;
      onClick: () => void;
    };

type SelectableItem =
  | { key: string; kind: "branch"; branch: BranchItem }
  | { key: string; kind: "tag"; tag: TagItem };

export const BranchesPopup: React.FC<Props> = ({ store }) => {
  const open = useWorkspaceStore((s) => s.branchesPopupOpen);
  const anchor = useWorkspaceStore((s) => s.branchesPopupAnchor);
  const setOpen = useWorkspaceStore((s) => s.setBranchesPopupOpen);

  if (!store || !open) return null;
  return (
    <BranchesPopupInner
      store={store}
      anchor={anchor}
      onClose={() => setOpen(false)}
    />
  );
};

const BranchesPopupInner: React.FC<{
  store: ProjectStoreApi;
  anchor: BranchesPopupAnchor | null;
  onClose: () => void;
}> = ({ store, anchor, onClose }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const refsVersion = useStore(store, (s) => s.refsVersion);
  const favoriteBranches = useStore(store, (s) => s.favoriteBranches);
  const recentBranches = useStore(store, (s) => s.recentBranches);
  const toggleFavoriteBranch = useStore(store, (s) => s.toggleFavoriteBranch);
  const recordRecentBranch = useStore(store, (s) => s.recordRecentBranch);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const setCompareModal = useStore(store, (s) => s.setCompareModal);

  const setPushDialogOpen = useWorkspaceStore((s) => s.setPushDialogOpen);
  const setUpdateDialogOpen = useWorkspaceStore((s) => s.setUpdateDialogOpen);

  const [snap, setSnap] = useState<BranchesSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedBranchKey, setSelectedBranchKey] = useState<string | null>(null);
  const [activeSubmenuKey, setActiveSubmenuKey] = useState<string | null>(null);
  const [submenuFocusIdx, setSubmenuFocusIdx] = useState<number>(-1);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [viewportTick, setViewportTick] = useState(0);

  // Sub-modals
  const [createModal, setCreateModal] = useState<{ startPoint?: string } | null>(null);
  const [newBranchName, setNewBranchName] = useState("");
  const [newBranchValid, setNewBranchValid] = useState<boolean | null>(null);
  const [newBranchCheckout, setNewBranchCheckout] = useState(true);

  const [renameModal, setRenameModal] = useState<{ oldName: string; newName: string } | null>(null);
  const [checkoutRevModal, setCheckoutRevModal] = useState(false);
  const [checkoutRevInput, setCheckoutRevInput] = useState("");

  const [forceDeletePrompt, setForceDeletePrompt] = useState<DeleteBranchResult | null>(null);
  const [tagsModalOpen, setTagsModalOpen] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [newTagTarget, setNewTagTarget] = useState("");
  const [newTagMsg, setNewTagMsg] = useState("");

  const [remotesModalOpen, setRemotesModalOpen] = useState(false);
  const [newRemoteName, setNewRemoteName] = useState("");
  const [newRemoteUrl, setNewRemoteUrl] = useState("");
  const [editingRemote, setEditingRemote] = useState<{ name: string; url: string } | null>(null);

  const popoverRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const hoverSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [submenuPos, setSubmenuPos] = useState<{
    left: number;
    top: number;
    side: "right" | "left";
  } | null>(null);

  const hasSubModal = Boolean(
    createModal ||
      renameModal ||
      checkoutRevModal ||
      forceDeletePrompt ||
      tagsModalOpen ||
      remotesModalOpen,
  );

  const clearHoverTimer = useCallback(() => {
    if (hoverSwitchTimerRef.current) {
      clearTimeout(hoverSwitchTimerRef.current);
      hoverSwitchTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

  const loadBranches = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.gitBranches(projectId);
      setSnap(data);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadBranches();
  }, [loadBranches, refsVersion]);

  useEffect(() => {
    const timer = setTimeout(() => searchRef.current?.focus(), 20);
    return () => clearTimeout(timer);
  }, []);

  // Track window resize for anchored popover & submenu clamping
  useEffect(() => {
    const onResize = () => setViewportTick((v) => v + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Close popover when clicking outside (ignore clicks inside popover, submenu, or trigger button)
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (hasSubModal) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (submenuRef.current?.contains(target)) return;
      if (target.closest("[data-branches-trigger]")) return;
      onClose();
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [hasSubModal, onClose]);

  // Layered Escape key handling in capture phase (sub-modal -> submenu -> popover)
  useEffect(() => {
    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (forceDeletePrompt) {
        e.stopImmediatePropagation();
        setForceDeletePrompt(null);
      } else if (createModal) {
        e.stopImmediatePropagation();
        setCreateModal(null);
      } else if (renameModal) {
        e.stopImmediatePropagation();
        setRenameModal(null);
      } else if (checkoutRevModal) {
        e.stopImmediatePropagation();
        setCheckoutRevModal(false);
      } else if (tagsModalOpen) {
        e.stopImmediatePropagation();
        setTagsModalOpen(false);
      } else if (remotesModalOpen) {
        e.stopImmediatePropagation();
        setRemotesModalOpen(false);
      } else if (activeSubmenuKey) {
        e.stopImmediatePropagation();
        setActiveSubmenuKey(null);
        setSubmenuFocusIdx(-1);
      } else {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDownCapture, true);
    return () => window.removeEventListener("keydown", onKeyDownCapture, true);
  }, [
    forceDeletePrompt,
    createModal,
    renameModal,
    checkoutRevModal,
    tagsModalOpen,
    remotesModalOpen,
    activeSubmenuKey,
    onClose,
  ]);

  // Live branch name validation (F-BR-04)
  useEffect(() => {
    if (!createModal) return;
    const trimmed = newBranchName.trim();
    if (!trimmed) {
      setNewBranchValid(null);
      return;
    }
    const timer = setTimeout(() => {
      void api
        .gitCheckBranchName(projectId, trimmed)
        .then(setNewBranchValid)
        .catch(() => setNewBranchValid(false));
    }, 150);
    return () => clearTimeout(timer);
  }, [projectId, createModal, newBranchName]);

  const qLower = query.trim().toLowerCase();

  const matchesQuery = useCallback(
    (b: BranchItem) =>
      !qLower ||
      b.name.toLowerCase().includes(qLower) ||
      (b.upstream?.toLowerCase().includes(qLower) ?? false),
    [qLower],
  );

  const matchesTagQuery = useCallback(
    (tg: TagItem) =>
      !qLower ||
      tg.name.toLowerCase().includes(qLower) ||
      tg.sha.toLowerCase().includes(qLower) ||
      tg.message.toLowerCase().includes(qLower),
    [qLower],
  );

  const allByName = useMemo(() => {
    const m = new Map<string, BranchItem>();
    for (const b of snap?.local ?? []) m.set(`local:${b.name}`, b);
    for (const b of snap?.remote ?? []) m.set(`remote:${b.name}`, b);
    return m;
  }, [snap]);

  const favoriteList = useMemo(() => {
    const list: BranchItem[] = [];
    for (const name of favoriteBranches) {
      const b = allByName.get(`local:${name}`) ?? allByName.get(`remote:${name}`);
      if (b && matchesQuery(b)) list.push(b);
    }
    return list;
  }, [favoriteBranches, allByName, matchesQuery]);

  const recentList = useMemo(() => {
    const favSet = new Set(favoriteList.map((b) => b.fullRef));
    const list: BranchItem[] = [];
    for (const name of recentBranches) {
      const b = allByName.get(`local:${name}`);
      if (b && !b.isCurrent && !favSet.has(b.fullRef) && matchesQuery(b)) {
        list.push(b);
      }
    }
    return list;
  }, [recentBranches, favoriteList, allByName, matchesQuery]);

  const localList = useMemo(
    () => (snap?.local ?? []).filter(matchesQuery),
    [snap, matchesQuery],
  );

  const remoteGroups = useMemo(() => {
    const map = new Map<string, BranchItem[]>();
    for (const b of (snap?.remote ?? []).filter(matchesQuery)) {
      const key = b.remote ?? "origin";
      const arr = map.get(key) ?? [];
      arr.push(b);
      map.set(key, arr);
    }
    return [...map.entries()];
  }, [snap, matchesQuery]);

  const tagList = useMemo(
    () => (snap?.tags ?? []).filter(matchesTagQuery),
    [snap, matchesTagQuery],
  );

  const isGroupCollapsed = useCallback(
    (groupId: string) => (!qLower ? Boolean(collapsedGroups[groupId]) : false),
    [qLower, collapsedGroups],
  );

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const allGroupIds = useMemo(() => {
    const ids: string[] = [];
    if (favoriteList.length > 0) ids.push("fav");
    if (recentList.length > 0) ids.push("recent");
    if (localList.length > 0) ids.push("local");
    if (remoteGroups.length > 0) {
      ids.push("remote");
      for (const [rm] of remoteGroups) ids.push(`remote:${rm}`);
    }
    if (tagList.length > 0) ids.push("tags");
    return ids;
  }, [favoriteList.length, recentList.length, localList.length, remoteGroups, tagList.length]);

  const anyExpanded = allGroupIds.some((id) => !collapsedGroups[id]);

  const toggleCollapseAll = () => {
    if (anyExpanded) {
      const next: Record<string, boolean> = {};
      for (const id of allGroupIds) next[id] = true;
      setCollapsedGroups(next);
      setActiveSubmenuKey(null);
    } else {
      setCollapsedGroups({});
    }
  };

  const flatSelectable = useMemo<SelectableItem[]>(() => {
    const res: SelectableItem[] = [];
    if (!isGroupCollapsed("fav")) {
      favoriteList.forEach((b) => res.push({ key: `fav:${b.fullRef}`, kind: "branch", branch: b }));
    }
    if (!isGroupCollapsed("recent")) {
      recentList.forEach((b) => res.push({ key: `rec:${b.fullRef}`, kind: "branch", branch: b }));
    }
    if (!isGroupCollapsed("local")) {
      localList.forEach((b) => res.push({ key: `loc:${b.fullRef}`, kind: "branch", branch: b }));
    }
    if (!isGroupCollapsed("remote")) {
      remoteGroups.forEach(([remoteName, list]) => {
        if (!isGroupCollapsed(`remote:${remoteName}`)) {
          list.forEach((b) => res.push({ key: `rem:${b.fullRef}`, kind: "branch", branch: b }));
        }
      });
    }
    if (!isGroupCollapsed("tags")) {
      tagList.forEach((tg) => res.push({ key: `tag:${tg.name}`, kind: "tag", tag: tg }));
    }
    return res;
  }, [favoriteList, recentList, localList, remoteGroups, tagList, isGroupCollapsed]);

  const activeSubmenuItem = useMemo(() => {
    if (!activeSubmenuKey) return null;
    return flatSelectable.find((x) => x.key === activeSubmenuKey) ?? null;
  }, [activeSubmenuKey, flatSelectable]);

  // Clear submenu if the active item disappears (e.g. filtered out)
  useEffect(() => {
    if (activeSubmenuKey && !activeSubmenuItem) {
      setActiveSubmenuKey(null);
      setSubmenuFocusIdx(-1);
    }
  }, [activeSubmenuKey, activeSubmenuItem]);

  // Compute main popover anchored style (directly beneath TitleBar branch button or above StatusBar)
  const popoverStyle = useMemo<React.CSSProperties>(() => {
    void viewportTick;
    const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
    const winH = typeof window !== "undefined" ? window.innerHeight : 800;

    let resolved: BranchesPopupAnchor | null = anchor;
    if (!resolved && typeof document !== "undefined") {
      const triggerEl = document.querySelector<HTMLElement>('[data-branches-trigger="topbar"]');
      if (triggerEl) {
        const r = triggerEl.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          resolved = {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            placement: "below",
          };
        }
      }
    }
    if (!resolved) {
      resolved = {
        left: 88,
        right: 220,
        top: 10,
        bottom: 52,
        placement: "below",
      };
    }

    const width = Math.min(POPOVER_WIDTH, Math.max(260, winW - VIEWPORT_PAD * 2));
    const rawLeft =
      resolved.placement === "above" ? resolved.right - width : resolved.left;
    const left = Math.max(VIEWPORT_PAD, Math.min(rawLeft, winW - width - VIEWPORT_PAD));

    if (resolved.placement === "above") {
      const bottom = Math.max(VIEWPORT_PAD, winH - resolved.top + 6);
      const maxHeight = Math.min(540, Math.max(220, winH - bottom - VIEWPORT_PAD));
      return { left, bottom, width, maxHeight };
    }

    const top = Math.max(VIEWPORT_PAD, resolved.bottom + 6);
    const maxHeight = Math.min(540, Math.max(220, winH - top - VIEWPORT_PAD));
    return { left, top, width, maxHeight };
  }, [anchor, viewportTick]);

  // Position the cascading submenu directly adjacent to the right edge of the popover, aligned to the active row
  const recomputeSubmenuPos = useCallback(() => {
    if (!activeSubmenuKey || !popoverRef.current) {
      setSubmenuPos(null);
      return;
    }
    const winW = window.innerWidth;
    const winH = window.innerHeight;
    const popRect = popoverRef.current.getBoundingClientRect();
    const rowEl = rowElsRef.current.get(activeSubmenuKey);
    const rowRect = rowEl?.getBoundingClientRect();
    const subW = submenuRef.current?.offsetWidth || SUBMENU_MIN_WIDTH;
    const subH = submenuRef.current?.offsetHeight || 260;

    const gap = 4;
    const spaceRight = winW - popRect.right - VIEWPORT_PAD;
    const spaceLeft = popRect.left - VIEWPORT_PAD;

    let left: number;
    let side: "right" | "left";
    if (spaceRight >= subW + gap || spaceRight >= spaceLeft) {
      left = Math.min(popRect.right + gap, winW - subW - VIEWPORT_PAD);
      side = "right";
    } else {
      left = Math.max(VIEWPORT_PAD, popRect.left - subW - gap);
      side = "left";
    }

    let anchorTop = rowRect ? rowRect.top - 5 : popRect.top + 48;
    // Keep anchor within visible bounds of the main popover when scrolled
    anchorTop = Math.max(popRect.top, Math.min(anchorTop, popRect.bottom - 32));
    const top = Math.max(VIEWPORT_PAD, Math.min(anchorTop, winH - subH - VIEWPORT_PAD));

    setSubmenuPos({ left, top, side });
  }, [activeSubmenuKey]);

  useLayoutEffect(() => {
    recomputeSubmenuPos();
  }, [recomputeSubmenuPos, activeSubmenuItem, viewportTick, collapsedGroups, query]);

  // Refine submenu clamping once its actual DOM dimensions are measured
  useLayoutEffect(() => {
    if (!activeSubmenuItem || !submenuRef.current || !popoverRef.current || !submenuPos) return;
    const winW = window.innerWidth;
    const winH = window.innerHeight;
    const popRect = popoverRef.current.getBoundingClientRect();
    const subW = submenuRef.current.offsetWidth;
    const subH = submenuRef.current.offsetHeight;
    if (subW === 0 || subH === 0) return;

    const gap = 4;
    let nextLeft = submenuPos.left;
    let nextSide = submenuPos.side;
    if (nextSide === "right" && popRect.right + gap + subW > winW - VIEWPORT_PAD) {
      if (popRect.left - gap - subW >= VIEWPORT_PAD) {
        nextLeft = popRect.left - gap - subW;
        nextSide = "left";
      } else {
        nextLeft = Math.max(VIEWPORT_PAD, winW - subW - VIEWPORT_PAD);
      }
    } else if (nextSide === "left") {
      nextLeft = Math.max(VIEWPORT_PAD, popRect.left - gap - subW);
    }

    const nextTop = Math.max(VIEWPORT_PAD, Math.min(submenuPos.top, winH - subH - VIEWPORT_PAD));
    if (nextLeft !== submenuPos.left || nextTop !== submenuPos.top || nextSide !== submenuPos.side) {
      setSubmenuPos({ left: nextLeft, top: nextTop, side: nextSide });
    }
  }, [activeSubmenuItem, submenuPos]);

  const handleCheckout = useCallback(
    async (
      target: string,
      isRemote: boolean,
      detach: boolean,
      mode: "normal" | "smart" | "force" = "normal",
    ) => {
      if (store.getState().activeTask) {
        useNotifications.getState().push("info", t("remote.taskBusy"));
        return;
      }
      try {
        const taskId = await api.gitCheckoutStart(projectId, target, {
          isRemote,
          detach,
          mode,
        });
        store.getState().setActiveTask({
          taskId,
          action: "checkout",
          label: t("remote.taskCheckout", { target }),
          progress: null,
        });
        onClose();
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
      }
    },
    [projectId, store, t, onClose],
  );

  const handleCreateBranch = async () => {
    const trimmed = newBranchName.trim();
    if (!trimmed || newBranchValid === false) return;
    try {
      await api.gitBranchCreate(projectId, {
        name: trimmed,
        startPoint: createModal?.startPoint ?? null,
        checkout: newBranchCheckout,
      });
      if (newBranchCheckout) recordRecentBranch(trimmed);
      useNotifications.getState().push("success", `已创建分支「${trimmed}」`);
      setCreateModal(null);
      setNewBranchName("");
      onClose();
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const handleRenameBranch = async () => {
    if (!renameModal || !renameModal.newName.trim()) return;
    try {
      await api.gitBranchRename(projectId, renameModal.oldName, renameModal.newName.trim());
      useNotifications.getState().push(
        "success",
        `已将分支「${renameModal.oldName}」重命名为「${renameModal.newName.trim()}」`,
      );
      setRenameModal(null);
      await loadBranches();
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const handleDeleteBranch = useCallback(
    async (b: BranchItem, force = false) => {
      if (b.isRemote) {
        const ok = window.confirm(`确定要删除远程分支「${b.name}」吗？此操作将同步删除远端分支。`);
        if (!ok) return;
      }
      try {
        const res = await api.gitBranchDelete(projectId, b.name, b.isRemote, force);
        if (!res.deleted && res.needsForce) {
          setActiveSubmenuKey(null);
          setForceDeletePrompt(res);
          return;
        }
        setForceDeletePrompt(null);
        setActiveSubmenuKey(null);
        useNotifications.getState().push(
          "info",
          res.message,
          undefined,
          !b.isRemote && res.restoredSha
            ? {
                actions: [
                  {
                    label: t("branches.restoreBranch"),
                    onClick: () => {
                      void api
                        .gitBranchRestore(projectId, res.branchName, res.restoredSha)
                        .then(() => {
                          useNotifications
                            .getState()
                            .push("success", t("branches.restoredBranch", { name: res.branchName }));
                        })
                        .catch((e) => {
                          const ae = parseAppError(e);
                          useNotifications
                            .getState()
                            .push("error", ae.message, ae.detail ?? undefined);
                        });
                    },
                  },
                ],
              }
            : undefined,
        );
        await loadBranches();
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
      }
    },
    [projectId, t, loadBranches],
  );

  const handleMerge = useCallback(
    async (sourceRef: string) => {
      try {
        const res = await api.gitMerge(projectId, sourceRef);
        useNotifications
          .getState()
          .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
        onClose();
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
      }
    },
    [projectId, onClose],
  );

  const handleRebase = useCallback(
    async (ontoRef: string) => {
      try {
        const res = await api.gitRebase(projectId, ontoRef);
        useNotifications
          .getState()
          .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
        onClose();
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
      }
    },
    [projectId, onClose],
  );

  const handleCheckoutAndRebase = useCallback(
    async (b: BranchItem) => {
      try {
        const res = await api.gitCheckoutAndRebase(projectId, b.name, b.isRemote);
        useNotifications
          .getState()
          .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
        onClose();
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
      }
    },
    [projectId, onClose],
  );

  const currentBranch = snap?.current || "HEAD";

  const handleCompare = useCallback(
    async (targetRef: string, withWorkingTree: boolean) => {
      try {
        const res = await api.gitCompareRefs(projectId, currentBranch, targetRef, withWorkingTree);
        setCompareModal(res);
        onClose();
      } catch (err) {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
      }
    },
    [projectId, currentBranch, setCompareModal, onClose],
  );

  const handlePushTag = useCallback(
    async (tagName: string) => {
      const rem = snap?.remotes[0]?.name;
      if (!rem) return;
      try {
        await api.gitTagPush(projectId, rem, tagName);
        useNotifications.getState().push("success", `已推送标签 ${tagName} 到 ${rem}`);
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      }
    },
    [projectId, snap],
  );

  const handleDeleteTag = useCallback(
    async (tagName: string) => {
      if (!window.confirm(`确定删除本地标签「${tagName}」吗？`)) return;
      try {
        await api.gitTagDelete(projectId, tagName);
        setActiveSubmenuKey(null);
        useNotifications.getState().push("info", `已删除标签 ${tagName}`);
        await loadBranches();
      } catch (err) {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
      }
    },
    [projectId, loadBranches],
  );

  // Build JetBrains-style grouped vertical action items for the adjacent right-side submenu
  const submenuEntries = useMemo<SubmenuEntry[]>(() => {
    if (!activeSubmenuItem) return [];
    const cur = currentBranch;
    const entries: SubmenuEntry[] = [];

    if (activeSubmenuItem.kind === "tag") {
      const tg = activeSubmenuItem.tag;
      entries.push({
        kind: "action",
        id: "checkout",
        label: t("branches.checkout"),
        onClick: () => void handleCheckout(tg.name, false, true),
      });
      entries.push({
        kind: "action",
        id: "new-branch",
        label: `从 '${tg.name}' 新建分支…`,
        onClick: () => {
          setActiveSubmenuKey(null);
          setCreateModal({ startPoint: tg.name });
          setNewBranchName("");
          setNewBranchCheckout(true);
        },
      });

      entries.push({ kind: "sep", id: "sep-compare" });
      entries.push({
        kind: "action",
        id: "compare-current",
        label: `与 '${cur}' 比较`,
        onClick: () => void handleCompare(tg.name, false),
      });
      entries.push({
        kind: "action",
        id: "diff-worktree",
        label: "显示与工作树的差异",
        onClick: () => void handleCompare(tg.name, true),
      });

      entries.push({ kind: "sep", id: "sep-manage" });
      const firstRemote = snap?.remotes[0]?.name;
      if (firstRemote) {
        entries.push({
          kind: "action",
          id: "push-tag",
          label: `${t("branches.pushTag")}到 '${firstRemote}'`,
          onClick: () => void handlePushTag(tg.name),
        });
      }
      entries.push({
        kind: "action",
        id: "delete",
        label: t("branches.delete"),
        shortcut: "Delete",
        danger: true,
        onClick: () => void handleDeleteTag(tg.name),
      });
      return entries;
    }

    const b = activeSubmenuItem.branch;

    // Group 1: Checkout / New branch / Checkout & Rebase
    if (!b.isCurrent) {
      entries.push({
        kind: "action",
        id: "checkout",
        label: t("branches.checkout"),
        onClick: () => void handleCheckout(b.name, b.isRemote, false),
      });
    }
    entries.push({
      kind: "action",
      id: "new-branch",
      label: `从 '${b.name}' 新建分支…`,
      onClick: () => {
        setActiveSubmenuKey(null);
        setCreateModal({ startPoint: b.name });
        setNewBranchName("");
        setNewBranchCheckout(true);
      },
    });
    if (!b.isCurrent) {
      entries.push({
        kind: "action",
        id: "checkout-rebase",
        label: `签出并变基到 '${cur}'`,
        onClick: () => void handleCheckoutAndRebase(b),
      });
    }

    // Group 2: Compare & Diff with working tree
    entries.push({ kind: "sep", id: "sep-compare" });
    if (!b.isCurrent) {
      entries.push({
        kind: "action",
        id: "compare-current",
        label: `与 '${cur}' 比较`,
        onClick: () => void handleCompare(b.name, false),
      });
    }
    entries.push({
      kind: "action",
      id: "diff-worktree",
      label: "显示与工作树的差异",
      onClick: () => void handleCompare(b.name, true),
    });

    // Group 3: Rebase / Merge (non-current) OR Update / Push (current)
    entries.push({ kind: "sep", id: "sep-integrate" });
    if (!b.isCurrent) {
      entries.push({
        kind: "action",
        id: "rebase-onto",
        label: `将 '${cur}' 变基到 '${b.name}'`,
        onClick: () => void handleRebase(b.name),
      });
      entries.push({
        kind: "action",
        id: "merge-into",
        label: `将 '${b.name}' 合并到 '${cur}' 中`,
        onClick: () => void handleMerge(b.name),
      });
    } else {
      entries.push({
        kind: "action",
        id: "update",
        label: `更新 '${b.name}'…`,
        onClick: () => {
          onClose();
          setUpdateDialogOpen(true);
        },
      });
      entries.push({
        kind: "action",
        id: "push",
        label: t("branches.push"),
        onClick: () => {
          onClose();
          setPushDialogOpen(true);
        },
      });
    }

    // Group 4: Rename / Delete
    if (!b.isRemote || !b.isCurrent) {
      entries.push({ kind: "sep", id: "sep-manage" });
      if (!b.isRemote) {
        entries.push({
          kind: "action",
          id: "rename",
          label: t("branches.rename"),
          onClick: () => {
            setActiveSubmenuKey(null);
            setRenameModal({ oldName: b.name, newName: b.name });
          },
        });
      }
      if (!b.isCurrent) {
        entries.push({
          kind: "action",
          id: "delete",
          label: t("branches.delete"),
          shortcut: "Delete",
          danger: true,
          onClick: () => void handleDeleteBranch(b, false),
        });
      }
    }

    return entries;
  }, [
    activeSubmenuItem,
    currentBranch,
    snap?.remotes,
    t,
    handleCheckout,
    handleCheckoutAndRebase,
    handleCompare,
    handleRebase,
    handleMerge,
    handleDeleteBranch,
    handlePushTag,
    handleDeleteTag,
    onClose,
    setUpdateDialogOpen,
    setPushDialogOpen,
  ]);

  const submenuActions = useMemo(
    () => submenuEntries.filter((e): e is Extract<SubmenuEntry, { kind: "action" }> => e.kind === "action"),
    [submenuEntries],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (hasSubModal) return;

    // When right-side submenu is open and keyboard-focused
    if (activeSubmenuKey && submenuActions.length > 0 && submenuFocusIdx >= 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSubmenuFocusIdx((idx) => (idx + 1) % submenuActions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSubmenuFocusIdx((idx) => (idx <= 0 ? submenuActions.length - 1 : idx - 1));
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveSubmenuKey(null);
        setSubmenuFocusIdx(-1);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        submenuActions[submenuFocusIdx]?.onClick();
        return;
      }
    }

    if (flatSelectable.length === 0) return;
    const curIdx = flatSelectable.findIndex((x) => x.key === selectedBranchKey);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = flatSelectable[(curIdx + 1) % flatSelectable.length];
      setSelectedBranchKey(next.key);
      if (activeSubmenuKey) {
        setActiveSubmenuKey(next.key);
        setSubmenuFocusIdx(-1);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const next = flatSelectable[curIdx <= 0 ? flatSelectable.length - 1 : curIdx - 1];
      setSelectedBranchKey(next.key);
      if (activeSubmenuKey) {
        setActiveSubmenuKey(next.key);
        setSubmenuFocusIdx(-1);
      }
    } else if ((e.key === "Enter" || e.key === "ArrowRight") && selectedBranchKey) {
      // Allow normal ArrowRight cursor movement inside search input unless cursor is at end
      if (
        e.key === "ArrowRight" &&
        document.activeElement === searchRef.current &&
        searchRef.current &&
        searchRef.current.selectionStart !== searchRef.current.value.length
      ) {
        return;
      }
      e.preventDefault();
      setActiveSubmenuKey(selectedBranchKey);
      setSubmenuFocusIdx(0);
    } else if (e.key === "ArrowLeft" && activeSubmenuKey) {
      e.preventDefault();
      setActiveSubmenuKey(null);
      setSubmenuFocusIdx(-1);
    } else if (
      e.key === "Delete" &&
      activeSubmenuItem &&
      document.activeElement !== searchRef.current
    ) {
      if (activeSubmenuItem.kind === "branch" && !activeSubmenuItem.branch.isCurrent) {
        e.preventDefault();
        void handleDeleteBranch(activeSubmenuItem.branch, false);
      } else if (activeSubmenuItem.kind === "tag") {
        e.preventDefault();
        void handleDeleteTag(activeSubmenuItem.tag.name);
      }
    }
  };

  const renderBranchRow = (
    key: string,
    b: BranchItem,
    opts?: { indent?: number; displayName?: string },
  ) => {
    const isFav = favoriteBranches.includes(b.name);
    const isSelected = selectedBranchKey === key || activeSubmenuKey === key;
    const label = opts?.displayName ?? b.name;
    const indent = opts?.indent ?? 14;

    return (
      <div
        key={key}
        ref={(el) => {
          if (el) rowElsRef.current.set(key, el);
          else rowElsRef.current.delete(key);
        }}
        className={`hm-branch-row${isSelected ? " selected" : ""}`}
        style={{ paddingLeft: indent }}
        onMouseEnter={() => {
          setSelectedBranchKey(key);
          if (activeSubmenuKey && activeSubmenuKey !== key) {
            clearHoverTimer();
            hoverSwitchTimerRef.current = setTimeout(() => {
              setActiveSubmenuKey(key);
              setSubmenuFocusIdx(-1);
            }, 90);
          }
        }}
        onClick={() => {
          clearHoverTimer();
          setSelectedBranchKey(key);
          if (activeSubmenuKey === key) {
            setActiveSubmenuKey(null);
            setSubmenuFocusIdx(-1);
          } else {
            setActiveSubmenuKey(key);
            setSubmenuFocusIdx(-1);
          }
        }}
        onDoubleClick={() => {
          if (!b.isCurrent) void handleCheckout(b.name, b.isRemote, false);
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
          <button
            type="button"
            className={`hm-icon-btn hm-branch-star${isFav ? " starred" : ""}`}
            style={{ width: 16, height: 16, flexShrink: 0 }}
            title="收藏 / 取消收藏"
            onClick={(e) => {
              e.stopPropagation();
              toggleFavoriteBranch(b.name);
            }}
          >
            <Star
              size={12}
              color={isFav ? "#e0a84c" : "var(--text-muted)"}
              fill={isFav ? "#e0a84c" : "none"}
            />
          </button>
          <GitBranch
            size={13}
            color={b.isCurrent ? "var(--accent)" : b.isRemote ? "#9b6bc7" : "var(--git-modified)"}
            style={{ flexShrink: 0 }}
          />
          <span
            style={{
              fontWeight: b.isCurrent ? 600 : 400,
              color: b.isCurrent ? "var(--text-bright)" : undefined,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={b.lastCommitSubject ? `${b.name} — ${b.lastCommitSubject}` : b.name}
          >
            {label}
          </span>
          {b.isCurrent && (
            <span
              style={{
                fontSize: 10,
                padding: "0 5px",
                borderRadius: 4,
                background: "var(--accent-soft)",
                color: "var(--accent)",
                flexShrink: 0,
              }}
            >
              {t("branches.currentBadge")}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0, fontSize: 11 }}>
          {b.ahead > 0 && (
            <span style={{ color: "var(--git-added)", fontWeight: 600 }}>↑{b.ahead}</span>
          )}
          {b.behind > 0 && (
            <span style={{ color: "var(--git-modified)", fontWeight: 600 }}>↓{b.behind}</span>
          )}
          {b.upstream && (
            <span
              style={{
                color: "var(--text-muted)",
                maxWidth: 105,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={b.upstream}
            >
              {b.upstream}
            </span>
          )}
          <ChevronRight size={13} color="var(--text-muted)" />
        </div>
      </div>
    );
  };

  const renderTagRow = (key: string, tg: TagItem) => {
    const isSelected = selectedBranchKey === key || activeSubmenuKey === key;
    const isDetachedAtTag = Boolean(
      snap?.isDetached &&
        snap.headSha &&
        tg.sha &&
        (snap.headSha === tg.sha ||
          snap.headSha.startsWith(tg.sha) ||
          tg.sha.startsWith(snap.headSha)),
    );
    const tooltip = tg.message ? `${tg.name} (${tg.sha}) — ${tg.message}` : `${tg.name} (${tg.sha})`;

    return (
      <div
        key={key}
        ref={(el) => {
          if (el) rowElsRef.current.set(key, el);
          else rowElsRef.current.delete(key);
        }}
        className={`hm-branch-row${isSelected ? " selected" : ""}`}
        style={{ paddingLeft: 16 }}
        onMouseEnter={() => {
          setSelectedBranchKey(key);
          if (activeSubmenuKey && activeSubmenuKey !== key) {
            clearHoverTimer();
            hoverSwitchTimerRef.current = setTimeout(() => {
              setActiveSubmenuKey(key);
              setSubmenuFocusIdx(-1);
            }, 90);
          }
        }}
        onClick={() => {
          clearHoverTimer();
          setSelectedBranchKey(key);
          if (activeSubmenuKey === key) {
            setActiveSubmenuKey(null);
            setSubmenuFocusIdx(-1);
          } else {
            setActiveSubmenuKey(key);
            setSubmenuFocusIdx(-1);
          }
        }}
        onDoubleClick={() => {
          void handleCheckout(tg.name, false, true);
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
          <Tag
            size={13}
            color={isDetachedAtTag ? "var(--accent)" : "var(--warning)"}
            style={{ flexShrink: 0 }}
          />
          <span
            style={{
              fontWeight: isDetachedAtTag ? 600 : 400,
              color: isDetachedAtTag ? "var(--text-bright)" : undefined,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={tooltip}
          >
            {tg.name}
          </span>
          {isDetachedAtTag && (
            <span
              style={{
                fontSize: 10,
                padding: "0 5px",
                borderRadius: 4,
                background: "var(--accent-soft)",
                color: "var(--accent)",
                flexShrink: 0,
              }}
            >
              {t("branches.currentBadge")}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0, fontSize: 11 }}>
          <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
            {tg.sha}
          </span>
          <ChevronRight size={13} color="var(--text-muted)" />
        </div>
      </div>
    );
  };

  return (
    <>
      {/* JetBrains-style Anchored Branches Popover (No centered fullscreen modal backdrop) */}
      <div
        ref={popoverRef}
        className="hm-branches-popover"
        style={popoverStyle}
        onKeyDown={handleKeyDown}
        data-testid="branches-popover"
      >
        {/* Top Search Bar + Compact Toolbar Icons */}
        <div
          style={{
            padding: "8px 8px 6px",
            display: "flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
            <Search
              size={13}
              color="var(--text-muted)"
              style={{ position: "absolute", left: 8, top: 7, pointerEvents: "none" }}
            />
            <input
              ref={searchRef}
              className="hm-input"
              style={{ width: "100%", paddingLeft: 26, height: 27 }}
              placeholder={t("branches.searchPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 26, height: 26, flexShrink: 0 }}
            title={anyExpanded ? t("common.collapseAll") : t("common.expandAll")}
            onClick={toggleCollapseAll}
          >
            {anyExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 26, height: 26, flexShrink: 0, position: "relative" }}
            title={`${t("branches.manageTags")} (${snap?.tags.length ?? 0})`}
            aria-label={t("branches.manageTags")}
            onClick={() => {
              setActiveSubmenuKey(null);
              setTagsModalOpen(true);
            }}
          >
            <Tag size={13} />
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            style={{ width: 26, height: 26, flexShrink: 0 }}
            title={`${t("branches.manageRemotes")} (${snap?.remotes.length ?? 0})`}
            aria-label={t("branches.manageRemotes")}
            onClick={() => {
              setActiveSubmenuKey(null);
              setRemotesModalOpen(true);
            }}
          >
            <Globe size={13} />
          </button>
        </div>

        {/* Top Quick Action Rows (JetBrains style) */}
        <div style={{ padding: "0 5px 4px" }}>
          <button
            type="button"
            className="hm-menu-item"
            style={{ padding: "5px 10px" }}
            onMouseEnter={() => {
              clearHoverTimer();
              setActiveSubmenuKey(null);
            }}
            onClick={() => {
              setActiveSubmenuKey(null);
              setCreateModal({});
              setNewBranchName("");
              setNewBranchCheckout(true);
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <Plus size={13} color="var(--accent)" />
              <span>{t("branches.newBranch")}</span>
            </span>
          </button>
          <button
            type="button"
            className="hm-menu-item"
            style={{ padding: "5px 10px" }}
            onMouseEnter={() => {
              clearHoverTimer();
              setActiveSubmenuKey(null);
            }}
            onClick={() => {
              setActiveSubmenuKey(null);
              setCheckoutRevModal(true);
              setCheckoutRevInput("");
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <ArrowRight size={13} color="var(--text-secondary)" />
              <span>{t("branches.checkoutTagOrRev")}</span>
            </span>
          </button>
        </div>

        <div className="hm-menu-sep" style={{ margin: "0 8px 4px" }} />

        {/* Collapsible Branch Tree */}
        <div
          ref={listScrollRef}
          style={{ flex: 1, overflowY: "auto", overflowX: "hidden", padding: "0 5px 6px" }}
          onScroll={recomputeSubmenuPos}
        >
          {loading && !snap ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)" }}>
              {t("common.loading")}
            </div>
          ) : flatSelectable.length === 0 && allGroupIds.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)" }}>
              {t("branches.noBranches")}
            </div>
          ) : (
            <>
              {favoriteList.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="hm-branch-group-hdr"
                    onClick={() => toggleGroup("fav")}
                  >
                    {isGroupCollapsed("fav") ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span>{t("branches.favoritesGroup")}</span>
                  </button>
                  {!isGroupCollapsed("fav") &&
                    favoriteList.map((b) => renderBranchRow(`fav:${b.fullRef}`, b, { indent: 16 }))}
                </div>
              )}

              {recentList.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="hm-branch-group-hdr"
                    onClick={() => toggleGroup("recent")}
                  >
                    {isGroupCollapsed("recent") ? (
                      <ChevronRight size={12} />
                    ) : (
                      <ChevronDown size={12} />
                    )}
                    <span>{t("branches.recentGroup")}</span>
                  </button>
                  {!isGroupCollapsed("recent") &&
                    recentList.map((b) => renderBranchRow(`rec:${b.fullRef}`, b, { indent: 16 }))}
                </div>
              )}

              {localList.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="hm-branch-group-hdr"
                    onClick={() => toggleGroup("local")}
                  >
                    {isGroupCollapsed("local") ? (
                      <ChevronRight size={12} />
                    ) : (
                      <ChevronDown size={12} />
                    )}
                    <span>{t("branches.localGroup")}</span>
                  </button>
                  {!isGroupCollapsed("local") &&
                    localList.map((b) => renderBranchRow(`loc:${b.fullRef}`, b, { indent: 16 }))}
                </div>
              )}

              {remoteGroups.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="hm-branch-group-hdr"
                    onClick={() => toggleGroup("remote")}
                  >
                    {isGroupCollapsed("remote") ? (
                      <ChevronRight size={12} />
                    ) : (
                      <ChevronDown size={12} />
                    )}
                    <span>{t("branches.remoteGroup")}</span>
                  </button>

                  {!isGroupCollapsed("remote") &&
                    remoteGroups.map(([remoteName, list]) => {
                      const rmKey = `remote:${remoteName}`;
                      const rmCollapsed = isGroupCollapsed(rmKey);
                      return (
                        <div key={remoteName}>
                          <button
                            type="button"
                            className="hm-branch-group-hdr"
                            style={{ paddingLeft: 20 }}
                            onClick={() => toggleGroup(rmKey)}
                          >
                            {rmCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                            <Folder size={13} color="var(--text-secondary)" />
                            <span>{remoteName}</span>
                          </button>
                          {!rmCollapsed &&
                            list.map((b) => {
                              const prefix = `${remoteName}/`;
                              const shortName = b.name.startsWith(prefix)
                                ? b.name.slice(prefix.length)
                                : b.name;
                              return renderBranchRow(`rem:${b.fullRef}`, b, {
                                indent: 32,
                                displayName: shortName,
                              });
                            })}
                        </div>
                      );
                    })}
                </div>
              )}

              {tagList.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="hm-branch-group-hdr"
                    onClick={() => toggleGroup("tags")}
                  >
                    {isGroupCollapsed("tags") ? (
                      <ChevronRight size={12} />
                    ) : (
                      <ChevronDown size={12} />
                    )}
                    <span>
                      {t("branches.tagsGroup")} ({tagList.length})
                    </span>
                  </button>
                  {!isGroupCollapsed("tags") &&
                    tagList.map((tg) => renderTagRow(`tag:${tg.name}`, tg))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Adjacent Right-Side Cascading Branch/Tag Action Submenu (JetBrains style) */}
      {activeSubmenuItem && submenuPos && (
        <div
          ref={submenuRef}
          className="hm-branches-submenu"
          data-testid="branch-action-submenu"
          style={{
            left: submenuPos.left,
            top: submenuPos.top,
          }}
          onMouseEnter={clearHoverTimer}
          onKeyDown={handleKeyDown}
        >
          {submenuEntries.map((entry) => {
            if (entry.kind === "sep") {
              return <div key={entry.id} className="hm-menu-sep" />;
            }
            const actionIndex = submenuActions.findIndex((a) => a.id === entry.id);
            const isActive = actionIndex === submenuFocusIdx;
            return (
              <button
                key={entry.id}
                type="button"
                className={`hm-branches-submenu-item${entry.danger ? " danger" : ""}${isActive ? " active" : ""}`}
                onMouseEnter={() => setSubmenuFocusIdx(actionIndex)}
                onClick={entry.onClick}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {entry.label}
                </span>
                {entry.shortcut && (
                  <span style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0 }}>
                    {entry.shortcut}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Create Branch Modal (F-BR-04) */}
      {createModal && (
        <div
          className="hm-modal-backdrop"
          style={{ zIndex: 2500 }}
          onClick={() => setCreateModal(null)}
        >
          <div className="hm-modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("branches.createDialogTitle")}</span>
              <button type="button" className="hm-icon-btn" onClick={() => setCreateModal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {t("branches.branchNameLabel")}
                </label>
                <input
                  autoFocus
                  className="hm-input"
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreateBranch();
                  }}
                  placeholder="例如：feat/user-profile"
                />
                {newBranchValid === false && (
                  <span style={{ fontSize: 11, color: "var(--danger)" }}>
                    {t("branches.branchNameInvalid")}
                  </span>
                )}
              </div>

              {createModal.startPoint && (
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {t("branches.startPointLabel")}：
                  <code style={{ fontFamily: "var(--font-mono)", color: "var(--text-bright)" }}>
                    {createModal.startPoint}
                  </code>
                </div>
              )}

              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={newBranchCheckout}
                  onChange={(e) => setNewBranchCheckout(e.target.checked)}
                  style={{ accentColor: "var(--accent)" }}
                />
                <span>{t("branches.checkoutAfterCreate")}</span>
              </label>
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setCreateModal(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                disabled={!newBranchName.trim() || newBranchValid === false}
                onClick={() => void handleCreateBranch()}
              >
                {t("common.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Branch Modal */}
      {renameModal && (
        <div
          className="hm-modal-backdrop"
          style={{ zIndex: 2500 }}
          onClick={() => setRenameModal(null)}
        >
          <div className="hm-modal" style={{ width: 400 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("branches.renameDialogTitle")}</span>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <input
                autoFocus
                className="hm-input"
                value={renameModal.newName}
                onChange={(e) => setRenameModal({ ...renameModal, newName: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleRenameBranch();
                }}
              />
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setRenameModal(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                onClick={() => void handleRenameBranch()}
              >
                {t("common.confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Tag or Revision Modal */}
      {checkoutRevModal && (
        <div
          className="hm-modal-backdrop"
          style={{ zIndex: 2500 }}
          onClick={() => setCheckoutRevModal(false)}
        >
          <div className="hm-modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("branches.checkoutRevTitle")}</span>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <input
                autoFocus
                className="hm-input"
                placeholder={t("branches.checkoutRevPlaceholder")}
                value={checkoutRevInput}
                onChange={(e) => setCheckoutRevInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && checkoutRevInput.trim()) {
                    setCheckoutRevModal(false);
                    void handleCheckout(checkoutRevInput.trim(), false, true);
                  }
                }}
              />
              {snap && snap.tags.length > 0 && (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 4,
                    maxHeight: 160,
                    overflowY: "auto",
                  }}
                >
                  {snap.tags
                    .filter((tg) => {
                      const q = checkoutRevInput.trim().toLowerCase();
                      return !q || tg.name.toLowerCase().includes(q);
                    })
                    .map((tg) => (
                      <button
                        key={tg.name}
                        type="button"
                        className="hm-btn"
                        style={{ height: 22, fontSize: 11 }}
                        onClick={() => setCheckoutRevInput(tg.name)}
                      >
                        {tg.name}
                      </button>
                    ))}
                </div>
              )}
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setCheckoutRevModal(false)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                disabled={!checkoutRevInput.trim()}
                onClick={() => {
                  setCheckoutRevModal(false);
                  void handleCheckout(checkoutRevInput.trim(), false, true);
                }}
              >
                {t("branches.checkout")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Force Delete Unmerged Branch Modal (F-BR-05) */}
      {forceDeletePrompt && (
        <div
          className="hm-modal-backdrop"
          style={{ zIndex: 2600 }}
          onClick={() => setForceDeletePrompt(null)}
        >
          <div className="hm-modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("branches.forceDeleteTitle")}</span>
            </div>
            <div className="hm-modal-body" style={{ fontSize: 12.5 }}>
              {forceDeletePrompt.message}
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setForceDeletePrompt(null)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-danger"
                onClick={() => {
                  const target = snap?.local.find((x) => x.name === forceDeletePrompt.branchName);
                  if (target) void handleDeleteBranch(target, true);
                }}
              >
                {t("branches.forceDeleteBtn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tag Manager Modal (F-BR-07) */}
      {tagsModalOpen && (
        <div
          className="hm-modal-backdrop"
          style={{ zIndex: 2500 }}
          onClick={() => setTagsModalOpen(false)}
        >
          <div className="hm-modal" style={{ width: 520, maxHeight: "75vh" }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("branches.tagsTitle")}</span>
              <button type="button" className="hm-icon-btn" onClick={() => setTagsModalOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <input
                  className="hm-input"
                  placeholder={t("branches.tagName")}
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                />
                <input
                  className="hm-input"
                  placeholder={t("branches.tagTarget")}
                  value={newTagTarget}
                  onChange={(e) => setNewTagTarget(e.target.value)}
                />
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="hm-input"
                  style={{ flex: 1 }}
                  placeholder={t("branches.tagMessage")}
                  value={newTagMsg}
                  onChange={(e) => setNewTagMsg(e.target.value)}
                />
                <button
                  type="button"
                  className="hm-btn hm-btn-primary"
                  disabled={!newTagName.trim()}
                  onClick={async () => {
                    try {
                      await api.gitTagCreate(
                        projectId,
                        newTagName.trim(),
                        newTagTarget.trim() || null,
                        newTagMsg.trim() || null,
                      );
                      setNewTagName("");
                      setNewTagTarget("");
                      setNewTagMsg("");
                      useNotifications.getState().push("success", "已创建标签");
                      await loadBranches();
                    } catch (err) {
                      const ae = parseAppError(err);
                      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                    }
                  }}
                >
                  {t("branches.newTag")}
                </button>
              </div>

              <div style={{ maxHeight: 280, overflow: "auto", border: "1px solid var(--border-subtle)", borderRadius: 4 }}>
                {(snap?.tags ?? []).length === 0 ? (
                  <div style={{ padding: 14, textAlign: "center", color: "var(--text-muted)" }}>
                    暂无标签
                  </div>
                ) : (
                  (snap?.tags ?? []).map((tg) => (
                    <div
                      key={tg.name}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "6px 10px",
                        borderBottom: "1px solid var(--border-subtle)",
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, color: "var(--text-bright)" }}>
                          {tg.name}{" "}
                          <span style={{ fontWeight: 400, fontSize: 11, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                            {tg.sha}
                          </span>
                        </div>
                        {tg.message && (
                          <div style={{ fontSize: 11.5, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {tg.message}
                          </div>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="hm-btn"
                          style={{ height: 22, fontSize: 11 }}
                          onClick={() => {
                            setTagsModalOpen(false);
                            void handleCheckout(tg.name, false, true);
                          }}
                        >
                          {t("branches.checkout")}
                        </button>
                        {(snap?.remotes ?? []).length > 0 && (
                          <button
                            type="button"
                            className="hm-btn"
                            style={{ height: 22, fontSize: 11 }}
                            onClick={() => void handlePushTag(tg.name)}
                          >
                            {t("branches.pushTag")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="hm-btn hm-btn-danger"
                          style={{ height: 22, fontSize: 11 }}
                          onClick={() => void handleDeleteTag(tg.name)}
                        >
                          {t("common.delete")}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setTagsModalOpen(false)}>
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remote Manager Modal (F-BR-08) */}
      {remotesModalOpen && (
        <div
          className="hm-modal-backdrop"
          style={{ zIndex: 2500 }}
          onClick={() => setRemotesModalOpen(false)}
        >
          <div className="hm-modal" style={{ width: 540, maxHeight: "75vh" }} onClick={(e) => e.stopPropagation()}>
            <div className="hm-modal-header">
              <span>{t("branches.remotesTitle")}</span>
              <button type="button" className="hm-icon-btn" onClick={() => setRemotesModalOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="hm-input"
                  style={{ width: 120 }}
                  placeholder={t("branches.remoteName")}
                  value={newRemoteName}
                  onChange={(e) => setNewRemoteName(e.target.value)}
                />
                <input
                  className="hm-input"
                  style={{ flex: 1 }}
                  placeholder={t("branches.remoteUrl")}
                  value={newRemoteUrl}
                  onChange={(e) => setNewRemoteUrl(e.target.value)}
                />
                <button
                  type="button"
                  className="hm-btn hm-btn-primary"
                  disabled={!newRemoteName.trim() || !newRemoteUrl.trim()}
                  onClick={async () => {
                    try {
                      await api.gitRemoteAdd(projectId, newRemoteName.trim(), newRemoteUrl.trim());
                      setNewRemoteName("");
                      setNewRemoteUrl("");
                      useNotifications.getState().push("success", "已添加远程仓库");
                      await loadBranches();
                    } catch (err) {
                      const ae = parseAppError(err);
                      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                    }
                  }}
                >
                  {t("branches.addRemote")}
                </button>
              </div>

              <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 4 }}>
                {(snap?.remotes ?? []).length === 0 ? (
                  <div style={{ padding: 14, textAlign: "center", color: "var(--text-muted)" }}>
                    暂无远程仓库配置
                  </div>
                ) : (
                  (snap?.remotes ?? []).map((rm) => (
                    <div
                      key={rm.name}
                      style={{
                        padding: "8px 10px",
                        borderBottom: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ fontWeight: 600, color: "var(--text-bright)" }}>{rm.name}</span>
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            type="button"
                            className="hm-btn"
                            style={{ height: 22, fontSize: 11 }}
                            onClick={() => setEditingRemote({ name: rm.name, url: rm.fetchUrl })}
                          >
                            编辑 URL
                          </button>
                          <button
                            type="button"
                            className="hm-btn hm-btn-danger"
                            style={{ height: 22, fontSize: 11 }}
                            onClick={async () => {
                              if (!window.confirm(`确定移除远程仓库「${rm.name}」吗？`)) return;
                              try {
                                await api.gitRemoteRemove(projectId, rm.name);
                                useNotifications.getState().push("info", `已移除远程 ${rm.name}`);
                                await loadBranches();
                              } catch (err) {
                                const ae = parseAppError(err);
                                useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                              }
                            }}
                          >
                            {t("common.delete")}
                          </button>
                        </div>
                      </div>
                      {editingRemote?.name === rm.name ? (
                        <div style={{ display: "flex", gap: 6 }}>
                          <input
                            className="hm-input"
                            style={{ flex: 1 }}
                            value={editingRemote.url}
                            onChange={(e) => setEditingRemote({ ...editingRemote, url: e.target.value })}
                          />
                          <button
                            type="button"
                            className="hm-btn hm-btn-primary"
                            style={{ height: 24 }}
                            onClick={async () => {
                              try {
                                await api.gitRemoteSetUrl(projectId, rm.name, editingRemote.url);
                                setEditingRemote(null);
                                useNotifications.getState().push("success", "已更新远程地址");
                                await loadBranches();
                              } catch (err) {
                                const ae = parseAppError(err);
                                useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
                              }
                            }}
                          >
                            {t("common.save")}
                          </button>
                        </div>
                      ) : (
                        <div style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--text-secondary)", wordBreak: "break-all" }}>
                          {rm.fetchUrl}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="hm-modal-footer">
              <button type="button" className="hm-btn" onClick={() => setRemotesModalOpen(false)}>
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Re-export BranchCompareModal trigger handled globally */}
      <span style={{ display: "none" }}>{String(Boolean(openDiffTab))}</span>
    </>
  );
};

/** Global Smart Checkout Conflict Modal (F-BR-06), survives BranchesPopup closing */
export const SmartCheckoutDialog: React.FC = () => {
  const { t } = useTranslation();
  const prompt = useWorkspaceStore((s) => s.smartCheckoutPrompt);
  const setPrompt = useWorkspaceStore((s) => s.setSmartCheckoutPrompt);

  if (!prompt) return null;

  const triggerMode = async (mode: "smart" | "force") => {
    const store = getProjectStore(prompt.projectId);
    if (store?.getState().activeTask) {
      useNotifications.getState().push("info", t("remote.taskBusy"));
      return;
    }
    setPrompt(null);
    try {
      const taskId = await api.gitCheckoutStart(prompt.projectId, prompt.target, {
        isRemote: prompt.isRemote,
        detach: prompt.detach,
        mode,
      });
      store?.getState().setActiveTask({
        taskId,
        action: "checkout",
        label: t("remote.taskCheckout", { target: prompt.target }),
        progress: null,
      });
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  return (
    <div
      className="hm-modal-backdrop"
      style={{ zIndex: 2600 }}
      onClick={() => setPrompt(null)}
    >
      <div className="hm-modal" style={{ width: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span>{t("branches.smartCheckoutTitle")}</span>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5 }}>{t("branches.smartCheckoutDesc")}</div>
          <pre
            style={{
              margin: 0,
              padding: 8,
              maxHeight: 160,
              overflow: "auto",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              background: "var(--bg-code)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 4,
              whiteSpace: "pre-wrap",
            }}
          >
            {prompt.output}
          </pre>
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setPrompt(null)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-danger"
            onClick={() => void triggerMode("force")}
          >
            {t("branches.forceCheckoutBtn")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            onClick={() => void triggerMode("smart")}
          >
            {t("branches.smartCheckoutBtn")}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Global Branch Compare Modal (Compare with Current / Diff with Working Tree) */
export const BranchCompareModal: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  if (!store) return null;
  return <BranchCompareModalInner store={store} />;
};

const BranchCompareModalInner: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const compareModal: BranchCompareResult | null = useStore(store, (s) => s.compareModal);
  const setCompareModal = useStore(store, (s) => s.setCompareModal);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);

  if (!compareModal) return null;

  const isWorking =
    compareModal.incomingCommits.length === 0 && compareModal.outgoingCommits.length === 0;

  return (
    <div className="hm-modal-backdrop" onClick={() => setCompareModal(null)}>
      <div
        className="hm-modal"
        style={{ width: 760, maxHeight: "82vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hm-modal-header">
          <span>
            {isWorking
              ? t("branches.compareWorkingTitle", { target: compareModal.targetRef })
              : t("branches.compareTitle", {
                  base: compareModal.baseRef,
                  target: compareModal.targetRef,
                })}
          </span>
          <button type="button" className="hm-icon-btn" onClick={() => setCompareModal(null)}>
            <X size={14} />
          </button>
        </div>

        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12, overflow: "auto" }}>
          {!isWorking && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 5, padding: 8 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 6, color: "var(--text-bright)" }}>
                  {t("branches.incomingCommits", { count: compareModal.incomingCommits.length })}
                </div>
                <div style={{ maxHeight: 160, overflow: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                  {compareModal.incomingCommits.map((c) => (
                    <div key={c.sha} style={{ fontSize: 11.5, display: "flex", gap: 6 }}>
                      <span style={{ fontFamily: "var(--font-mono)", color: "var(--accent)" }}>{c.shortSha}</span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {c.subject}
                      </span>
                    </div>
                  ))}
                  {compareModal.incomingCommits.length === 0 && (
                    <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>无</span>
                  )}
                </div>
              </div>
              <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 5, padding: 8 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 6, color: "var(--text-bright)" }}>
                  {t("branches.outgoingCommits", { count: compareModal.outgoingCommits.length })}
                </div>
                <div style={{ maxHeight: 160, overflow: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                  {compareModal.outgoingCommits.map((c) => (
                    <div key={c.sha} style={{ fontSize: 11.5, display: "flex", gap: 6 }}>
                      <span style={{ fontFamily: "var(--font-mono)", color: "var(--accent)" }}>{c.shortSha}</span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {c.subject}
                      </span>
                    </div>
                  ))}
                  {compareModal.outgoingCommits.length === 0 && (
                    <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>无</span>
                  )}
                </div>
              </div>
            </div>
          )}

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6, color: "var(--text-bright)" }}>
              {t("branches.changedFiles", { count: compareModal.files.length })}（双击查看差异）
            </div>
            <div
              style={{
                maxHeight: 280,
                overflow: "auto",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-control)",
                padding: 4,
              }}
            >
              {compareModal.files.length === 0 ? (
                <div style={{ padding: 14, textAlign: "center", color: "var(--text-muted)" }}>
                  两个版本之间没有文件差异
                </div>
              ) : (
                compareModal.files.map((f) => (
                  <div
                    key={f.path}
                    className="hm-tree-row"
                    style={{ padding: "5px 10px" }}
                    onDoubleClick={() => {
                      openDiffTab({
                        relPath: f.path,
                        origPath: f.origPath,
                        leftRev: compareModal.targetRef,
                        rightRev: isWorking ? undefined : compareModal.baseRef,
                        title: `${f.path} (${compareModal.targetRef} ↔ ${isWorking ? "工作区" : compareModal.baseRef})`,
                      });
                      setCompareModal(null);
                    }}
                  >
                    <span className={`git-status-${f.status}`} style={{ fontFamily: "var(--font-mono)", fontWeight: 700, width: 16, textAlign: "center", flexShrink: 0 }}>
                      {f.indexCode}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.path}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setCompareModal(null)}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
};
