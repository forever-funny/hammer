import React from "react";
import { useTranslation } from "react-i18next";
import { FilePenLine, FilePlus2, FolderOpen, GitBranch } from "lucide-react";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

export const EmptyStateView: React.FC = () => {
  const { t } = useTranslation();
  const pickFolder = useWorkspaceStore((s) => s.pickFolder);
  const pickFiles = useWorkspaceStore((s) => s.pickFiles);
  const createTempFile = useWorkspaceStore((s) => s.createTempFile);
  const setCloneDialogOpen = useWorkspaceStore((s) => s.setCloneDialogOpen);
  const gitEnv = useAppConfigStore((s) => s.gitEnv);

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: 32,
        background: "transparent",
        textAlign: "center",
      }}
    >
      <div
        className="hm-inner-card"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 18,
          padding: "36px 42px",
          borderRadius: "var(--radius-panel)",
          maxWidth: 480,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: "var(--text-bright)" }}>
            {t("workspace.emptyTitle")}
          </div>
          <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>
            {t("workspace.emptySubtitle")}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            style={{ height: 34, padding: "0 16px", fontSize: 13 }}
            onClick={() => void pickFolder()}
          >
            <FolderOpen size={15} />
            {t("workspace.openFolder")}
          </button>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 34, padding: "0 16px", fontSize: 13 }}
            onClick={() => void pickFiles()}
          >
            <FilePlus2 size={15} />
            {t("workspace.openFile")}
          </button>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 34, padding: "0 16px", fontSize: 13 }}
            onClick={() => void createTempFile()}
          >
            <FilePenLine size={15} />
            {t("workspace.tempFileLabel")}
          </button>
          {gitEnv?.available && (
            <button
              type="button"
              className="hm-btn"
              style={{ height: 34, padding: "0 16px", fontSize: 13 }}
              onClick={() => setCloneDialogOpen(true)}
            >
              <GitBranch size={15} />
              {t("remoteExtra.cloneBtn")}
            </button>
          )}
        </div>

        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
          {t("workspace.emptyDragHint")}
        </div>
      </div>
    </div>
  );
};
