import { create } from "zustand";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { useNotifications } from "./notifications";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

interface AppUpdateState {
  currentVersion: string;
  phase: UpdatePhase;
  pendingUpdate: Update | null;
  downloaded: boolean;
  progress: number | null;
  errorMsg: string | null;
  autoCheckStarted: boolean;

  loadCurrentVersion: () => Promise<void>;
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installAndRelaunch: (beforeExit?: () => Promise<void>) => Promise<void>;
}

export const useAppUpdateStore = create<AppUpdateState>((set, get) => ({
  currentVersion: "—",
  phase: "idle",
  pendingUpdate: null,
  downloaded: false,
  progress: null,
  errorMsg: null,
  autoCheckStarted: false,

  loadCurrentVersion: async () => {
    try {
      const version = await getVersion();
      set({ currentVersion: version });
    } catch {
      // ignore
    }
  },

  checkForUpdates: async (opts) => {
    const silent = Boolean(opts?.silent);
    const state = get();
    if (silent && state.autoCheckStarted) return;
    if (
      state.phase === "checking" ||
      state.phase === "downloading" ||
      state.phase === "installing"
    ) {
      return;
    }
    if (silent && (state.phase === "available" || state.phase === "ready")) {
      return;
    }

    set({
      autoCheckStarted: silent ? true : state.autoCheckStarted,
      phase: silent ? state.phase : "checking",
      errorMsg: silent ? state.errorMsg : null,
      progress: silent ? state.progress : null,
    });

    try {
      const update = await check();
      const prev = get().pendingUpdate;
      const prevDownloaded = get().downloaded;

      if (update) {
        if (prev && prev.version === update.version && prevDownloaded) {
          void update.close().catch(() => {});
          set({ phase: "ready", errorMsg: null });
          return;
        }
        if (prev && prev !== update) {
          void prev.close().catch(() => {});
        }
        set({
          pendingUpdate: update,
          downloaded: false,
          phase: "available",
          progress: null,
          errorMsg: null,
        });
      } else {
        if (prev) {
          void prev.close().catch(() => {});
        }
        set({
          pendingUpdate: null,
          downloaded: false,
          progress: null,
          errorMsg: null,
          phase: silent ? "idle" : "upToDate",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (silent) {
        console.warn("Silent update check failed:", msg);
        return;
      }
      set({ phase: "error", errorMsg: msg });
    }
  },

  downloadUpdate: async () => {
    const { pendingUpdate, phase, downloaded } = get();
    if (!pendingUpdate) return;
    if (phase === "downloading" || phase === "installing") return;
    if (downloaded && phase === "ready") return;

    set({ phase: "downloading", errorMsg: null, progress: 0 });
    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await pendingUpdate.download((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          set({ progress: totalBytes > 0 ? 0 : null });
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            set({
              progress: Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)),
            });
          }
        } else if (event.event === "Finished") {
          set({ progress: 100 });
        }
      });
      set({ downloaded: true, progress: 100, phase: "ready", errorMsg: null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ phase: "error", errorMsg: msg, progress: null });
      useNotifications.getState().push("error", `下载更新失败：${msg}`);
    }
  },

  installAndRelaunch: async (beforeExit) => {
    const { pendingUpdate, downloaded, phase } = get();
    if (!pendingUpdate || !downloaded) return;
    if (phase === "installing" || phase === "downloading") return;

    set({ phase: "installing", errorMsg: null });
    try {
      if (beforeExit) {
        await beforeExit().catch(() => {});
      }
      await pendingUpdate.install({ restartAfterInstall: true });
      await relaunch();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ phase: "error", errorMsg: msg });
      useNotifications.getState().push("error", `更新失败：${msg}`);
    }
  },
}));
