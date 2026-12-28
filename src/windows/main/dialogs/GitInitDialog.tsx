import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { GitBranchPlus, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

export const GitInitDialog: React.FC = () => {
  const { t } = useTranslation();
  const projectId = useWorkspaceStore((s) => s.gitInitModalProjectId);
  const close = useWorkspaceStore((s) => s.closeGitInitModal);
  const projects = useWorkspaceStore((s) => s.workspace.projects);

  const [branch, setBranch] = useState("main");
  const [submitting, setSubmitting] = useState(false);

  const targetProject = projectId
    ? projects.find((p) => p.id === projectId) ?? null
    : null;

  useEffect(() => {
    if (!projectId) return;
    setSubmitting(false);
    void api
      .gitDefaultBranch()
      .then((b) => setBranch(b || "main"))
      .catch(() => setBranch("main"));
  }, [projectId]);

  if (!projectId || !targetProject) return null;

  const handleInit = async () => {
    const trimmed = branch.trim() || "main";
    setSubmitting(true);
    try {
      await api.gitInit(projectId, trimmed);
      useNotifications.getState().push("success", t("gitInit.success"));
      close();
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications
        .getState()
        .push("error", appErr.message, appErr.detail ?? undefined);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={close}>
      <div className="hm-modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <GitBranchPlus size={15} color="var(--accent)" />
            {t("gitInit.dialogTitle")}
          </span>
          <button type="button" className="hm-icon-btn" onClick={close}>
            <X size={15} />
          </button>
        </div>

        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {t("gitInit.folderLabel")}
            </label>
            <div
              style={{
                padding: "6px 8px",
                borderRadius: 4,
                background: "var(--bg-code)",
                border: "1px solid var(--border-subtle)",
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                color: "var(--text-bright)",
                wordBreak: "break-all",
              }}
            >
              {targetProject.path}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
              {t("gitInit.branchLabel")}
            </label>
            <input
              className="hm-input"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !submitting) void handleInit();
                if (e.key === "Escape") close();
              }}
              placeholder="main"
              autoFocus
            />
          </div>
        </div>

        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={close} disabled={submitting}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={submitting}
            onClick={() => void handleInit()}
          >
            {t("gitInit.confirmBtn")}
          </button>
        </div>
      </div>
    </div>
  );
};
