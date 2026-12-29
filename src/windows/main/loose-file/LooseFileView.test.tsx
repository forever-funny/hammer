import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/i18n";
import { useLooseFileStore } from "@/stores/looseFileStore";
import { LooseFileView } from "./LooseFileView";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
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

describe("LooseFileView", () => {
  beforeEach(() => {
    useLooseFileStore.setState({ sessions: {}, externalConflict: null });
  });

  it("renders text editor slot directly without a separate top bar or temporary file action buttons", () => {
    useLooseFileStore.setState({
      sessions: {
        "temp-1": {
          fileId: "temp-1",
          name: "unknown-001",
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
          scrollTop: 0,
        },
      },
    });

    render(
      <LooseFileView
        entry={{
          id: "temp-1",
          path: "",
          name: "unknown-001",
          missing: false,
          temporary: true,
        }}
        renderTextEditor={() => <div data-testid="editor-slot" />}
      />,
    );

    expect(screen.getByTestId("editor-slot")).toBeInTheDocument();
    expect(screen.queryByTestId("loose-file-name")).not.toBeInTheDocument();
    expect(screen.queryByTestId("temp-file-hint")).not.toBeInTheDocument();
    expect(screen.queryByTestId("temp-file-save-as-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("temp-file-rename-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("temp-file-close-btn")).not.toBeInTheDocument();
  });

  it("renders missing-file recovery actions for missing disk loose files", () => {
    render(
      <LooseFileView
        entry={{
          id: "f-missing",
          path: "C:\\demo\\gone.txt",
          name: "gone.txt",
          missing: true,
        }}
        renderTextEditor={() => <div data-testid="editor-slot" />}
      />,
    );

    expect(screen.getByText(/路径不存在/)).toBeInTheDocument();
    expect(screen.getByText("重新定位…")).toBeInTheDocument();
    expect(screen.getByText("从列表移除")).toBeInTheDocument();
  });
});
