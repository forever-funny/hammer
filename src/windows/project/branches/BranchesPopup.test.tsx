import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@/i18n";
import { clearAllProjectStores, getOrCreateProjectStore } from "@/stores/projectStoreFactory";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import { BranchesPopup } from "./BranchesPopup";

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

describe("BranchesPopup filtering and actions", () => {
  beforeEach(() => {
    clearAllProjectStores();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "git_branches") {
        return Promise.resolve({
          current: "main",
          isDetached: false,
          headSha: "abc1234",
          local: [
            {
              name: "main",
              fullRef: "refs/heads/main",
              isRemote: false,
              remote: null,
              isCurrent: true,
              upstream: "origin/main",
              ahead: 1,
              behind: 0,
              lastCommitSha: "abc1234",
              lastCommitSubject: "feat: init",
              lastCommitTime: 1700000000,
            },
            {
              name: "feat/log-graph",
              fullRef: "refs/heads/feat/log-graph",
              isRemote: false,
              remote: null,
              isCurrent: false,
              upstream: null,
              ahead: 0,
              behind: 0,
              lastCommitSha: "def5678",
              lastCommitSubject: "wip graph",
              lastCommitTime: 1700000100,
            },
          ],
          remote: [
            {
              name: "origin/main",
              fullRef: "refs/remotes/origin/main",
              isRemote: true,
              remote: "origin",
              isCurrent: false,
              upstream: null,
              ahead: 0,
              behind: 0,
              lastCommitSha: "abc1234",
              lastCommitSubject: "feat: init",
              lastCommitTime: 1700000000,
            },
          ],
          tags: [],
          remotes: [{ name: "origin", fetchUrl: "https://example.com/repo.git", pushUrl: "https://example.com/repo.git" }],
        });
      }
      return Promise.resolve(undefined);
    });

    useWorkspaceStore.setState({ branchesPopupOpen: true });
  });

  it("loads local and remote branches and filters by search text", async () => {
    const store = getOrCreateProjectStore("p1");
    render(<BranchesPopup store={store} />);

    await waitFor(() => {
      expect(screen.getByText("feat/log-graph")).toBeInTheDocument();
    });
    expect(screen.getAllByText("main").length).toBeGreaterThan(0);

    const searchInput = screen.getByPlaceholderText("搜索分支或标签…");
    fireEvent.change(searchInput, { target: { value: "log-graph" } });

    expect(screen.getByText("feat/log-graph")).toBeInTheDocument();
    expect(screen.queryByText("origin/main")).not.toBeInTheDocument();
  });

  it("renders as an anchored popover and opens an adjacent floating submenu on branch click", async () => {
    const store = getOrCreateProjectStore("p1");
    const { container } = render(<BranchesPopup store={store} />);

    await waitFor(() => {
      expect(screen.getByText("feat/log-graph")).toBeInTheDocument();
    });

    // Main branches popup should not be a centered modal with backdrop
    expect(screen.getByTestId("branches-popover")).toBeInTheDocument();
    expect(container.querySelector(".hm-modal-backdrop")).toBeNull();
    expect(screen.queryByTestId("branch-action-submenu")).not.toBeInTheDocument();

    // Clicking a branch row opens the adjacent floating submenu outside the main popover
    fireEvent.click(screen.getByText("feat/log-graph"));

    const submenu = await screen.findByTestId("branch-action-submenu");
    expect(submenu).toBeInTheDocument();
    expect(screen.getByTestId("branches-popover").contains(submenu)).toBe(false);
    expect(screen.getByText("签出")).toBeInTheDocument();
    expect(screen.getByText("从 'feat/log-graph' 新建分支…")).toBeInTheDocument();
    expect(screen.getByText("将 'feat/log-graph' 合并到 'main' 中")).toBeInTheDocument();
    expect(screen.getByText("删除")).toBeInTheDocument();
  });

  it("starts streaming checkout task, records activeTask, and closes popup immediately", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "git_branches") {
        return Promise.resolve({
          current: "main",
          isDetached: false,
          headSha: "abc1234",
          local: [
            {
              name: "main",
              fullRef: "refs/heads/main",
              isRemote: false,
              remote: null,
              isCurrent: true,
              upstream: "origin/main",
              ahead: 0,
              behind: 0,
              lastCommitSha: "abc1234",
              lastCommitSubject: "feat: init",
              lastCommitTime: 1700000000,
            },
            {
              name: "release-4.0.0.5",
              fullRef: "refs/heads/release-4.0.0.5",
              isRemote: false,
              remote: null,
              isCurrent: false,
              upstream: null,
              ahead: 0,
              behind: 0,
              lastCommitSha: "def5678",
              lastCommitSubject: "release",
              lastCommitTime: 1700000100,
            },
          ],
          remote: [],
          tags: [],
          remotes: [],
        });
      }
      if (cmd === "git_checkout_start") {
        return Promise.resolve("task-checkout-1");
      }
      return Promise.resolve(undefined);
    });

    const store = getOrCreateProjectStore("p1");
    render(<BranchesPopup store={store} />);

    await waitFor(() => {
      expect(screen.getByText("release-4.0.0.5")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("release-4.0.0.5"));
    const checkoutBtn = await screen.findByText("签出");
    fireEvent.click(checkoutBtn);

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("git_checkout_start", {
        projectId: "p1",
        target: "release-4.0.0.5",
        isRemote: false,
        detach: false,
        mode: "normal",
      });
    });

    expect(store.getState().activeTask).toEqual({
      taskId: "task-checkout-1",
      action: "checkout",
      label: "切换分支 release-4.0.0.5",
      progress: null,
    });
    expect(useWorkspaceStore.getState().branchesPopupOpen).toBe(false);
  });

  it("lists tags in the branches dropdown, filters them, and supports detached tag checkout", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "git_branches") {
        return Promise.resolve({
          current: "main",
          isDetached: false,
          headSha: "abc1234",
          local: [
            {
              name: "main",
              fullRef: "refs/heads/main",
              isRemote: false,
              remote: null,
              isCurrent: true,
              upstream: "origin/main",
              ahead: 0,
              behind: 0,
              lastCommitSha: "abc1234",
              lastCommitSubject: "feat: init",
              lastCommitTime: 1700000000,
            },
          ],
          remote: [],
          tags: [
            {
              name: "v1.2.0",
              sha: "1122334",
              isAnnotated: true,
              taggerDate: 1700000200,
              message: "release v1.2.0",
            },
            {
              name: "v1.1.0",
              sha: "5566778",
              isAnnotated: false,
              taggerDate: 1700000100,
              message: "",
            },
          ],
          remotes: [
            {
              name: "origin",
              fetchUrl: "https://example.com/repo.git",
              pushUrl: "https://example.com/repo.git",
            },
          ],
        });
      }
      if (cmd === "git_checkout_start") {
        return Promise.resolve("task-tag-checkout-1");
      }
      return Promise.resolve(undefined);
    });

    const store = getOrCreateProjectStore("p1");
    render(<BranchesPopup store={store} />);

    await waitFor(() => {
      expect(screen.getByText("v1.2.0")).toBeInTheDocument();
    });
    expect(screen.getByText("标签 (2)")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("搜索分支或标签…");
    fireEvent.change(searchInput, { target: { value: "v1.2" } });
    expect(screen.getByText("v1.2.0")).toBeInTheDocument();
    expect(screen.queryByText("v1.1.0")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("v1.2.0"));
    const submenu = await screen.findByTestId("branch-action-submenu");
    expect(submenu).toBeInTheDocument();
    expect(screen.getByText("从 'v1.2.0' 新建分支…")).toBeInTheDocument();

    fireEvent.click(screen.getByText("签出"));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("git_checkout_start", {
        projectId: "p1",
        target: "v1.2.0",
        isRemote: false,
        detach: true,
        mode: "normal",
      });
    });
    expect(useWorkspaceStore.getState().branchesPopupOpen).toBe(false);
  });
});
