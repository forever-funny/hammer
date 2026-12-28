import React, { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Download, Loader2, RefreshCw, RotateCw } from "lucide-react";
import { useAppUpdateStore } from "@/stores/appUpdateStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

export const AppUpdateSection: React.FC = () => {
  const { t } = useTranslation();
  const currentVersion = useAppUpdateStore((s) => s.currentVersion);
  const phase = useAppUpdateStore((s) => s.phase);
  const pendingUpdate = useAppUpdateStore((s) => s.pendingUpdate);
  const downloaded = useAppUpdateStore((s) => s.downloaded);
  const progress = useAppUpdateStore((s) => s.progress);
  const errorMsg = useAppUpdateStore((s) => s.errorMsg);
  const loadCurrentVersion = useAppUpdateStore((s) => s.loadCurrentVersion);
  const checkForUpdates = useAppUpdateStore((s) => s.checkForUpdates);
  const downloadUpdate = useAppUpdateStore((s) => s.downloadUpdate);
  const installAndRelaunch = useAppUpdateStore((s) => s.installAndRelaunch);
  const flushAllWorkspaceState = useWorkspaceStore(
    (s) => s.flushAllWorkspaceState,
  );

  useEffect(() => {
    if (currentVersion === "—") {
      void loadCurrentVersion();
    }
  }, [currentVersion, loadCurrentVersion]);

  const handleInstall = () => {
    void installAndRelaunch(() => flushAllWorkspaceState());
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        paddingTop: 10,
        borderTop: "1px solid var(--border-subtle)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {t("settings.appUpdateTitle")}
          </span>
          <span style={{ fontSize: 12, color: "var(--text-primary)" }}>
            {t("settings.currentVersion", { version: currentVersion })}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {phase === "ready" || (phase === "error" && downloaded && pendingUpdate) ? (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              onClick={handleInstall}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <RotateCw size={13} />
              <span>{t("settings.updateNow")}</span>
            </button>
          ) : phase === "installing" ? (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              disabled
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Loader2 size={13} className="hm-spin" />
              <span>{t("settings.installingUpdate")}</span>
            </button>
          ) : phase === "available" && pendingUpdate ? (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              onClick={() => void downloadUpdate()}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Download size={13} />
              <span>{t("settings.installUpdate", { version: pendingUpdate.version })}</span>
            </button>
          ) : phase === "error" && pendingUpdate && !downloaded ? (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              onClick={() => void downloadUpdate()}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Download size={13} />
              <span>{t("settings.retryDownload")}</span>
            </button>
          ) : (
            <button
              type="button"
              className="hm-btn"
              disabled={phase === "checking" || phase === "downloading"}
              onClick={() => void checkForUpdates({ silent: false })}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <RefreshCw
                size={13}
                className={phase === "checking" ? "hm-spin" : undefined}
              />
              <span>
                {phase === "checking"
                  ? t("settings.checkingUpdate")
                  : phase === "downloading"
                    ? progress !== null
                      ? t("settings.downloadingProgress", { percent: progress })
                      : t("settings.downloadingUpdate")
                    : t("settings.checkUpdate")}
              </span>
            </button>
          )}
        </div>
      </div>

      {phase === "upToDate" && (
        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          {t("settings.alreadyUpToDate")}
        </span>
      )}

      {phase === "ready" && pendingUpdate && (
        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          {t("settings.updateDownloadedReady", { version: pendingUpdate.version })}
        </span>
      )}

      {(phase === "available" || phase === "ready") && pendingUpdate?.body && (
        <div
          style={{
            fontSize: 12,
            color: "var(--text-secondary)",
            background: "var(--bg-subtle, rgba(128,128,128,0.08))",
            padding: "6px 8px",
            borderRadius: 4,
            maxHeight: 90,
            overflowY: "auto",
            whiteSpace: "pre-wrap",
          }}
        >
          {pendingUpdate.body}
        </div>
      )}

      {phase === "error" && errorMsg && (
        <span style={{ fontSize: 12, color: "var(--danger, #e5534b)", wordBreak: "break-word" }}>
          {t("settings.updateFailed", { message: errorMsg })}
        </span>
      )}
    </div>
  );
};
