import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@/i18n";
import { clearAllProjectStores, getOrCreateProjectStore } from "@/stores/projectStoreFactory";
import { FileHistoryPanel } from "./FileHistoryPanel";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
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

describe("FileHistoryPanel (JetBrains-style single file & folder history)", () => {
  beforeEach(() => {
    clearAllProjectStores();
    mockInvoke.mockReset();
  });

  it("loads single-file history with rename tracking, supports 2-commit diff and compare with local", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "git_path_history") {
        return Promise.resolve({
          targetPath: "src/new.ts",
          isDir: false,
          hasMore: false,
          entries: [
            {
              sha: "2222222222222222222222222222222222222222",
              shortSha: "2222222",
              parents: ["1111111111111111111111111111111111111111"],
              authorName: "Alice",
              authorEmail: "alice@test.com",
              authorTime: 1700000100,
              committerName: "Alice",
              committerTime: 1700000100,
              refs: [{ name: "main", kind: "head" }],
              subject: "rename old.ts to new.ts",
              isMerge: false,
              pathAtCommit: "src/new.ts",
              origPath: "src/old.ts",
              fileStatus: "renamed",
            },
            {
              sha: "1111111111111111111111111111111111111111",
              shortSha: "1111111",
              parents: [],
              authorName: "Alice",
              authorEmail: "alice@test.com",
              authorTime: 1700000000,
              committerName: "Alice",
              committerTime: 1700000000,
              refs: [],
              subject: "initial old.ts",
              isMerge: false,
              pathAtCommit: "src/old.ts",
              origPath: null,
              fileStatus: "added",
            },
          ],
        });
      }
      if (cmd === "git_commit_details") {
        return Promise.resolve({
          sha: "2222222222222222222222222222222222222222",
          shortSha: "2222222",
          parents: ["1111111111111111111111111111111111111111"],
          authorName: "Alice",
          authorEmail: "alice@test.com",
          authorDate: "2026-01-01 12:00",
          committerName: "Alice",
          committerEmail: "alice@test.com",
          committerDate: "2026-01-01 12:00",
          fullMessage: "rename old.ts to new.ts\n\ndetailed body",
          branches: ["main"],
          files: [
            {
              path: "src/new.ts",
              origPath: "src/old.ts",
              status: "renamed",
              indexCode: "R",
              worktreeCode: ".",
              isUntracked: false,
              isStaged: true,
            },
          ],
        });
      }
      return Promise.resolve(undefined);
    });

    const store = getOrCreateProjectStore("p1");
    store.setState({
      initialized: true,
      historyTarget: { relPath: "src/new.ts", isDir: false },
      historyTargetPath: "src/new.ts",
      bottomPanel: "history",
    });

    render(<FileHistoryPanel store={store} />);

    await waitFor(() => {
      expect(screen.getByText("rename old.ts to new.ts")).toBeInTheDocument();
      expect(screen.getByText("initial old.ts")).toBeInTheDocument();
    });

    expect(screen.getByTestId("history-target-badge")).toHaveTextContent("src/new.ts");
    expect(screen.getByTestId("history-target-badge")).toHaveTextContent("文件");

    // Ctrl+Click second commit to select 2 commits and compare them directly
    fireEvent.click(screen.getByTestId("history-row-1111111"), { ctrlKey: true });
    fireEvent.click(screen.getByTestId("history-diff-btn"));

    const diffTab = store.getState().tabs.find((tab) => tab.kind === "diff");
    expect(diffTab).toBeDefined();
    if (diffTab?.kind === "diff") {
      expect(diffTab.leftRev).toBe("1111111111111111111111111111111111111111");
      expect(diffTab.rightRev).toBe("2222222222222222222222222222222222222222");
      expect(diffTab.origPath).toBe("src/old.ts");
      expect(diffTab.relPath).toBe("src/new.ts");
    }

    // Single click first commit and compare with local working tree
    fireEvent.click(screen.getByTestId("history-row-2222222"));
    fireEvent.click(screen.getByTestId("history-compare-local-btn"));
    const localDiffTab = store
      .getState()
      .tabs.find((tab) => tab.kind === "diff" && !tab.rightRev);
    expect(localDiffTab).toBeDefined();
    if (localDiffTab?.kind === "diff") {
      expect(localDiffTab.leftRev).toBe("2222222222222222222222222222222222222222");
      expect(localDiffTab.relPath).toBe("src/new.ts");
    }
  });

  it("loads folder history and filters commit changed files to selected folder with toggle for all files", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "git_path_history") {
        return Promise.resolve({
          targetPath: "src/windows",
          isDir: true,
          hasMore: false,
          entries: [
            {
              sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              shortSha: "aaaaaaa",
              parents: ["9999999999999999999999999999999999999999"],
              authorName: "Bob",
              authorEmail: "bob@test.com",
              authorTime: 1700000200,
              committerName: "Bob",
              committerTime: 1700000200,
              refs: [],
              subject: "update windows layout",
              isMerge: false,
              pathAtCommit: null,
              origPath: null,
              fileStatus: null,
            },
          ],
        });
      }
      if (cmd === "git_commit_details") {
        return Promise.resolve({
          sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          shortSha: "aaaaaaa",
          parents: ["9999999999999999999999999999999999999999"],
          authorName: "Bob",
          authorEmail: "bob@test.com",
          authorDate: "2026-01-02 10:00",
          committerName: "Bob",
          committerEmail: "bob@test.com",
          committerDate: "2026-01-02 10:00",
          fullMessage: "update windows layout",
          branches: ["main"],
          files: [
            {
              path: "src/windows/MainWindow.tsx",
              origPath: null,
              status: "modified",
              indexCode: "M",
              worktreeCode: ".",
              isUntracked: false,
              isStaged: true,
            },
            {
              path: "README.md",
              origPath: null,
              status: "modified",
              indexCode: "M",
              worktreeCode: ".",
              isUntracked: false,
              isStaged: true,
            },
          ],
        });
      }
      return Promise.resolve(undefined);
    });

    const store = getOrCreateProjectStore("p1");
    store.setState({
      initialized: true,
      historyTarget: { relPath: "src/windows", isDir: true },
      historyTargetPath: "src/windows",
      bottomPanel: "history",
    });

    render(<FileHistoryPanel store={store} />);

    await waitFor(() => {
      expect(screen.getByText("MainWindow.tsx")).toBeInTheDocument();
    });

    expect(screen.getByTestId("history-target-badge")).toHaveTextContent("文件夹");
    // Scoped to src/windows by default -> README.md outside folder is hidden initially
    expect(screen.queryByText("README.md")).not.toBeInTheDocument();

    // Toggle "Show All Affected Files" -> README.md becomes visible
    fireEvent.click(screen.getByTestId("history-toggle-all-files"));
    expect(screen.getByText("README.md")).toBeInTheDocument();
  });
});
