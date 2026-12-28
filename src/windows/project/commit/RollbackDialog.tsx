import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { RotateCcw, X } from "lucide-react";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";

interface Props {
  store: ProjectStoreApi;
}

export const RollbackDialog: React.FC<Props> = ({ store }) => {
  const { t } = useTranslation();
  const paths = useStore(store, (s) => s.rollbackModalPaths);
  const status = useStore(store, (s) => s.status);
  const closeRollbackModal = useStore(store, (s) => s.closeRollbackModal);
  const executeRollback = useStore(store, (s) => s.executeRollback);

  const [deleteUntracked, setDeleteUntracked] = useState(false);

  const hasUntracked = useMemo(() => {
    if (!paths || !status) return false;
    const set = new Set(paths);
    return status.entries.some((e) => e.isUntracked && set.has(e.path));
  }, [paths, status]);

  if (!paths || paths.length === 0) return null;

  return (
    <div className="hm-modal-backdrop" onClick={closeRollbackModal}>
      <div className="hm-modal" style={{ width: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span>{t("commit.rollbackTitle")}</span>
          <button type="button" className="hm-icon-btn" onClick={closeRollbackModal}>
            <X size={15} />
          </button>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, color: "var(--text-primary)" }}>
            {t("commit.rollbackDesc", { count: paths.length })}
          </div>
          <div
            style={{
              maxHeight: 220,
              overflow: "auto",
              background: "var(--bg-code)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 4,
              padding: 8,
              fontFamily: "var(--font-mono)",
              fontSize: 12,
            }}
          >
            {paths.map((p) => (
              <div key={p} style={{ padding: "2px 0", color: "var(--text-bright)" }}>
                {p}
              </div>
            ))}
          </div>
          {hasUntracked && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={deleteUntracked}
                onChange={(e) => setDeleteUntracked(e.target.checked)}
                style={{ accentColor: "var(--danger)" }}
              />
              {t("commit.rollbackDeleteUntracked")}
            </label>
          )}
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={closeRollbackModal}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-danger"
            onClick={() => void executeRollback(paths, deleteUntracked)}
          >
            <RotateCcw size={13} />
            {t("projectTree.rollback")}
          </button>
        </div>
      </div>
    </div>
  );
};
