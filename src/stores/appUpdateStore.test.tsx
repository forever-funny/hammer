import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";
import "@/i18n";
import { useAppUpdateStore } from "./appUpdateStore";
import { TitleBar } from "@/windows/project/layout/TitleBar";

const mockCheck = vi.fn();
const mockRelaunch = vi.fn();
const mockGetVersion = vi.fn();

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: (...args: unknown[]) => mockGetVersion(...args),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: (...args: unknown[]) => mockCheck(...args),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: (...args: unknown[]) => mockRelaunch(...args),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: vi.fn().mockResolvedValue(false),
    onResized: vi.fn().mockResolvedValue(() => {}),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    minimize: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

function makeFakeUpdate(version: string) {
  let downloadImpl: (onEvent?: (ev: DownloadEvent) => void) => Promise<void> =
    async (onEvent) => {
      onEvent?.({ event: "Started", data: { contentLength: 100 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 50 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 50 } });
      onEvent?.({ event: "Finished" });
    };

  const download = vi.fn((onEvent?: (ev: DownloadEvent) => void) =>
    downloadImpl(onEvent),
  );
  const install = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);

  const update = {
    version,
    currentVersion: "0.1.0",
    body: "Bug fixes",
    download,
    install,
    close,
  } as unknown as Update;

  return {
    update,
    download,
    install,
    close,
    setDownloadImpl: (fn: typeof downloadImpl) => {
      downloadImpl = fn;
    },
  };
}

describe("appUpdateStore & TitleBar update flow", () => {
  beforeEach(() => {
    mockCheck.mockReset();
    mockRelaunch.mockReset();
    mockGetVersion.mockReset();
    mockGetVersion.mockResolvedValue("0.1.0");
    useAppUpdateStore.setState({
      currentVersion: "—",
      phase: "idle",
      pendingUpdate: null,
      downloaded: false,
      progress: null,
      errorMsg: null,
      autoCheckStarted: false,
    });
  });

  it("checks silently once on startup and transitions quietly to idle on error", async () => {
    mockCheck.mockRejectedValueOnce(new Error("offline"));

    await useAppUpdateStore.getState().checkForUpdates({ silent: true });
    expect(useAppUpdateStore.getState().phase).toBe("idle");
    expect(useAppUpdateStore.getState().errorMsg).toBeNull();
    expect(mockCheck).toHaveBeenCalledTimes(1);

    // Calling silent check again does not re-hit the updater endpoint
    await useAppUpdateStore.getState().checkForUpdates({ silent: true });
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });

  it("downloads then installs and relaunches via TitleBar button without theme toggle", async () => {
    const fake = makeFakeUpdate("0.2.0");
    mockCheck.mockResolvedValueOnce(fake.update);

    render(<TitleBar activeProjectStore={null} />);

    // Theme toggle button should be removed from TitleBar
    expect(screen.queryByTitle("切换为黑色主题")).not.toBeInTheDocument();
    expect(screen.queryByTitle("切换为白色主题")).not.toBeInTheDocument();
    expect(screen.queryByTestId("topbar-update-btn")).not.toBeInTheDocument();

    // Auto-check finds update -> blue update button appears
    await useAppUpdateStore.getState().checkForUpdates({ silent: true });
    const btn = await screen.findByTestId("topbar-update-btn");
    expect(btn).toHaveClass("hm-btn-primary");
    expect(btn).toHaveTextContent("有新版本");

    // First click downloads the package (does not install/relaunch yet)
    fireEvent.click(btn);
    await waitFor(() => {
      expect(fake.download).toHaveBeenCalledTimes(1);
      expect(useAppUpdateStore.getState().phase).toBe("ready");
    });
    expect(fake.install).not.toHaveBeenCalled();
    expect(mockRelaunch).not.toHaveBeenCalled();
    expect(screen.getByTestId("topbar-update-btn")).toHaveTextContent("现在更新");

    // Second click installs and relaunches
    fireEvent.click(screen.getByTestId("topbar-update-btn"));
    await waitFor(() => {
      expect(fake.install).toHaveBeenCalledWith({ restartAfterInstall: true });
      expect(mockRelaunch).toHaveBeenCalledTimes(1);
    });
  });

  it("flushes pending edits before installing update", async () => {
    const fake = makeFakeUpdate("0.3.0");
    mockCheck.mockResolvedValueOnce(fake.update);
    const order: string[] = [];
    const beforeExit = vi.fn(async () => {
      order.push("flush");
    });
    fake.install.mockImplementation(async () => {
      order.push("install");
    });

    await useAppUpdateStore.getState().checkForUpdates({ silent: true });
    await useAppUpdateStore.getState().downloadUpdate();
    await useAppUpdateStore.getState().installAndRelaunch(beforeExit);

    expect(order).toEqual(["flush", "install"]);
  });
});
