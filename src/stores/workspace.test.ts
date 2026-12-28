import { beforeEach, describe, expect, it, vi } from "vitest";
import { findDuplicateCombos, GIT_ONLY_COMMANDS, matchKeyEvent } from "@/keymap/registry";
import {
  clearAllProjectStores,
  getOrCreateProjectStore,
  isInsideViewPrefix,
} from "./projectStoreFactory";
import { computeGitAvailable } from "./workspaceStore";
import { useDirtyRegistry } from "./dirtyRegistry";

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

describe("keymap registry", () => {
  it("has no duplicate default shortcuts and recognizes M1.5 bindings", () => {
    expect(findDuplicateCombos()).toEqual([]);
    expect(GIT_ONLY_COMMANDS.has("openCommit")).toBe(true);
    expect(GIT_ONLY_COMMANDS.has("openFile")).toBe(false);

    const openFileEv = new KeyboardEvent("keydown", { key: "o", ctrlKey: true });
    expect(matchKeyEvent(openFileEv)).toBe("openFile");

    const nextEntryEv = new KeyboardEvent("keydown", {
      key: "]",
      code: "BracketRight",
      ctrlKey: true,
      altKey: true,
    });
    expect(matchKeyEvent(nextEntryEv)).toBe("nextEntry");

    const prevEntryEv = new KeyboardEvent("keydown", {
      key: "[",
      code: "BracketLeft",
      ctrlKey: true,
      altKey: true,
    });
    expect(matchKeyEvent(prevEntryEv)).toBe("prevEntry");

    const toggleSidebarEv = new KeyboardEvent("keydown", { key: "b", ctrlKey: true });
    expect(matchKeyEvent(toggleSidebarEv)).toBe("toggleSidebar");

    const newTempFileEv = new KeyboardEvent("keydown", { key: "n", ctrlKey: true });
    expect(matchKeyEvent(newTempFileEv)).toBe("newTempFile");
  });
});

describe("Git visibility rules (Spec 4.11)", () => {
  const gitOk = { available: true, path: "git", version: "2.55.0", tooOld: false, checked: true };
  const gitMissing = { available: false, path: null, version: null, tooOld: false, checked: true };

  it("enables Git UI strictly when local Git is available AND active entry is a Git project", () => {
    expect(
      computeGitAvailable({
        gitEnv: gitOk,
        active: { project: "p1" },
        activeProjectKind: "git",
      }),
    ).toBe(true);

    // Plain folder -> hidden
    expect(
      computeGitAvailable({
        gitEnv: gitOk,
        active: { project: "p2" },
        activeProjectKind: "folder",
      }),
    ).toBe(false);

    // Git unavailable -> hidden even for Git repo
    expect(
      computeGitAvailable({
        gitEnv: gitMissing,
        active: { project: "p1" },
        activeProjectKind: "git",
      }),
    ).toBe(false);

    // Loose file -> hidden
    expect(
      computeGitAvailable({
        gitEnv: gitOk,
        active: { file: "f1" },
        activeProjectKind: "git",
      }),
    ).toBe(false);

    // No active entry -> hidden
    expect(
      computeGitAvailable({
        gitEnv: gitOk,
        active: null,
        activeProjectKind: "git",
      }),
    ).toBe(false);
  });
});

