import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import "@/i18n";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { useNotifications } from "@/stores/notifications";
import { clearAllProjectStores, getOrCreateProjectStore } from "@/stores/projectStoreFactory";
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
        filesFirst: false,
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

  it("renders indeterminate and determinate progress in StatusBar for active checkout task", () => {
    useWorkspaceStore.setState((s) => ({
      workspace: {
        ...s.workspace,
        projects: [
          {
            id: "p1",
            path: "C:\\demo\\repo",
            name: "repo",
            kind: "git" as const,
            missing: false,
            loaded: true,
          },
        ],
        active: { project: "p1" },
      },
    }));
    const store = getOrCreateProjectStore("p1");
    store.setState({
      projectInfo: {
        id: "p1",
        root: "C:\\demo\\repo",
        name: "repo",
        kind: "git",
        repoRoot: "C:\\demo\\repo",
        repoName: "repo",
        viewPrefix: "",
        modules: [],
      },
      activeTask: {
        taskId: "t1",
        action: "checkout",
        label: "切换分支 release-4.0.0.5",
        progress: null,
      },
    });

    const { rerender } = render(<StatusBar activeProjectStore={store} />);
    expect(screen.getByTestId("statusbar-active-task")).toBeInTheDocument();
    expect(screen.getByTestId("statusbar-progress-indeterminate")).toBeInTheDocument();
    expect(screen.getByTestId("statusbar-task-label")).toHaveTextContent(
      "正在执行：切换分支 release-4.0.0.5…",
    );

    act(() => {
      store.getState().updateTaskProgress({
        projectId: "p1",
        taskId: "t1",
        phase: "Updating files",
        percent: 42,
        line: "Updating files: 42% (20624/49107)",
      });
    });
    rerender(<StatusBar activeProjectStore={store} />);
    expect(screen.getByTestId("statusbar-progress-fill")).toHaveStyle({ width: "42%" });
    expect(screen.getByTestId("statusbar-progress-percent")).toHaveTextContent("42%");
    expect(screen.getByTestId("statusbar-task-label")).toHaveTextContent(
      "Updating files: 42% (20624/49107)",
    );
  });
});
