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

  it("keeps temporary file hint and actions for scratch files", () => {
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
          name: "未命名 1",
          missing: false,
          temporary: true,
        }}
        renderTextEditor={() => <div data-testid="editor-slot" />}
      />,
    );

    expect(screen.getByTestId("loose-file-name")).toHaveTextContent("未命名 1");
    expect(screen.getByTestId("temp-file-hint")).toBeInTheDocument();
    expect(screen.getByTestId("temp-file-save-as-btn")).toBeInTheDocument();
    expect(screen.getByTestId("temp-file-rename-btn")).toBeInTheDocument();
    expect(screen.getByTestId("temp-file-close-btn")).toBeInTheDocument();
  });
});
