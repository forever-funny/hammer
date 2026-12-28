import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { useWorkspaceStore } from "@/stores/workspaceStore";

interface Props {
  onConfirmExit: () => Promise<void>;
}

export const ExitConfirmDialog: React.FC<Props> = ({ onConfirmExit }) => {
  const { t } = useTranslation();
  const items = useWorkspaceStore((s) => s.exitConfirmItems);
  const setExitConfirmItems = useWorkspaceStore((s) => s.setExitConfirmItems);
  const saveAllDirtyAcrossWorkspace = useWorkspaceStore(
    (s) => s.saveAllDirtyAcrossWorkspace,
  );
  const [saving, setSaving] = useState(false);

  if (!items || items.length === 0) return null;

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      const ok = await saveAllDirtyAcrossWorkspace();
      if (ok) {
        setExitConfirmItems(null);
        await onConfirmExit();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = async () => {
    setExitConfirmItems(null);
    await onConfirmExit();
  };

  return (
    <div className="hm-modal-backdrop">
      <div className="hm-modal" style={{ width: 500 }}>
        <div className="hm-modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <AlertTriangle size={15} color="var(--warning)" />
            {t("workspace.exitUnsavedTitle")}
          </span>
        </div>

        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, color: "var(--text-primary)" }}>
            {t("workspace.exitUnsavedDesc", { count: items.length })}
          </div>
          <div
            style={{
              maxHeight: 220,
              overflow: "auto",
              background: "var(--bg-code)",
              border: "1px solid var(--border-subtle)",
              borderRadius: 4,
              padding: 8,
              display: "flex",
              flexDirection: "column",
              gap: 4,
              fontSize: 12,
            }}
          >
            {items.map((it, idx) => (
              <div
                key={`${it.groupName}-${it.label}-${idx}`}
                style={{ display: "flex", alignItems: "center", gap: 8 }}
              >
                <span
                  style={{
                    fontSize: 10.5,
                    padding: "1px 6px",
                    borderRadius: 4,
                    background: "var(--bg-panel-sub)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                    flexShrink: 0,
                  }}
                >
                  {it.groupName}
                </span>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    color: "var(--text-bright)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={it.label}
                >
                  {it.label}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="hm-modal-footer">
          <button
            type="button"
            className="hm-btn"
            disabled={saving}
            onClick={() => setExitConfirmItems(null)}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-danger"
            disabled={saving}
            onClick={() => void handleDiscard()}
          >
            {t("workspace.discardAndExit")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={saving}
            onClick={() => void handleSaveAll()}
          >
            {t("workspace.saveAllAndExit")}
          </button>
        </div>
      </div>
    </div>
  );
};
