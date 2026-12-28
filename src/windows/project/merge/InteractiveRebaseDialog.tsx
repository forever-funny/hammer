import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { ArrowDown, ArrowUp, GripVertical, Play, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { RebasePlanCommit, RebaseTodoItem } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";

interface EditableRow {
  commit: RebasePlanCommit;
  action: RebaseTodoItem["action"];
  newMessage: string;
}

export const InteractiveRebaseDialog: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  if (!store) return null;
  return <InteractiveRebaseInner store={store} />;
};

const InteractiveRebaseInner: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const baseSha = useStore(store, (s) => s.interactiveRebaseBaseSha);
  const openInteractiveRebase = useStore(store, (s) => s.openInteractiveRebase);
  const setConflictsModalOpen = useStore(store, (s) => s.setConflictsModalOpen);

  const [rows, setRows] = useState<EditableRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  useEffect(() => {
    if (!baseSha) {
      setRows([]);
      return;
    }
    setLoading(true);
    void api
      .gitRebasePlan(projectId, baseSha)
      .then((commits) => {
        setRows(
          commits.map((c) => ({
            commit: c,
            action: "pick",
            newMessage: c.fullMessage,
          })),
        );
      })
      .catch((err) => {
        const ae = parseAppError(err);
        useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
        openInteractiveRebase(null);
      })
      .finally(() => setLoading(false));
  }, [projectId, baseSha, openInteractiveRebase]);

  if (!baseSha) return null;

  const moveRow = (from: number, to: number) => {
    if (to < 0 || to >= rows.length || from === to) return;
    setRows((prev) => {
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  };

  const handleStart = async () => {
    setRunning(true);
    try {
      const res = await api.gitRebaseInteractive(projectId, {
        baseSha,
        items: rows.map((r) => ({
          sha: r.commit.sha,
          action: r.action,
          newMessage: r.action === "reword" ? r.newMessage : null,
        })),
      });
      useNotifications
        .getState()
        .push(res.hasConflicts ? "warning" : "success", res.message, res.output || undefined);
      openInteractiveRebase(null);
      if (res.hasConflicts) {
        setConflictsModalOpen(true);
      }
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => openInteractiveRebase(null)}>
      <div
        className="hm-modal"
        style={{ width: 760, maxHeight: "82vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hm-modal-header">
          <span>{t("rebase.title")}</span>
          <button
            type="button"
            className="hm-icon-btn"
            onClick={() => openInteractiveRebase(null)}
          >
            <X size={14} />
          </button>
        </div>

        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10, overflow: "auto" }}>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {t("rebase.subtitle")}
          </div>

          {loading ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>
              {t("common.loading")}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {rows.map((r, idx) => (
                <div
                  key={r.commit.sha}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragIdx !== null) moveRow(dragIdx, idx);
                    setDragIdx(null);
                  }}
                  style={{
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 5,
                    padding: "6px 8px",
                    background:
                      r.action === "drop" ? "var(--danger-bg)" : "var(--bg-panel-sub)",
                    opacity: r.action === "drop" ? 0.72 : 1,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <GripVertical size={13} color="var(--text-muted)" style={{ cursor: "grab" }} />
                    <select
                      className="hm-select"
                      style={{ width: 150, height: 24, fontSize: 11.5 }}
                      value={r.action}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((x, i) =>
                            i === idx
                              ? { ...x, action: e.target.value as RebaseTodoItem["action"] }
                              : x,
                          ),
                        )
                      }
                    >
                      <option value="pick">{t("rebase.pick")}</option>
                      <option value="reword">{t("rebase.reword")}</option>
                      <option value="edit">{t("rebase.edit")}</option>
                      <option value="squash">{t("rebase.squash")}</option>
                      <option value="fixup">{t("rebase.fixup")}</option>
                      <option value="drop">{t("rebase.drop")}</option>
                    </select>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--accent)" }}>
                      {r.commit.shortSha}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        textDecoration: r.action === "drop" ? "line-through" : undefined,
                        color: "var(--text-bright)",
                        fontSize: 12,
                      }}
                    >
                      {r.commit.subject}
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {r.commit.author}
                    </span>
                    <button
                      type="button"
                      className="hm-icon-btn"
                      style={{ width: 20, height: 20 }}
                      disabled={idx === 0}
                      onClick={() => moveRow(idx, idx - 1)}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="hm-icon-btn"
                      style={{ width: 20, height: 20 }}
                      disabled={idx === rows.length - 1}
                      onClick={() => moveRow(idx, idx + 1)}
                    >
                      <ArrowDown size={12} />
                    </button>
                  </div>

                  {r.action === "reword" && (
                    <textarea
                      className="hm-input"
                      style={{ width: "100%", height: 56, fontFamily: "var(--font-mono)", fontSize: 11.5 }}
                      placeholder={t("rebase.rewordPlaceholder")}
                      value={r.newMessage}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, newMessage: e.target.value } : x,
                          ),
                        )
                      }
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="hm-modal-footer">
          <button
            type="button"
            className="hm-btn"
            onClick={() => openInteractiveRebase(null)}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={running || rows.length === 0}
            onClick={() => void handleStart()}
          >
            <Play size={12} />
            {t("rebase.startBtn")}
          </button>
        </div>
      </div>
    </div>
  );
};