describe("Per-project store isolation, dirty LRU guard, and subdir viewPrefix", () => {
  beforeEach(() => {
    clearAllProjectStores();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "fs_read_file") {
        return Promise.resolve({
          relPath: "app.ts",
          kind: "text",
          text: "const a = 1;",
          encoding: "UTF-8",
          hasBom: false,
          eol: "LF",
          size: 12,
          mtimeMs: 1000,
          readonly: false,
          mime: null,
          isSvg: false,
          absPath: "D:/repo/app.ts",
        });
      }
      return Promise.resolve(undefined);
    });
  });

  it("isolates tabs, unsaved text, and git status events per projectId and reports dirty to backend", async () => {
    const storeA = getOrCreateProjectStore("proj-a");
    const storeB = getOrCreateProjectStore("proj-b");

    await storeA.getState().openFile("app.ts");
    await storeB.getState().openFile("app.ts");

    // Edit in project A without saving
    storeA.getState().updateTabText("file:app.ts", "const a = 999;");

    // Project A is dirty and reported `project_set_dirty(proj-a, true)` so LRU will not evict it
    expect(storeA.getState().hasUnsavedChanges()).toBe(true);
    expect(storeB.getState().hasUnsavedChanges()).toBe(false);
    expect(useDirtyRegistry.getState().dirtyProjects.has("proj-a")).toBe(true);
    expect(useDirtyRegistry.getState().dirtyProjects.has("proj-b")).toBe(false);
    expect(mockInvoke).toHaveBeenCalledWith("project_set_dirty", {
      projectId: "proj-a",
      dirty: true,
    });

    // Status update routed to project B never pollutes project A
    storeB.getState().setStatusSnapshot({
      isGitRepo: true,
      branch: "feature-b",
      headOid: "abc",
      upstream: null,
      ahead: 1,
      behind: 0,
      isDetached: false,
      isUnborn: false,
      opState: "none",
      entries: [
        {
          path: "b-only.ts",
          origPath: null,
          status: "modified",
          indexCode: ".",
          worktreeCode: "M",
          isUntracked: false,
          isStaged: false,
        },
      ],
      dirStatuses: {},
    });

    expect(storeB.getState().status?.branch).toBe("feature-b");
    expect(storeB.getState().checkedPaths.has("b-only.ts")).toBe(true);
    expect(storeA.getState().status).toBeNull();
    const firstTabA = storeA.getState().tabs[0];
    expect(firstTabA.kind).toBe("file");
    if (firstTabA.kind === "file") {
      expect(firstTabA.currentText).toBe("const a = 999;");
    }
  });

  it("keeps repo-subdir outside changes unchecked by default (Spec 7.9 #4)", () => {
    expect(isInsideViewPrefix("docs/design.md", "docs")).toBe(true);
    expect(isInsideViewPrefix("docs-extra/a.md", "docs")).toBe(false);
    expect(isInsideViewPrefix("src/main.rs", "docs")).toBe(false);
    expect(isInsideViewPrefix("anything.rs", "")).toBe(true);

    const store = getOrCreateProjectStore("subdir-proj");
    store.getState().setProjectInfo({
      id: "subdir-proj",
      root: "D:/repo/docs",
      name: "docs",
      kind: "git",
      repoRoot: "D:/repo",
      repoName: "repo",
      viewPrefix: "docs",
      modules: [],
    });

    store.getState().setStatusSnapshot({
      isGitRepo: true,
      branch: "main",
      headOid: "123",
      upstream: null,
      ahead: 0,
      behind: 0,
      isDetached: false,
      isUnborn: false,
      opState: "none",
      entries: [
        {
          path: "docs/design.md",
          origPath: null,
          status: "modified",
          indexCode: ".",
          worktreeCode: "M",
          isUntracked: false,
          isStaged: false,
        },
        {
          path: "src/lib.rs",
          origPath: null,
          status: "modified",
          indexCode: ".",
          worktreeCode: "M",
          isUntracked: false,
          isStaged: false,
        },
      ],
      dirStatuses: {},
    });

    // Inside `docs/` is checked automatically; outside `docs/` stays unchecked!
    expect(store.getState().checkedPaths.has("docs/design.md")).toBe(true);
    expect(store.getState().checkedPaths.has("src/lib.rs")).toBe(false);
  });

  it("cancels pending persistUi timer when a project store is destroyed", () => {
    vi.useFakeTimers();
    try {
      const store = getOrCreateProjectStore("timer-proj");
      store.getState().setProjectInfo({
        id: "timer-proj",
        root: "C:/demo/repo",
        name: "repo",
        kind: "folder",
        repoRoot: null,
        repoName: null,
        viewPrefix: "",
        modules: [],
      });

      mockInvoke.mockClear();
      store.getState().persistUi();
      clearAllProjectStores();
      vi.advanceTimersByTime(500);

      expect(mockInvoke).not.toHaveBeenCalledWith("project_ui_save", expect.anything());
    } finally {
      vi.useRealTimers();
    }
  });
});
