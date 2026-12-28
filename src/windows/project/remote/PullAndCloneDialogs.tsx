import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Download, FolderOpen, GitBranch, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { BranchesSnapshot } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

/** Pull Dialog (F-RMT-04) */
export const PullDialog: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  const { t } = useTranslation();
  const open = useWorkspaceStore((s) => s.pullDialogOpen);
  const setOpen = useWorkspaceStore((s) => s.setPullDialogOpen);
  const [snap, setSnap] = useState<BranchesSnapshot | null>(null);
  const [remote, setRemote] = useState("");
  const [branch, setBranch] = useState("");
  const [rebase, setRebase] = useState(false);

  const projectId = store ? store.getState().projectId : null;

  useEffect(() => {
    if (!open || !projectId) return;
    void api
      .gitBranches(projectId)
      .then((s) => {
        setSnap(s);
        setRemote(s.remotes[0]?.name ?? "origin");
        setBranch(s.current);
      })
      .catch(() => {});
  }, [open, projectId]);

  if (!open || !store || !projectId) return null;

  const handlePull = async () => {
    try {
      const taskId = await api.gitPull(projectId, remote, branch, rebase);
      store.getState().setActiveTask({
        taskId,
        action: "pull",
        label: t("remoteExtra.pullTitle"),
        progress: null,
      });
      setOpen(false);
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => setOpen(false)}>
      <div className="hm-modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span>{t("remoteExtra.pullTitle")}</span>
          <button type="button" className="hm-icon-btn" onClick={() => setOpen(false)}>
            <X size={14} />
          </button>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>远程仓库</label>
            <select
              className="hm-select"
              style={{ height: 28 }}
              value={remote}
              onChange={(e) => setRemote(e.target.value)}
            >
              {(snap?.remotes ?? []).map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name} ({r.fetchUrl})
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>远程分支</label>
            <input
              className="hm-input"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="例如：main"
            />
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={rebase}
              onChange={(e) => setRebase(e.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            使用变基模式拉取（--rebase）
          </label>
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={!remote}
            onClick={() => void handlePull()}
          >
            <Download size={12} />
            {t("remoteExtra.pullBtn")}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Clone Repository Dialog (F-RMT-08) */
export const CloneDialog: React.FC = () => {
  const { t } = useTranslation();
  const open = useWorkspaceStore((s) => s.cloneDialogOpen);
  const setOpen = useWorkspaceStore((s) => s.setCloneDialogOpen);
  const [url, setUrl] = useState("");
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState("");
  const [cloning, setCloning] = useState(false);

  // Auto-derive folder name from repo URL
  useEffect(() => {
    const trimmed = url.trim().replace(/\/+$/, "");
    if (!trimmed) return;
    const lastSeg = trimmed.split(/[/:]/).pop() ?? "";
    const derived = lastSeg.replace(/\.git$/i, "");
    if (derived && !folderName) {
      setFolderName(derived);
    }
  }, [url, folderName]);

  if (!open) return null;

  const fullTarget = parentDir && folderName
    ? `${parentDir.replace(/[\\/]+$/, "")}\\${folderName.trim()}`
    : "";

  const handlePickParent = async () => {
    const picked = await api.workspacePickDirPath();
    if (picked) setParentDir(picked);
  };

  const handleStartClone = async () => {
    if (!url.trim() || !fullTarget) return;
    setCloning(true);
    try {
      const taskId = await api.gitClone(url.trim(), fullTarget);
      const dedupKey = `clone-${taskId}`;
      useNotifications.getState().push(
        "info",
        `正在克隆仓库到 ${fullTarget}…`,
        undefined,
        {
          dedupKey,
          persistent: true,
          actions: [
            {
              label: t("common.cancel"),
              onClick: () => {
                void api.gitCloneCancel(taskId).finally(() => {
                  useNotifications.getState().dismiss(`ntf-key-${dedupKey}`);
                });
              },
            },
          ],
        },
      );
      setUrl("");
      setFolderName("");
      setOpen(false);
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    } finally {
      setCloning(false);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => setOpen(false)}>
      <div className="hm-modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <GitBranch size={14} color="var(--accent)" />
            {t("remoteExtra.cloneTitle")}
          </span>
          <button type="button" className="hm-icon-btn" onClick={() => setOpen(false)}>
            <X size={14} />
          </button>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {t("remoteExtra.cloneUrl")}
            </label>
            <input
              autoFocus
              className="hm-input"
              placeholder="https://github.com/user/repo.git 或 git@github.com:user/repo.git"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {t("remoteExtra.cloneParentDir")}
            </label>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                className="hm-input"
                style={{ flex: 1 }}
                placeholder="选择本地父目录…"
                value={parentDir}
                onChange={(e) => setParentDir(e.target.value)}
              />
              <button type="button" className="hm-btn" onClick={() => void handlePickParent()}>
                <FolderOpen size={13} />
                {t("common.browse")}
              </button>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {t("remoteExtra.cloneFolderName")}
            </label>
            <input
              className="hm-input"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
            />
          </div>
          {fullTarget && (
            <div style={{ fontSize: 11.5, color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
              目标路径：{fullTarget}
            </div>
          )}
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={cloning || !url.trim() || !fullTarget}
            onClick={() => void handleStartClone()}
          >
            {t("remoteExtra.startClone")}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Push Rejected (non-fast-forward) Recovery Dialog (F-RMT-07) */
export const PushRejectedDialog: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  const { t } = useTranslation();
  const prompt = useWorkspaceStore((s) => s.pushRejectedPrompt);
  const setPrompt = useWorkspaceStore((s) => s.setPushRejectedPrompt);

  if (!prompt || !store) return null;

  const runUpdate = async (strategy: "merge" | "rebase") => {
    try {
      const taskId = await api.gitUpdateProject(prompt.projectId, strategy);
      store.getState().setActiveTask({
        taskId,
        action: "update",
        label: t("remote.taskUpdate"),
        progress: null,
      });
      setPrompt(null);
      useNotifications.getState().push("info", "正在更新远程提交，更新完成后可再次点击推送");
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => setPrompt(null)}>
      <div className="hm-modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <AlertTriangle size={15} color="var(--warning)" />
            {t("remoteExtra.pushRejectedTitle")}
          </span>
          <button type="button" className="hm-icon-btn" onClick={() => setPrompt(null)}>
            <X size={14} />
          </button>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5 }}>{t("remoteExtra.pushRejectedDesc")}</div>
          <pre
            style={{
              margin: 0,
              padding: 8,
              maxHeight: 150,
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
            className="hm-btn"
            onClick={() => void runUpdate("merge")}
          >
            {t("remoteExtra.updateMergeAndPush")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            onClick={() => void runUpdate("rebase")}
          >
            {t("remoteExtra.updateRebaseAndPush")}
          </button>
        </div>
      </div>
    </div>
  );
};
