import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, ChevronDown, GitCommitHorizontal, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { PushPreview } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

interface Props {
  store: ProjectStoreApi | null;
}

export const PushDialog: React.FC<Props> = ({ store }) => {
  const { t } = useTranslation();
  const open = useWorkspaceStore((s) => s.pushDialogOpen);
  const setOpen = useWorkspaceStore((s) => s.setPushDialogOpen);

  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<PushPreview | null>(null);
  const [remote, setRemote] = useState("");
  const [targetBranch, setTargetBranch] = useState("");
  const [pushTags, setPushTags] = useState(false);
  const [selectedCommitIdx, setSelectedCommitIdx] = useState(0);
  const [forceMenuOpen, setForceMenuOpen] = useState(false);

  const projectId = store ? store.getState().projectId : null;

  useEffect(() => {
    if (!open || !projectId) return;
    setLoading(true);
    setForceMenuOpen(false);
    void api
      .gitPushPreview(projectId)
      .then((res) => {
        setPreview(res);
        setRemote(res.defaultRemote ?? res.remotes[0] ?? "");
        setTargetBranch(res.targetBranch);
        setSelectedCommitIdx(0);
      })
      .catch((err) => {
        const appErr = parseAppError(err);
        useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
        setOpen(false);
      })
      .finally(() => setLoading(false));
  }, [open, projectId, setOpen]);

  if (!open || !store || !projectId) return null;

  const doPush = async (forceWithLease: boolean) => {
    if (!preview || !remote || !targetBranch.trim()) return;
    if (forceWithLease) {
      const ok = window.confirm(t("remote.forcePushConfirm"));
      if (!ok) return;
    }
    try {
      const taskId = await api.gitPush(projectId, {
        branch: preview.branch,
        remote,
        targetBranch: targetBranch.trim(),
        forceWithLease,
        pushTags,
        setUpstream: preview.isNewBranch,
      });
      store.getState().setActiveTask({
        taskId,
        action: "push",
        label: t("remote.taskPush"),
        progress: null,
      });
      setOpen(false);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const activeCommit = preview?.commits[selectedCommitIdx] ?? null;

  return (
    <div className="hm-modal-backdrop" onClick={() => setOpen(false)}>
      <div
        className="hm-modal"
        style={{ width: 820, height: 520 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hm-modal-header">
          <span>{t("remote.pushTitle")}</span>
          <button type="button" className="hm-icon-btn" onClick={() => setOpen(false)}>
            <X size={15} />
          </button>
        </div>

        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10, padding: 0 }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: "center", color: "var(--text-secondary)" }}>
              {t("common.loading")}
            </div>
          ) : !preview || preview.remotes.length === 0 ? (
            <div style={{ padding: 40, textAlign: "center", color: "var(--text-secondary)" }}>
              {t("remote.noRemote")}
            </div>
          ) : (
            <>
              <div
                style={{
                  padding: "10px 14px",
                  background: "var(--bg-panel-header)",
                  borderBottom: "1px solid var(--border-subtle)",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 12.5,
                }}
              >
                <span style={{ color: "var(--text-bright)", fontWeight: 600 }}>{preview.branch}</span>
                <span style={{ color: "var(--text-muted)" }}>→</span>
                <select
                  className="hm-select"
                  value={remote}
                  onChange={(e) => setRemote(e.target.value)}
                >
                  {preview.remotes.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                <span>/</span>
                <input
                  className="hm-input"
                  style={{ width: 190 }}
                  value={targetBranch}
                  onChange={(e) => setTargetBranch(e.target.value)}
                />
                {preview.isNewBranch && (
                  <span style={{ fontSize: 11, color: "var(--git-added)" }}>
                    {t("remote.newRemoteBranch")}
                  </span>
                )}
              </div>

              <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                <div
                  style={{
                    flex: 1,
                    borderRight: "1px solid var(--border-subtle)",
                    overflow: "auto",
                    padding: 8,
                  }}
                >
                  {preview.commits.length === 0 ? (
                    <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
                      {t("remote.noOutgoingCommits")}
                    </div>
                  ) : (
                    preview.commits.map((c, idx) => {
                      const active = idx === selectedCommitIdx;
                      return (
                        <div
                          key={c.sha}
                          onClick={() => setSelectedCommitIdx(idx)}
                          style={{
                            padding: "7px 10px",
                            borderRadius: 5,
                            cursor: "pointer",
                            background: active ? "var(--bg-selection)" : "transparent",
                            marginBottom: 2,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <GitCommitHorizontal size={13} color="var(--git-modified)" />
                            <span
                              style={{
                                color: active ? "var(--bg-selection-text)" : "var(--text-bright)",
                                fontWeight: 500,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {c.subject}
                            </span>
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: active ? "var(--bg-selection-subtext)" : "var(--text-muted)",
                              marginTop: 2,
                              display: "flex",
                              gap: 10,
                              paddingLeft: 19,
                            }}
                          >
                            <span style={{ fontFamily: "var(--font-mono)" }}>{c.shortSha}</span>
                            <span>{c.author}</span>
                            <span>{c.date.slice(0, 16)}</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div style={{ width: 320, overflow: "auto", padding: 8 }}>
                  <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 6, fontWeight: 600 }}>
                    {t("remote.commitFiles")}
                  </div>
                  {activeCommit?.files.map((f) => (
                    <div
                      key={f.path}
                      onDoubleClick={() => {
                        setOpen(false);
                        store.getState().openDiffTab({
                          relPath: f.path,
                          origPath: f.origPath,
                          leftRev: `${activeCommit.sha}~1`,
                        });
                      }}
                      style={{
                        padding: "4px 6px",
                        borderRadius: 4,
                        fontSize: 12,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                      title={f.path}
                    >
                      <span className={`git-status-${f.status}`} style={{ fontWeight: 700, fontSize: 11 }}>
                        {f.indexCode}
                      </span>
                      <span
                        className={`git-status-${f.status}`}
                        style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      >
                        {f.path}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="hm-modal-footer" style={{ justifyContent: "space-between" }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={pushTags}
              onChange={(e) => setPushTags(e.target.checked)}
              style={{ accentColor: "var(--accent)" }}
            />
            {t("remote.pushTags")}
          </label>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="hm-btn" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </button>

            <div style={{ position: "relative", display: "inline-flex" }}>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
                disabled={!preview || !remote || !targetBranch.trim()}
                onClick={() => void doPush(false)}
              >
                <ArrowUp size={13} />
                {t("remote.pushBtn")}
              </button>
              <button
                type="button"
                className="hm-btn hm-btn-primary"
                style={{
                  padding: "0 6px",
                  borderLeft: "1px solid rgba(255,255,255,0.22)",
                  borderTopLeftRadius: 0,
                  borderBottomLeftRadius: 0,
                }}
                disabled={!preview || !remote || !targetBranch.trim()}
                onClick={() => setForceMenuOpen((v) => !v)}
              >
                <ChevronDown size={13} />
              </button>

              {forceMenuOpen && (
                <div
                  className="hm-menu"
                  style={{ position: "absolute", right: 0, bottom: 32, minWidth: 190 }}
                >
                  <button
                    type="button"
                    className="hm-menu-item danger"
                    onClick={() => {
                      setForceMenuOpen(false);
                      void doPush(true);
                    }}
                  >
                    <span>{t("remote.forcePushBtn")}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
