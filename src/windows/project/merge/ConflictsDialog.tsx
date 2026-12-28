import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { AlertTriangle, Check, GitMerge, Play, SkipForward, Square, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { ConflictFile } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";

/**
 * In-Progress Git Operation Banner (merge / rebase / cherry-pick / revert) (F-ADV-01).
 */
export const GitOpBanner: React.FC<{ store: ProjectStoreApi; compact?: boolean }> = ({
  store,
  compact = false,
}) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const status = useStore(store, (s) => s.status);
  const setConflictsModalOpen = useStore(store, (s) => s.setConflictsModalOpen);
  const [busy, setBusy] = useState(false);

  const opState = status?.opState ?? "none";
  if (opState === "none") return null;

  const conflictCount = (status?.entries ?? []).filter((e) => e.status === "conflicted").length;

  const opLabel =
    opState === "merge"
      ? t("commit.opMerge")
      : opState === "rebase"
        ? t("commit.opRebase")
        : opState === "cherry-pick"
          ? t("commit.opCherryPick")
          : t("commit.opRevert");

  const runAction = async (action: "continue" | "abort" | "skip") => {
    if (action === "abort") {
      if (!window.confirm(`确定要中止当前「${opLabel}」并恢复到操作前状态吗？`)) return;
    }
    setBusy(true);
    try {
      const res = await api.gitOpAction(projectId, action);
      useNotifications
        .getState()
        .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
      if (res.hasConflicts) {
        setConflictsModalOpen(true);
      }
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        padding: compact ? "2px 8px" : "6px 10px",
        background: "var(--warning-bg)",
        borderBottom: compact ? undefined : "1px solid var(--warning-border)",
        border: compact ? "1px solid var(--warning-border)" : undefined,
        borderRadius: compact ? 4 : 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 6,
        fontSize: compact ? 11 : 12,
        color: "var(--warning-text)",
      }}
    >
      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
        <AlertTriangle size={compact ? 12 : 14} color="var(--warning)" />
        <span>
          {t("commit.opInProgress", { op: opLabel })}
          {conflictCount > 0 ? `（${conflictCount} 个冲突文件）` : ""}
        </span>
      </div>

      <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
        {conflictCount > 0 && (
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            style={{ height: compact ? 18 : 22, padding: "0 7px", fontSize: 11 }}
            onClick={() => setConflictsModalOpen(true)}
          >
            <GitMerge size={11} />
            {t("merge.resolveConflictsBtn")}
          </button>
        )}
        <button
          type="button"
          className="hm-btn"
          style={{ height: compact ? 18 : 22, padding: "0 7px", fontSize: 11 }}
          disabled={busy}
          onClick={() => void runAction("continue")}
        >
          <Play size={10} />
          {t("merge.opContinue")}
        </button>
        {opState !== "merge" && (
          <button
            type="button"
            className="hm-btn"
            style={{ height: compact ? 18 : 22, padding: "0 7px", fontSize: 11 }}
            disabled={busy}
            onClick={() => void runAction("skip")}
          >
            <SkipForward size={10} />
            {t("merge.opSkip")}
          </button>
        )}
        <button
          type="button"
          className="hm-btn hm-btn-danger"
          style={{ height: compact ? 18 : 22, padding: "0 7px", fontSize: 11 }}
          disabled={busy}
          onClick={() => void runAction("abort")}
        >
          <Square size={10} />
          {t("merge.opAbort")}
        </button>
      </div>
    </div>
  );
};

/** Conflicts List Modal (F-ADV-02) */
export const ConflictsDialog: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  if (!store) return null;
  return <ConflictsDialogInner store={store} />;
};

const ConflictsDialogInner: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const open = useStore(store, (s) => s.conflictsModalOpen);
  const setOpen = useStore(store, (s) => s.setConflictsModalOpen);
  const openThreeWayMerge = useStore(store, (s) => s.openThreeWayMerge);
  const status = useStore(store, (s) => s.status);

  const [conflicts, setConflicts] = useState<ConflictFile[]>([]);
  const [loading, setLoading] = useState(false);

  const loadConflicts = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.gitConflicts(projectId);
      setConflicts(list);
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (open) void loadConflicts();
  }, [open, loadConflicts, status]);

  if (!open) return null;

  const handleAccept = async (path: string, side: "ours" | "theirs") => {
    try {
      await api.gitAcceptConflict(projectId, path, side);
      useNotifications.getState().push(
        "success",
        `已采用${side === "ours" ? "本地" : "对方"}版本解决：${path}`,
      );
      await loadConflicts();
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => setOpen(false)}>
      <div
        className="hm-modal"
        style={{ width: 680, maxHeight: "78vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hm-modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <GitMerge size={15} color="var(--warning)" />
            {t("merge.conflictsTitle")} ({conflicts.length})
          </span>
          <button type="button" className="hm-icon-btn" onClick={() => setOpen(false)}>
            <X size={14} />
          </button>
        </div>

        <GitOpBanner store={store} />

        <div className="hm-modal-body" style={{ overflow: "auto", padding: 10 }}>
          {loading && conflicts.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
              {t("common.loading")}
            </div>
          ) : conflicts.length === 0 ? (
            <div
              style={{
                padding: 28,
                textAlign: "center",
                color: "var(--success)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Check size={24} />
              <span>{t("merge.noConflicts")}</span>
            </div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead>
                <tr style={{ color: "var(--text-muted)", borderBottom: "1px solid var(--border-subtle)" }}>
                  <th style={{ textAlign: "left", padding: "6px 8px" }}>文件</th>
                  <th style={{ textAlign: "left", padding: "6px 8px", width: 70 }}>Yours</th>
                  <th style={{ textAlign: "left", padding: "6px 8px", width: 70 }}>Theirs</th>
                  <th style={{ textAlign: "right", padding: "6px 8px", width: 280 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {conflicts.map((cf) => (
                  <tr
                    key={cf.path}
                    style={{ borderBottom: "1px solid var(--border-subtle)" }}
                  >
                    <td
                      style={{
                        padding: "7px 8px",
                        fontFamily: "var(--font-mono)",
                        color: "var(--git-conflicted)",
                        fontWeight: 600,
                      }}
                    >
                      {cf.path}
                    </td>
                    <td style={{ padding: "7px 8px", color: "var(--text-secondary)" }}>{cf.oursState}</td>
                    <td style={{ padding: "7px 8px", color: "var(--text-secondary)" }}>{cf.theirsState}</td>
                    <td style={{ padding: "7px 8px", textAlign: "right" }}>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        <button
                          type="button"
                          className="hm-btn"
                          style={{ height: 22, fontSize: 11, padding: "0 7px" }}
                          onClick={() => void handleAccept(cf.path, "ours")}
                        >
                          {t("merge.acceptYours")}
                        </button>
                        <button
                          type="button"
                          className="hm-btn"
                          style={{ height: 22, fontSize: 11, padding: "0 7px" }}
                          onClick={() => void handleAccept(cf.path, "theirs")}
                        >
                          {t("merge.acceptTheirs")}
                        </button>
                        <button
                          type="button"
                          className="hm-btn hm-btn-primary"
                          style={{ height: 22, fontSize: 11, padding: "0 8px" }}
                          onClick={() => openThreeWayMerge(cf.path)}
                        >
                          {t("merge.openMergeTool")}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setOpen(false)}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
};
