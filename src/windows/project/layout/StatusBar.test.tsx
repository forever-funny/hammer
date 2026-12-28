import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/i18n";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { useNotifications } from "@/stores/notifications";
import { clearAllProjectStores } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { StatusBar } from "./StatusBar";

const mockInvoke = vi.fn();
const mockWriteText = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (...args: unknown[]) => mockWriteText(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/windows/project/editor/monacoModels", () => ({
  buildProjectModelUri: (pid: string, rel: string) => ({
    toString: () => `hammer://project/${pid}/${rel}`,
  }),
  buildLooseModelUri: (fid: string, name: string) => ({
    toString: () => `hammer://loose/${fid}/${name}`,
  }),
  disposeModelByUri: vi.fn(),
  disposeProjectModels: vi.fn(),
  disposeLooseModel: vi.fn(),
}));

describe("StatusBar component", () => {
  beforeEach(() => {
    clearAllProjectStores();
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    mockWriteText.mockReset();
    mockWriteText.mockResolvedValue(undefined);

    useAppConfigStore.setState({
      gitEnv: {
        available: true,
        path: "git",
        version: "2.48.0",
        tooOld: false,
        checked: true,
      },
      statusMessage: null,
    });
    useLooseFileStore.setState({ sessions: {}, externalConflict: null });
    useNotifications.setState({ items: [], historyOpen: false });
    useWorkspaceStore.setState({
      workspace: {
        version: 1,
        projects: [],
        files: [],
        active: null,
        sidebarWidth: 280,
        projectsCollapsed: false,
        filesCollapsed: false,
      },
    });
  });

  it("hides disk path in StatusBar for Notepad++-style temporary files while keeping text controls", () => {
    useWorkspaceStore.setState((s) => ({
      workspace: {
        ...s.workspace,
        files: [
          { id: "temp-1", path: "", name: "未命名 1", missing: false, temporary: true },
        ],
        active: { file: "temp-1" },
      },
    }));
    useLooseFileStore.setState({
      sessions: {
        "temp-1": {
          fileId: "temp-1",
          name: "未命名 1",
          path: "",
          temporary: true,
          content: {
            relPath: "",
            kind: "text",
            text: "",
            encoding: "UTF-8",
            hasBom: false,
            eol: "LF",
            size: 0,
            mtimeMs: 0,
            readonly: false,
            mime: null,
            isSvg: false,
            absPath: "",
          },
          loading: false,
          currentText: "draft",
          savedText: "",
          encoding: "UTF-8",
          hasBom: false,
          eol: "LF",
          mtimeMs: 0,
          markdownMode: "source",
          svgAsSource: false,
          deletedExternally: false,
          bannerDismissed: false,
          cursorLine: 2,
          cursorCol: 5,
          scrollTop: 0,
        },
      },
    });

    render(<StatusBar activeProjectStore={null} />);
    expect(screen.queryByTestId("statusbar-file-path")).not.toBeInTheDocument();
    expect(screen.queryByTestId("statusbar-copy-path")).not.toBeInTheDocument();
    expect(screen.getByText("UTF-8")).toBeInTheDocument();
    expect(screen.getByText("LF")).toBeInTheDocument();
  });
});
