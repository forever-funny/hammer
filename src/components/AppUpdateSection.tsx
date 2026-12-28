import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { Download, RefreshCw, RotateCw } from "lucide-react";

type UpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "error";

export const AppUpdateSection: React.FC = () => {
  const { t } = useTranslation();
  const [currentVersion, setCurrentVersion] = useState<string>("—");
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    void getVersion()
      .then(setCurrentVersion)
      .catch(() => {});
  }, []);

  const handleCheck = async () => {
    setPhase("checking");
    setErrorMsg(null);
    setProgress(null);
    try {
      const update = await check();
      if (update) {
        setPendingUpdate(update);
        setPhase("available");
      } else {
        setPendingUpdate(null);
        setPhase("upToDate");
      }
    } catch (err) {
      setPhase("error");
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstall = async () => {
    if (!pendingUpdate) return;
    setPhase("downloading");
    setErrorMsg(null);
    setProgress(0);
    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          setProgress(totalBytes > 0 ? 0 : null);
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            setProgress(Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)));
          }
        } else if (event.event === "Finished") {
          setProgress(100);
        }
      });
      setPhase("ready");
      await relaunch();
    } catch (err) {
      setPhase("error");
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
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
          {phase === "available" && pendingUpdate ? (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              onClick={() => void handleInstall()}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Download size={13} />
              <span>{t("settings.installUpdate", { version: pendingUpdate.version })}</span>
            </button>
          ) : phase === "ready" ? (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              onClick={() => void relaunch()}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <RotateCw size={13} />
              <span>{t("settings.relaunchNow")}</span>
            </button>
          ) : (
            <button
              type="button"
              className="hm-btn"
              disabled={phase === "checking" || phase === "downloading"}
              onClick={() => void handleCheck()}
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

      {phase === "available" && pendingUpdate?.body && (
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
