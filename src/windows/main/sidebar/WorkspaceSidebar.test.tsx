import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@/i18n";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { clearAllProjectStores, getOrCreateProjectStore } from "@/stores/projectStoreFactory";
import { TitleBar } from "@/windows/project/layout/TitleBar";
import { WorkspaceSidebar } from "./WorkspaceSidebar";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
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

describe("WorkspaceSidebar accordion and loose files", () => {
  afterEach(() => {
    clearAllProjectStores();
  });

  beforeEach(() => {
    clearAllProjectStores();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "fs_list_dir") return Promise.resolve([]);
      if (cmd === "project_info") {
        return Promise.resolve({
          id: "p2",
          root: "D:/work/notes",
          name: "notes",
          kind: "folder",
          repoRoot: null,
          repoName: null,
          viewPrefix: "",
          modules: [],
        });
      }
      if (cmd === "project_ui_load") return Promise.resolve({ alwaysSelectOpenFile: false });
      return Promise.resolve(undefined);
    });

    useAppConfigStore.setState({
      gitEnv: { available: true, path: "git", version: "2.55.0", tooOld: false, checked: true },
    });

    const store1 = getOrCreateProjectStore("p1");
    store1.setState({
      initialized: true,
      projectInfo: {
        id: "p1",
        root: "D:/github/hammer",
        name: "hammer",
        kind: "git",
        repoRoot: "D:/github/hammer",
        repoName: "hammer",
        viewPrefix: "",
        modules: [],
      },
      status: {
        isGitRepo: true,
        branch: "main",
        headOid: "abc123",
        upstream: "origin/main",
        ahead: 2,
        behind: 1,
        isDetached: false,
        isUnborn: false,
        opState: "none",
        entries: [
          { path: "a.ts", origPath: null, status: "modified", indexCode: ".", worktreeCode: "M", isUntracked: false, isStaged: false },
          { path: "b.ts", origPath: null, status: "modified", indexCode: ".", worktreeCode: "M", isUntracked: false, isStaged: false },
          { path: "c.ts", origPath: null, status: "untracked", indexCode: "?", worktreeCode: "?", isUntracked: true, isStaged: false },
        ],
        dirStatuses: {},
      },
    });

    useWorkspaceStore.setState({
      workspace: {
        version: 1,
        projects: [
          {
            id: "p1",
            path: "D:/github/hammer",
            name: "hammer",
            kind: "git",
            missing: false,
            loaded: true,
            cachedBranch: "main",
            cachedAhead: 2,
            cachedBehind: 1,
            cachedChanges: 2,
          },
          {
            id: "p2",
            path: "D:/work/notes",
            name: "notes",
            kind: "folder",
            missing: false,
            loaded: false,
          },
        ],
        files: [
          {
            id: "f1",
            path: "D:/tmp/app.yaml",
            name: "app.yaml",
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

  it("hides Git metadata and file tree action strip in sidebar, renders loose files, and toggles accordion", () => {
    const store1 = getOrCreateProjectStore("p1");
    render(<WorkspaceSidebar activeProjectStore={store1} />);

    // Project rows omit right-side Git branch/ahead/behind/changes metadata
    expect(screen.getByText("hammer")).toBeInTheDocument();
    expect(screen.queryByText("main")).not.toBeInTheDocument();
    expect(screen.queryByText("↑2")).not.toBeInTheDocument();
    expect(screen.queryByText("↓1")).not.toBeInTheDocument();
    expect(screen.queryByText("•2")).not.toBeInTheDocument();
    expect(screen.getByText("notes")).toBeInTheDocument();

    // Compact tree header strip ("文件树" / "联动") is removed
    expect(screen.queryByText("文件树")).not.toBeInTheDocument();
    expect(screen.queryByText("联动")).not.toBeInTheDocument();

    // Loose file group shows standalone file without redundant directory path
    expect(screen.getByText("app.yaml")).toBeInTheDocument();
    expect(screen.queryByText("D:/tmp")).not.toBeInTheDocument();
    expect(screen.getByTestId("sidebar-file-f1")).toHaveAttribute("title", "D:/tmp/app.yaml");

    // Clicking active project row collapses its accordion tree without changing active project
    fireEvent.click(screen.getByTestId("sidebar-project-p1"));
    expect(useWorkspaceStore.getState().expandedProjectId).toBeNull();
    expect(useWorkspaceStore.getState().workspace.active).toEqual({ project: "p1" });

    // Clicking again re-expands it
    fireEvent.click(screen.getByTestId("sidebar-project-p1"));
    expect(useWorkspaceStore.getState().expandedProjectId).toBe("p1");
  });

  it("always auto-locates active tab in ProjectTree by expanding ancestor directories", async () => {
    const store1 = getOrCreateProjectStore("p1");
    store1.setState({
      tabs: [
        {
          kind: "file",
          id: "file:src/nested/demo.ts",
          relPath: "src/nested/demo.ts",
          title: "demo.ts",
          content: null,
          loading: false,
          currentText: "",
          savedText: "",
          encoding: "UTF-8",
          hasBom: false,
          eol: "LF",
          mtimeMs: 0,
          markdownMode: "source",
          svgAsSource: false,
          deletedExternally: false,
          bannerDismissed: false,
          cursorLine: 1,
          cursorCol: 1,
        },
      ],
      activeTabId: "file:src/nested/demo.ts",
    });

    render(<WorkspaceSidebar activeProjectStore={store1} />);

    await waitFor(() => {
      expect(store1.getState().expandedDirs.has("src")).toBe(true);
      expect(store1.getState().expandedDirs.has("src/nested")).toBe(true);
    });
  });

  it("shows ahead, behind, and tracked change count on topbar branch button", () => {
    const store1 = getOrCreateProjectStore("p1");
    render(<TitleBar activeProjectStore={store1} />);

    const branchBtn = document.querySelector('[data-branches-trigger="topbar"]');
    expect(branchBtn).not.toBeNull();
    expect(branchBtn?.textContent).toContain("main");
    expect(branchBtn?.textContent).toContain("↑2");
    expect(branchBtn?.textContent).toContain("↓1");
    expect(branchBtn?.textContent).toContain("•2");
  });

  it("ignores legacy alwaysSelectOpenFile: false from persisted ui.json on init", async () => {
    const store2 = getOrCreateProjectStore("p2");
    await store2.getState().init();
    expect(store2.getState().alwaysSelectOpenFile).toBe(true);
  });

  it("creates a Notepad++-style temporary file when clicking + next to Files group", async () => {
    const tempEntry = {
      id: "temp-abc123",
      path: "",
      name: "未命名 1",
      missing: false,
      temporary: true,
    };
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "fs_list_dir") return Promise.resolve([]);
      if (cmd === "workspace_create_temp_file") return Promise.resolve(tempEntry);
      if (cmd === "workspace_get") {
        const cur = useWorkspaceStore.getState().workspace;
        return Promise.resolve({
          ...cur,
          files: [...cur.files, tempEntry],
          active: { file: tempEntry.id },
        });
      }
      if (cmd === "loose_ui_load") return Promise.resolve({});
      if (cmd === "fs_read_file") {
        return Promise.resolve({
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
        });
      }
      if (cmd === "fs_draft_load") return Promise.resolve(null);
      return Promise.resolve(undefined);
    });

    const store1 = getOrCreateProjectStore("p1");
    render(<WorkspaceSidebar activeProjectStore={store1} />);

    fireEvent.click(screen.getByTestId("create-temp-file-btn"));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("workspace_create_temp_file");
      expect(screen.getByText("未命名 1")).toBeInTheDocument();
      expect(screen.getByText("临时文件")).toBeInTheDocument();
      expect(useWorkspaceStore.getState().workspace.active).toEqual({
        file: "temp-abc123",
      });
    });
  });

  it("toggles Cursor-style sidebar visibility and triggers Show History for selected file or folder from TitleBar", () => {
    const store1 = getOrCreateProjectStore("p1");
    useWorkspaceStore.setState({ leftPanel: "sidebar" });
    render(<TitleBar activeProjectStore={store1} />);

    // Cursor-style sidebar toggle
    const sidebarToggle = screen.getByTestId("toggle-sidebar-btn");
    expect(sidebarToggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(sidebarToggle);
    expect(useWorkspaceStore.getState().leftPanel).toBeNull();
    expect(sidebarToggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(sidebarToggle);
    expect(useWorkspaceStore.getState().leftPanel).toBe("sidebar");

    // Show History for selected folder
    store1.getState().setSelectedTreeNode({ relPath: "src/windows", isDir: true });
    const historyBtn = screen.getByTestId("topbar-show-history-btn");
    fireEvent.click(historyBtn);
    expect(store1.getState().bottomPanel).toBe("history");
    expect(store1.getState().historyTarget).toEqual({
      relPath: "src/windows",
      isDir: true,
    });

    // Show History for selected single file
    store1.getState().setSelectedTreeNode({ relPath: "src/main.tsx", isDir: false });
    fireEvent.click(historyBtn);
    expect(store1.getState().historyTarget).toEqual({
      relPath: "src/main.tsx",
      isDir: false,
    });
  });

  it("stacks sections in a unified scroll stream without nested clamps and persists dragged section order", async () => {
    const store1 = getOrCreateProjectStore("p1");
    useWorkspaceStore.setState({ expandedProjectId: "p1" });
    render(<WorkspaceSidebar activeProjectStore={store1} />);

    const scrollRoot = screen.getByTestId("workspace-sidebar-scroll");
    const projectsSec = screen.getByTestId("sidebar-section-projects");
    const filesSec = screen.getByTestId("sidebar-section-files");
    const treeContainer = screen.getByTestId("project-tree-container");

    // Outer sidebar owns the single vertical scrollbar; sections and expanded tree grow naturally
    expect(scrollRoot.style.overflowY).toBe("auto");
    expect(projectsSec.style.flex).toBe("0 0 auto");
    expect(projectsSec.style.overflow).toBe("");
    expect(filesSec.style.flex).toBe("0 0 auto");
    expect(filesSec.style.maxHeight).toBe("");
    expect(filesSec.style.overflow).toBe("");
    expect(treeContainer.style.flex).toBe("0 0 auto");
    expect(treeContainer.style.overflow).toBe("");

    // Expanded project row and section headers sit inside sticky wrappers
    expect(screen.getByTestId("sidebar-project-p1").parentElement).toHaveClass(
      "hm-sidebar-project-sticky",
    );
    expect(screen.getByTestId("sidebar-section-header-projects").parentElement).toHaveClass(
      "hm-sidebar-sec-sticky",
    );
    expect(screen.getByTestId("sidebar-section-header-files").parentElement).toHaveClass(
      "hm-sidebar-sec-sticky",
    );

    expect(
      Boolean(
        projectsSec.compareDocumentPosition(filesSec) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    // Mock bounding rects so dragging Files header above Projects midpoint swaps order
    vi.spyOn(projectsSec, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 200,
      height: 200,
      left: 0,
      right: 280,
      width: 280,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(filesSec, "getBoundingClientRect").mockReturnValue({
      top: 200,
      bottom: 320,
      height: 120,
      left: 0,
      right: 280,
      width: 280,
      x: 0,
      y: 200,
      toJSON: () => ({}),
    });

    const filesHeader = screen.getByTestId("sidebar-section-header-files");
    act(() => {
      filesHeader.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientY: 216 }),
      );
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientY: 40 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientY: 40 }));
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().workspace.filesFirst).toBe(true);
      expect(mockInvoke).toHaveBeenCalledWith("workspace_set_sidebar_ui", {
        sidebarWidth: null,
        projectsCollapsed: null,
        filesCollapsed: null,
        filesFirst: true,
      });
    });

    const projectsAfter = screen.getByTestId("sidebar-section-projects");
    const filesAfter = screen.getByTestId("sidebar-section-files");
    expect(
      Boolean(
        filesAfter.compareDocumentPosition(projectsAfter) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  it("shows parent directory hint for loose files only when filenames collide, preserving status labels", () => {
    const store1 = getOrCreateProjectStore("p1");
    useWorkspaceStore.setState((s) => ({
      workspace: {
        ...s.workspace,
        files: [
          { id: "f-unique", path: "D:/demo/notes/daily.txt", name: "daily.txt", missing: false },
          { id: "f-dup-1", path: "D:/demo/service-a/config.yaml", name: "config.yaml", missing: false },
          { id: "f-dup-2", path: "D:/demo/service-b/config.yaml", name: "config.yaml", missing: false },
          { id: "f-missing", path: "D:/demo/gone/lost.txt", name: "lost.txt", missing: true },
          { id: "f-temp", path: "", name: "未命名 1", missing: false, temporary: true },
        ],
      },
    }));

    render(<WorkspaceSidebar activeProjectStore={store1} />);

    // Unique file shows no directory path inline, but keeps full path on hover title
    const uniqueRow = screen.getByTestId("sidebar-file-f-unique");
    expect(uniqueRow.textContent).toBe("daily.txt");
    expect(uniqueRow).toHaveAttribute("title", "D:/demo/notes/daily.txt");

    // Duplicate filenames show only their immediate parent directory name
    const dupRow1 = screen.getByTestId("sidebar-file-f-dup-1");
    const dupRow2 = screen.getByTestId("sidebar-file-f-dup-2");
    expect(dupRow1.textContent).toContain("config.yaml");
    expect(dupRow1.textContent).toContain("service-a");
    expect(dupRow1.textContent).not.toContain("D:/demo/service-a");
    expect(dupRow2.textContent).toContain("config.yaml");
    expect(dupRow2.textContent).toContain("service-b");
    expect(dupRow2.textContent).not.toContain("D:/demo/service-b");

    // Missing and temporary files preserve their status labels
    expect(screen.getByTestId("sidebar-file-f-missing").textContent).toContain("路径不存在");
    expect(screen.getByTestId("sidebar-file-f-temp").textContent).toContain("临时文件");
  });

  it("shows collapse-all-dirs action on expanded project row when subdirectories are open", () => {
    const store1 = getOrCreateProjectStore("p1");
    render(<WorkspaceSidebar activeProjectStore={store1} />);

    // Hidden when no subdirectories are expanded
    expect(screen.queryByTestId("sidebar-collapse-all-dirs")).not.toBeInTheDocument();

    act(() => {
      store1.getState().setDirExpanded("src", true);
      store1.getState().setDirExpanded("src/nested", true);
    });

    const collapseBtn = screen.getByTestId("sidebar-collapse-all-dirs");
    fireEvent.click(collapseBtn);

    // Clears all expanded subdirectories without collapsing the active project itself
    expect(store1.getState().expandedDirs.size).toBe(0);
    expect(useWorkspaceStore.getState().expandedProjectId).toBe("p1");
    expect(screen.queryByTestId("sidebar-collapse-all-dirs")).not.toBeInTheDocument();
  });

  it("toggles section collapse on click while keeping drag-to-reorder from the toggle button without accidental collapse", async () => {
    const store1 = getOrCreateProjectStore("p1");
    render(<WorkspaceSidebar activeProjectStore={store1} />);

    const projectsToggle = screen.getByTestId("sidebar-section-toggle-projects");
    const filesToggle = screen.getByTestId("sidebar-section-toggle-files");

    expect(projectsToggle).toHaveAttribute("aria-expanded", "true");
    expect(filesToggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(projectsToggle);
    expect(useWorkspaceStore.getState().workspace.projectsCollapsed).toBe(true);
    expect(projectsToggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(projectsToggle);
    expect(useWorkspaceStore.getState().workspace.projectsCollapsed).toBe(false);
    expect(projectsToggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(filesToggle);
    expect(useWorkspaceStore.getState().workspace.filesCollapsed).toBe(true);
    fireEvent.click(filesToggle);
    expect(useWorkspaceStore.getState().workspace.filesCollapsed).toBe(false);

    // Dragging starting from the expanded toggle button still reorders and suppresses trailing click
    const projectsSec = screen.getByTestId("sidebar-section-projects");
    const filesSec = screen.getByTestId("sidebar-section-files");
    vi.spyOn(projectsSec, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 200,
      height: 200,
      left: 0,
      right: 280,
      width: 280,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(filesSec, "getBoundingClientRect").mockReturnValue({
      top: 200,
      bottom: 320,
      height: 120,
      left: 0,
      right: 280,
      width: 280,
      x: 0,
      y: 200,
      toJSON: () => ({}),
    });

    act(() => {
      filesToggle.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientY: 216 }),
      );
      window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientY: 40 }));
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientY: 40 }));
      fireEvent.click(filesToggle);
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().workspace.filesFirst).toBe(true);
    });
    expect(useWorkspaceStore.getState().workspace.filesCollapsed).toBe(false);
  });
});
