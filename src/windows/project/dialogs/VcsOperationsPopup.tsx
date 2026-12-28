import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Download,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  History,
  RefreshCw,
  RotateCcw,
  Terminal,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

interface VcsItem {
  hotkey: string;
  label: string;
  shortcut?: string;
  icon: React.ReactNode;
  action: () => void;
}

/** IDEA-style VCS Quick Operations Popup (Alt+`, F-UX-05) */
export const VcsOperationsPopup: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  const open = useWorkspaceStore((s) => s.vcsPopupOpen);
  const setOpen = useWorkspaceStore((s) => s.setVcsPopupOpen);
  if (!open || !store) return null;
  return <VcsOperationsInner store={store} onClose={() => setOpen(false)} />;
};

const VcsOperationsInner: React.FC<{ store: ProjectStoreApi; onClose: () => void }> = ({
  store,
  onClose,
}) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const status = useStore(store, (s) => s.status);
  const leftPanel = useWorkspaceStore((s) => s.leftPanel);
  const setLeftPanel = useWorkspaceStore((s) => s.setLeftPanel);
  const setPushDialogOpen = useWorkspaceStore((s) => s.setPushDialogOpen);
  const setUpdateDialogOpen = useWorkspaceStore((s) => s.setUpdateDialogOpen);
  const setPullDialogOpen = useWorkspaceStore((s) => s.setPullDialogOpen);
  const setBranchesPopupOpen = useWorkspaceStore((s) => s.setBranchesPopupOpen);

  const [selectedIdx, setSelectedIdx] = useState(0);

  const items: VcsItem[] = useMemo(() => {
    const hasConflicts = (status?.entries ?? []).some((e) => e.status === "conflicted");
    const list: VcsItem[] = [
      {
        hotkey: "1",
        label: t("topbar.commit"),
        shortcut: "Ctrl+K",
        icon: <GitCommitHorizontal size={13} color="var(--git-added)" />,
        action: () => {
          store.getState().setCommitPanelTab("changes");
          setLeftPanel("commit");
        },
      },
      {
        hotkey: "2",
        label: `${t("topbar.push")}…`,
        shortcut: "Ctrl+Shift+K",
        icon: <ArrowUp size={13} color="var(--git-added)" />,
        action: () => setPushDialogOpen(true),
      },
      {
        hotkey: "3",
        label: `${t("topbar.updateProject")}…`,
        shortcut: "Ctrl+T",
        icon: <ArrowDown size={13} color="var(--git-modified)" />,
        action: () => setUpdateDialogOpen(true),
      },
      {
        hotkey: "4",
        label: `${t("remoteExtra.pullTitle")}…`,
        icon: <Download size={13} color="var(--git-modified)" />,
        action: () => setPullDialogOpen(true),
      },
      {
        hotkey: "5",
        label: t("topbar.fetch"),
        icon: <RefreshCw size={13} />,
        action: () => {
          void api
            .gitFetch(projectId)
            .then((taskId) =>
              store.getState().setActiveTask({
                taskId,
                action: "fetch",
                label: t("remote.taskFetch"),
                progress: null,
              }),
            )
            .catch((err) => {
              const ae = parseAppError(err);
              useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
            });
        },
      },
      {
        hotkey: "6",
        label: `${t("branches.title")}…`,
        icon: <GitBranch size={13} color="var(--git-modified)" />,
        action: () => setBranchesPopupOpen(true),
      },
      {
        hotkey: "7",
        label: `${t("stash.tabTitle")}管理`,
        icon: <Archive size={13} />,
        action: () => {
          store.getState().setCommitPanelTab("stash");
          setLeftPanel("commit");
        },
      },
      {
        hotkey: "8",
        label: `Git ${t("log.tabTitle")}`,
        shortcut: "Alt+9",
        icon: <Terminal size={13} />,
        action: () => {
          store.getState().setBottomPanel("git");
          store.getState().setGitBottomTab("log");
        },
      },
      {
        hotkey: "H",
        label: t("topbar.showHistory"),
        icon: <History size={13} color="var(--accent)" />,
        action: () => {
          const target = store.getState().resolveHistoryTarget(leftPanel);
          store.getState().openFileHistory(target.relPath, target.isDir);
        },
      },
      {
        hotkey: "9",
        label: t("commit.rollbackSelected"),
        shortcut: "Ctrl+Alt+Z",
        icon: <RotateCcw size={13} color="var(--danger)" />,
        action: () => {
          const paths = (store.getState().status?.entries ?? [])
            .filter((e) => !e.isUntracked)
            .map((e) => e.path);
          if (paths.length > 0) {
            store.getState().openRollbackModal(paths);
          } else {
            useNotifications.getState().push("info", "当前没有可回滚的本地修改");
          }
        },
      },
    ];
    if (hasConflicts) {
      list.push({
        hotkey: "0",
        label: t("merge.resolveConflictsBtn"),
        icon: <GitMerge size={13} color="var(--warning)" />,
        action: () => store.getState().setConflictsModalOpen(true),
      });
    }
    return list;
  }, [
    projectId,
    status,
    store,
    leftPanel,
    setLeftPanel,
    setPushDialogOpen,
    setUpdateDialogOpen,
    setPullDialogOpen,
    setBranchesPopupOpen,
    t,
  ]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % items.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (i <= 0 ? items.length - 1 : i - 1));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const it = items[selectedIdx];
        if (it) {
          onClose();
          it.action();
        }
        return;
      }
      const matched = items.find(
        (it) => it.hotkey.toLowerCase() === e.key.toLowerCase(),
      );
      if (matched) {
        e.preventDefault();
        onClose();
        matched.action();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selectedIdx, onClose]);

  return (
    <div className="hm-modal-backdrop" onClick={onClose}>
      <div className="hm-modal" style={{ width: 340 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span>{t("m4.vcsPopupTitle")}</span>
          <button type="button" className="hm-icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div style={{ padding: "4px 0" }}>
          {items.map((it, i) => {
            const active = i === selectedIdx;
            return (
              <button
                key={it.hotkey}
                type="button"
                className="hm-menu-item"
                style={{
                  width: "100%",
                  padding: "6px 12px",
                  background: active ? "var(--bg-selection)" : undefined,
                  color: active ? "var(--bg-selection-text)" : undefined,
                }}
                onMouseEnter={() => setSelectedIdx(i)}
                onClick={() => {
                  onClose();
                  it.action();
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      width: 16,
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      color: active ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                    }}
                  >
                    {it.hotkey}.
                  </span>
                  {it.icon}
                  <span>{it.label}</span>
                </span>
                {it.shortcut && (
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      color: active ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                    }}
                  >
                    {it.shortcut}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
