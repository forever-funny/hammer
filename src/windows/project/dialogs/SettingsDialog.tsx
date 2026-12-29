import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AlertTriangle, CheckCircle2, FolderOpen, RefreshCw, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { AppSettings } from "@/ipc/types";
import {
  DEFAULT_UI_FONT_SIZE,
  MAX_UI_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  normalizeTheme,
  normalizeUiFontSize,
} from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { useNotifications } from "@/stores/notifications";
import { AppUpdateSection } from "@/components/AppUpdateSection";

export const SettingsDialog: React.FC = () => {
  const { t } = useTranslation();
  const open = useWorkspaceStore((s) => s.settingsOpen);
  const setOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const settings = useAppConfigStore((s) => s.settings);
  const updateSettings = useAppConfigStore((s) => s.updateSettings);
  const gitEnv = useAppConfigStore((s) => s.gitEnv);
  const setGitEnv = useAppConfigStore((s) => s.setGitEnv);

  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [redetecting, setRedetecting] = useState(false);

  useEffect(() => {
    if (open && settings) {
      setDraft({
        ...settings,
        theme: normalizeTheme(settings.theme),
        uiFontSize: normalizeUiFontSize(settings.uiFontSize),
      });
    }
  }, [open, settings]);

  if (!open || !draft) return null;

  const handleSave = async () => {
    await updateSettings({
      ...draft,
      uiFontSize: normalizeUiFontSize(draft.uiFontSize),
    });
    setOpen(false);
  };

  const handleRedetect = async () => {
    setRedetecting(true);
    try {
      const env = await api.gitenvSetPath(draft.gitPath);
      setGitEnv(env, { notify: false });
      useNotifications.getState().push(
        env.available ? "success" : "warning",
        env.available
          ? `已检测到 Git ${env.version ?? ""}`.trim()
          : t("settings.gitNotDetected"),
      );
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    } finally {
      setRedetecting(false);
    }
  };

  const handleBrowseGit = async () => {
    try {
      const pickedEnv = await api.gitenvPickPath();
      if (pickedEnv) {
        setGitEnv(pickedEnv, { notify: false });
        const latestSettings = await api.settingsGet();
        setDraft((d) => (d ? { ...d, gitPath: latestSettings.gitPath } : d));
      }
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  return (
    <div className="hm-modal-backdrop" onClick={() => setOpen(false)}>
      <div className="hm-modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="hm-modal-header">
          <span>{t("settings.title")}</span>
          <button type="button" className="hm-icon-btn" onClick={() => setOpen(false)}>
            <X size={15} />
          </button>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.theme")}</label>
            <select
              className="hm-select"
              style={{ height: 28 }}
              value={normalizeTheme(draft.theme)}
              onChange={(e) => setDraft({ ...draft, theme: e.target.value })}
            >
              <option value="light">{t("settings.themeLight")}</option>
              <option value="dark">{t("settings.themeDark")}</option>
            </select>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={draft.showUnformattedBanner}
              onChange={(e) => setDraft({ ...draft, showUnformattedBanner: e.target.checked })}
              style={{ accentColor: "var(--accent)" }}
            />
            <span>{t("settings.showFormatBanner")}</span>
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={draft.wordWrap}
              onChange={(e) => setDraft({ ...draft, wordWrap: e.target.checked })}
              style={{ accentColor: "var(--accent)" }}
            />
            <span>{t("settings.wordWrap")}</span>
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={Boolean(draft.highlightAmbiguousCharacters)}
                onChange={(e) =>
                  setDraft({ ...draft, highlightAmbiguousCharacters: e.target.checked })
                }
                style={{ accentColor: "var(--accent)" }}
              />
              <span>{t("settings.highlightAmbiguousCharacters")}</span>
            </label>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)", paddingLeft: 22, lineHeight: 1.45 }}>
              {t("settings.highlightAmbiguousCharactersDesc")}
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 12,
              alignItems: "end",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {t("settings.uiFontSize")}
              </label>
              <input
                type="number"
                className="hm-input"
                style={{ width: "100%" }}
                min={MIN_UI_FONT_SIZE}
                max={MAX_UI_FONT_SIZE}
                value={draft.uiFontSize ?? DEFAULT_UI_FONT_SIZE}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    uiFontSize: Number(e.target.value) || DEFAULT_UI_FONT_SIZE,
                  })
                }
              />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.fontSize")}</label>
              <input
                type="number"
                className="hm-input"
                style={{ width: "100%" }}
                min={10}
                max={24}
                value={draft.fontSize}
                onChange={(e) => setDraft({ ...draft, fontSize: Number(e.target.value) || 15 })}
              />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.tabSize")}</label>
              <input
                type="number"
                className="hm-input"
                style={{ width: "100%" }}
                min={2}
                max={8}
                value={draft.tabSize}
                onChange={(e) => setDraft({ ...draft, tabSize: Number(e.target.value) || 4 })}
              />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {t("settings.maxLoadedProjects")}
              </label>
              <input
                type="number"
                className="hm-input"
                style={{ width: "100%" }}
                min={1}
                max={20}
                value={draft.maxLoadedProjects ?? 4}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    maxLoadedProjects: Math.max(1, Math.min(20, Number(e.target.value) || 4)),
                  })
                }
              />
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 12,
              alignItems: "end",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.updateMethod")}</label>
              <select
                className="hm-select"
                style={{ height: 28, width: "100%" }}
                value={draft.updateMethod}
                onChange={(e) => setDraft({ ...draft, updateMethod: e.target.value })}
              >
                <option value="merge">{t("remote.strategyMerge")}</option>
                <option value="rebase">{t("remote.strategyRebase")}</option>
              </select>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0 }}>
              <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("m4.autoFetchMinutes")}</label>
              <input
                type="number"
                className="hm-input"
                style={{ width: "100%" }}
                min={0}
                max={120}
                value={draft.autoFetchMinutes ?? 0}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    autoFetchMinutes: Math.max(0, Math.min(120, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>
          </div>

          {/* Git Environment Section (F-ENV-06) */}
          <div
            className="hm-inner-card"
            style={{
              padding: 12,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-bright)" }}>
                {t("settings.gitEnvTitle")}
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="hm-btn"
                  style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                  disabled={redetecting}
                  onClick={() => void handleRedetect()}
                >
                  <RefreshCw size={11} />
                  {t("settings.gitRedetect")}
                </button>
                {(!gitEnv?.available || gitEnv.tooOld) && (
                  <button
                    type="button"
                    className="hm-btn hm-btn-primary"
                    style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                    onClick={() => void openUrl("https://git-scm.com/download/win")}
                  >
                    {t("settings.gitDownload")}
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              {gitEnv?.available ? (
                gitEnv.tooOld ? (
                  <>
                    <AlertTriangle size={14} color="var(--warning)" />
                    <span style={{ color: "var(--warning-text)" }}>
                      {t("settings.gitTooOld", { version: gitEnv.version ?? "" })}
                    </span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={14} color="var(--success)" />
                    <span style={{ color: "var(--text-bright)" }}>
                      {t("settings.gitDetected", { version: gitEnv.version ?? "" })}
                    </span>
                  </>
                )
              ) : (
                <>
                  <AlertTriangle size={14} color="var(--warning)" />
                  <span style={{ color: "var(--text-secondary)" }}>
                    {t("settings.gitNotDetected")}
                  </span>
                </>
              )}
            </div>

            {gitEnv?.path && (
              <div
                style={{
                  fontSize: 11,
                  fontFamily: "var(--font-mono)",
                  color: "var(--text-muted)",
                  wordBreak: "break-all",
                  userSelect: "text",
                }}
              >
                {gitEnv.path}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                {t("settings.gitPath")}
              </label>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="hm-input"
                  style={{ flex: 1 }}
                  placeholder="自动检测（可指定 git.exe 绝对路径）"
                  value={draft.gitPath ?? ""}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      gitPath: e.target.value.trim() ? e.target.value : null,
                    })
                  }
                />
                <button
                  type="button"
                  className="hm-btn"
                  onClick={() => void handleBrowseGit()}
                >
                  <FolderOpen size={13} />
                  {t("common.browse")}
                </button>
              </div>
            </div>
          </div>

          <AppUpdateSection />
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            onClick={() => void handleSave()}
          >
            {t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
};
