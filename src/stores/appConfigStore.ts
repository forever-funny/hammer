import { create } from "zustand";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "@/ipc/client";
import type { AppSettings, GitEnv } from "@/ipc/types";
import { applyDocumentTheme, applyDocumentUiFontSize } from "@/theme/themeUtils";
import { useNotifications } from "./notifications";

const GIT_DOWNLOAD_URL = "https://git-scm.com/download/win";

interface AppConfigState {
  settings: AppSettings | null;
  gitEnv: GitEnv | null;
  commitHistory: string[];
  statusMessage: string | null;
  missingGitNotifiedThisSession: boolean;
  tooOldGitNotifiedThisSession: boolean;

  setSettingsDirect: (settings: AppSettings) => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setGitEnv: (env: GitEnv, opts?: { notify?: boolean; onOpenSettings?: () => void }) => void;
  showMissingGitNotification: (onOpenSettings?: () => void) => void;
  loadCommitHistory: () => Promise<void>;
  setCommitHistory: (history: string[]) => void;
  flashStatus: (msg: string) => void;
}

let statusFlashTimer: ReturnType<typeof setTimeout> | null = null;

export const useAppConfigStore = create<AppConfigState>((set, get) => ({
  settings: null,
  gitEnv: null,
  commitHistory: [],
  statusMessage: null,
  missingGitNotifiedThisSession: false,
  tooOldGitNotifiedThisSession: false,

  setSettingsDirect: (settings) => {
    applyDocumentTheme(settings.theme);
    applyDocumentUiFontSize(settings.uiFontSize);
    set({ settings });
  },

  updateSettings: async (patch) => {
    const cur = get().settings;
    if (!cur) return;
    const next = { ...cur, ...patch };
    const saved = await api.settingsUpdate(next);
    applyDocumentTheme(saved.theme);
    applyDocumentUiFontSize(saved.uiFontSize);
    set({ settings: saved });
  },

  showMissingGitNotification: (onOpenSettings) => {
    useNotifications.getState().push(
      "warning",
      "未检测到 Git，Git 相关功能不可用",
      undefined,
      {
        dedupKey: "git-missing",
        persistent: true,
        actions: [
          {
            label: "下载 Git",
            primary: true,
            onClick: () => {
              void openUrl(GIT_DOWNLOAD_URL);
            },
          },
          {
            label: "指定 git 路径…",
            onClick: async () => {
              const picked = await api.gitenvPickPath();
              if (picked) {
                get().setGitEnv(picked, { notify: false });
              } else if (onOpenSettings) {
                onOpenSettings();
              }
            },
          },
          {
            label: "不再提示",
            onClick: async () => {
              await get().updateSettings({ showGitMissingNotice: false });
            },
          },
        ],
      },
    );
  },

  setGitEnv: (env, opts) => {
    const prev = get().gitEnv;
    set({ gitEnv: env });

    if (!env.checked) return;

    // Dismiss missing notice if Git became available
    if (env.available) {
      useNotifications.getState().dismiss("ntf-key-git-missing");
      if (prev && prev.checked && !prev.available) {
        useNotifications
          .getState()
          .push("success", `已检测到 Git ${env.version ?? ""}`.trim());
      }
      if (env.tooOld && !get().tooOldGitNotifiedThisSession && opts?.notify !== false) {
        set({ tooOldGitNotifiedThisSession: true });
        useNotifications.getState().push(
          "warning",
          `Git 版本过低（当前 ${env.version ?? "未知"}，需要 2.26 及以上），部分功能可能失败`,
          undefined,
          {
            dedupKey: "git-too-old",
            persistent: true,
            actions: [
              {
                label: "下载新版",
                primary: true,
                onClick: () => {
                  void openUrl(GIT_DOWNLOAD_URL);
                },
              },
            ],
          },
        );
      }
      return;
    }

    // Git unavailable: show non-blocking notice once if user didn't mute it (F-ENV-03)
    const showNotice = get().settings?.showGitMissingNotice ?? true;
    if (showNotice && !get().missingGitNotifiedThisSession && opts?.notify !== false) {
      set({ missingGitNotifiedThisSession: true });
      get().showMissingGitNotification(opts?.onOpenSettings);
    }
  },

  loadCommitHistory: async () => {
    try {
      const list = await api.gitCommitMessages();
      set({ commitHistory: list });
    } catch {
      // ignore
    }
  },

  setCommitHistory: (commitHistory) => set({ commitHistory }),

  flashStatus: (msg) => {
    if (statusFlashTimer) clearTimeout(statusFlashTimer);
    set({ statusMessage: msg });
    statusFlashTimer = setTimeout(() => {
      set({ statusMessage: null });
    }, 3000);
  },
}));
