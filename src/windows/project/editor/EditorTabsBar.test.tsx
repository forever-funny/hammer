import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@/i18n";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useDirtyRegistry } from "@/stores/dirtyRegistry";
import {
  makeLooseTabKey,
  makeProjectTabKey,
  useGlobalTabsStore,
} from "@/stores/globalTabsStore";
import { useLooseFileStore } from "@/stores/looseFileStore";
import {
  clearAllProjectStores,
  getOrCreateProjectStore,
} from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { EditorTabsBar } from "./EditorTabsBar";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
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

function makeFileContent(relPath: string, text = "hello", absPath = "C:/demo/file.txt") {
  return {
    relPath,
    kind: "text" as const,
    text,
    encoding: "UTF-8",
    hasBom: false,
    eol: "LF",
    size: text.length,
    mtimeMs: 1000,
    readonly: false,
    mime: null,
    isSvg: false,
    absPath,
  };
}

describe("Unified EditorTabsBar (projects + loose/temp files)", () => {
  afterEach(() => {
    clearAllProjectStores();
    window.localStorage.clear();
  });

  beforeEach(() => {
    clearAllProjectStores();
    window.localStorage.clear();
    useLooseFileStore.setState({ sessions: {}, externalConflict: null });
    useDirtyRegistry.setState({
      dirtyProjects: new Set(),
      dirtyFiles: new Set(),
    });
    useAppConfigStore.setState({
      gitEnv: {
        available: true,
        path: "git",
        version: "2.48.0",
        tooOld: false,
        checked: true,
      },
    });

    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "fs_read_file") {
        const rel = String(args?.relPath ?? "");
        return Promise.resolve(makeFileContent(rel, `content:${rel}`));
      }
      if (cmd === "loose_ui_load") return Promise.resolve({});
      if (cmd === "fs_draft_load") return Promise.resolve(null);
      if (cmd === "project_ui_load") return Promise.resolve({});
      if (cmd === "project_info") {
        const pid = String(args?.projectId ?? "p1");
        return Promise.resolve({
          id: pid,
          root: `C:/demo/${pid}`,
          name: pid,
          kind: "folder",
          repoRoot: null,
          repoName: null,
          viewPrefix: "",
          modules: [],
        });
      }
      return Promise.resolve(undefined);
    });

    const storeP1 = getOrCreateProjectStore("p1");
    storeP1.setState({
      initialized: true,
      projectInfo: {
        id: "p1",
        root: "C:/demo/p1",
        name: "demo-app",
        kind: "folder",
        repoRoot: null,
        repoName: null,
        viewPrefix: "",
        modules: [],
      },
    });

    useWorkspaceStore.setState({
      workspace: {
        version: 1,
        projects: [
          {
            id: "p1",
            path: "C:/demo/p1",
            name: "demo-app",
            kind: "folder",
            missing: false,
            loaded: true,
          },
        ],
        files: [
          {
            id: "temp-1",
            path: "",
            name: "unknown-001",
            missing: false,
            temporary: true,
          },
          {
            id: "f-notes",
            path: "C:/demo/notes/Daily-Notes.txt",
            name: "Daily-Notes.txt",
            missing: false,
          },
        ],
        active: { project: "p1" },
        sidebarWidth: 280,
        projectsCollapsed: false,
        filesCollapsed: false,
        filesFirst: false,
      },
      expandedProjectId: "p1",
    });
  });

  it("keeps project tabs visible when switching to loose/temporary files and supports multiple open loose tabs with close buttons", async () => {
    const storeP1 = getOrCreateProjectStore("p1");
    await storeP1.getState().openFile("src/Alpha.java");
    await storeP1.getState().openFile("src/Beta.java");

    await useWorkspaceStore.getState().activateEntry({ file: "temp-1" });
    await useWorkspaceStore.getState().activateEntry({ file: "f-notes" });

    const { rerender } = render(<EditorTabsBar activeProjectStore={null} />);

    const alphaKey = makeProjectTabKey("p1", "file:src/Alpha.java");
    const betaKey = makeProjectTabKey("p1", "file:src/Beta.java");
    const tempKey = makeLooseTabKey("temp-1");
    const notesKey = makeLooseTabKey("f-notes");

    // All 4 tabs (2 project + 2 loose/temp) are shown together in the unified bar
    expect(screen.getByTestId(`editor-tab-${alphaKey}`)).toBeInTheDocument();
    expect(screen.getByTestId(`editor-tab-${betaKey}`)).toBeInTheDocument();
    expect(screen.getByTestId(`editor-tab-${tempKey}`)).toBeInTheDocument();
    expect(screen.getByTestId(`editor-tab-${notesKey}`)).toBeInTheDocument();
    expect(screen.getByTestId(`editor-tab-${notesKey}`)).toHaveAttribute("data-active", "true");

    // Every loose/temp tab has a close (×) button
    expect(screen.getByTestId(`editor-tab-close-${tempKey}`)).toBeInTheDocument();
    expect(screen.getByTestId(`editor-tab-close-${notesKey}`)).toBeInTheDocument();

    // Clicking a project tab activates that project and tab without losing loose tabs
    fireEvent.click(screen.getByTestId(`editor-tab-${alphaKey}`));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().workspace.active).toEqual({ project: "p1" });
      expect(storeP1.getState().activeTabId).toBe("file:src/Alpha.java");
    });

    rerender(<EditorTabsBar activeProjectStore={storeP1} />);
    expect(screen.getByTestId(`editor-tab-${alphaKey}`)).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId(`editor-tab-${tempKey}`)).toBeInTheDocument();
    expect(screen.getByTestId(`editor-tab-${notesKey}`)).toBeInTheDocument();
  });

  it("closes active loose file tab via × button, switches to adjacent project tab, and keeps the file in sidebar", async () => {
    const storeP1 = getOrCreateProjectStore("p1");
    await storeP1.getState().openFile("src/Alpha.java");
    await useWorkspaceStore.getState().activateEntry({ file: "temp-1" });

    render(<EditorTabsBar activeProjectStore={null} />);

    const alphaKey = makeProjectTabKey("p1", "file:src/Alpha.java");
    const tempKey = makeLooseTabKey("temp-1");

    fireEvent.click(screen.getByTestId(`editor-tab-close-${tempKey}`));

    await waitFor(() => {
      expect(useGlobalTabsStore.getState().tabs.map((t) => t.key)).toEqual([alphaKey]);
      expect(useWorkspaceStore.getState().workspace.active).toEqual({ project: "p1" });
      // Sidebar Files list still retains temp-1
      expect(
        useWorkspaceStore.getState().workspace.files.some((f) => f.id === "temp-1"),
      ).toBe(true);
    });
  });

  it("clears active entry when closing the last remaining loose file tab", async () => {
    await useWorkspaceStore.getState().activateEntry({ file: "temp-1" });
    render(<EditorTabsBar activeProjectStore={null} />);

    const tempKey = makeLooseTabKey("temp-1");
    fireEvent.click(screen.getByTestId(`editor-tab-close-${tempKey}`));

    await waitFor(() => {
      expect(useGlobalTabsStore.getState().tabs).toEqual([]);
      expect(useWorkspaceStore.getState().workspace.active).toBeNull();
    });
  });

  it("shows disambiguation hint only when open tabs share the same filename", async () => {
    useWorkspaceStore.setState((s) => ({
      workspace: {
        ...s.workspace,
        files: [
          ...s.workspace.files,
          {
            id: "f-readme",
            path: "C:/demo/docs/README.md",
            name: "README.md",
            missing: false,
          },
        ],
      },
    }));

    const storeP1 = getOrCreateProjectStore("p1");
    await storeP1.getState().openFile("README.md");
    await storeP1.getState().openFile("src/Unique.java");
    await useWorkspaceStore.getState().activateEntry({ file: "f-readme" });

    render(<EditorTabsBar activeProjectStore={null} />);

    const projReadmeKey = makeProjectTabKey("p1", "file:README.md");
    const uniqueKey = makeProjectTabKey("p1", "file:src/Unique.java");
    const looseReadmeKey = makeLooseTabKey("f-readme");

    expect(screen.getByTestId(`editor-tab-${projReadmeKey}`).textContent).toContain("demo-app");
    expect(screen.getByTestId(`editor-tab-${looseReadmeKey}`).textContent).toContain("docs");
    expect(screen.getByTestId(`editor-tab-${uniqueKey}`).textContent).toBe("Unique.java");
  });
});
