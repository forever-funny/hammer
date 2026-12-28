import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import { useAppConfigStore } from "@/stores/appConfigStore";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";

interface Props {
  store: ProjectStoreApi | null;
}

export const UpdateProjectDialog: React.FC<Props> = ({ store }) => {
  const { t } = useTranslation();
  const open = useWorkspaceStore((s) => s.updateDialogOpen);
  const setOpen = useWorkspaceStore((s) => s.setUpdateDialogOpen);
  const settings = useAppConfigStore((s) => s.settings);
  const updateSettings = useAppConfigStore((s) => s.updateSettings);

  const [strategy, setStrategy] = useState<"merge" | "rebase">("merge");

  useEffect(() => {
    if (open && settings?.updateMethod) {
      setStrategy(settings.updateMethod === "rebase" ? "rebase" : "merge");
    }
  }, [open, settings?.updateMethod]);

  if (!open || !store) return null;

  const projectId = store.getState().projectId;

  const handleConfirm = async () => {
    try {
      await updateSettings({ updateMethod: strategy });
      const taskId = await api.gitUpdateProject(projectId, strategy);
      store.getState().setActiveTask({
        taskId,
        action: "update",
        label: t("remote.taskUpdate"),
        progress: null,
      });
      setOpen(false);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => setOpen(false)}>
      <div className="hm-modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span>{t("remote.updateTitle")}</span>
          <button type="button" className="hm-icon-btn" onClick={() => setOpen(false)}>
            <X size={15} />
          </button>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 12.5, color: "var(--text-primary)", lineHeight: 1.5 }}>
            {t("remote.updateDesc")}
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13 }}>
            <input
              type="radio"
              name="update-strategy"
              checked={strategy === "merge"}
              onChange={() => setStrategy("merge")}
              style={{ accentColor: "var(--accent)" }}
            />
            <span>{t("remote.strategyMerge")}</span>
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13 }}>
            <input
              type="radio"
              name="update-strategy"
              checked={strategy === "rebase"}
              onChange={() => setStrategy("rebase")}
              style={{ accentColor: "var(--accent)" }}
            />
            <span>{t("remote.strategyRebase")}</span>
          </label>
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            onClick={() => void handleConfirm()}
          >
            <ArrowDown size={13} />
            {t("remote.updateBtn")}
          </button>
        </div>
      </div>
    </div>
  );
};
