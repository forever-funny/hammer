import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type * as monaco from "monaco-editor";
import "@/i18n";
import { CodeEditorPane, type EditorDocumentProps } from "./CodeEditorPane";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
}));

vi.mock("@/theme/monacoTheme", () => ({
  initMonaco: vi.fn(),
}));

vi.mock("@/windows/project/viewers/MarkdownPreview", () => ({
  MarkdownPreview: () => <div data-testid="markdown-preview" />,
}));

vi.mock("monaco-editor", () => {
  const disposable = { dispose: vi.fn() };
  const mockModel = {
    uri: { toString: () => "hammer://mock" },
    getValue: () => "",
    setValue: vi.fn(),
    getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }),
    getOffsetAt: () => 0,
  };
  const mockEditor = {
    getModel: () => mockModel,
    setModel: vi.fn(),
    saveViewState: vi.fn(() => null),
    restoreViewState: vi.fn(),
    getPosition: () => ({ lineNumber: 1, column: 1 }),
    setPosition: vi.fn(),
    revealLineInCenter: vi.fn(),
    revealLineInCenterIfOutsideViewport: vi.fn(),
    getScrollTop: () => 0,
    setScrollTop: vi.fn(),
    getScrollHeight: () => 100,
    getLayoutInfo: () => ({ height: 100 }),
    getOption: () => 21,
    getValue: () => "",
    getSelection: () => null,
    updateOptions: vi.fn(),
    focus: vi.fn(),
    dispose: vi.fn(),
    addCommand: vi.fn(),
    addAction: vi.fn(),
    createDecorationsCollection: () => ({ set: vi.fn() }),
    onDidChangeModelContent: () => disposable,
    onDidChangeCursorPosition: () => disposable,
    onDidChangeCursorSelection: () => disposable,
    onDidScrollChange: () => disposable,
    onMouseDown: () => disposable,
  };
  return {
    KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 },
    KeyCode: { KeyS: 1, KeyL: 2 },
    MarkerSeverity: { Error: 8 },
    editor: {
      create: () => mockEditor,
      setTheme: vi.fn(),
      setModelLanguage: vi.fn(),
      setModelMarkers: vi.fn(),
      EditorOption: { lineHeight: 65 },
      MouseTargetType: { GUTTER_LINE_DECORATIONS: 4 },
    },
  };
});

vi.mock("./monacoModels", () => ({
  getOrCreateModel: (uri: { toString: () => string }) => ({
    uri,
    getValue: () => "",
    setValue: vi.fn(),
    getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }),
    getOffsetAt: () => 0,
  }),
  getModelViewState: () => null,
  saveModelViewState: vi.fn(),
}));

function makeDoc(overrides: Partial<EditorDocumentProps> = {}): EditorDocumentProps {
  return {
    scope: { file: "f1" },
    pathForDetect: "report.md",
    relPath: "",
    modelUri: { toString: () => "hammer://loose/f1/report.md" } as unknown as monaco.Uri,
    content: {
      relPath: "",
      kind: "text",
      text: "# Title",
      encoding: "UTF-8",
      hasBom: false,
      eol: "LF",
      size: 7,
      mtimeMs: 1,
      readonly: false,
      mime: null,
      isSvg: false,
      absPath: "D:\\docs\\report.md",
    },
    currentText: "# Title",
    markdownMode: "source",
    bannerDismissed: false,
    deletedExternally: false,
    cursorLine: 1,
    cursorCol: 1,
    gitAvailable: false,
    onChangeText: vi.fn(),
    onChangeCursor: vi.fn(),
    onSave: vi.fn(),
    onSetMarkdownMode: vi.fn(),
    onDismissFormatBanner: vi.fn(),
    ...overrides,
  };
}

describe("CodeEditorPane action bar docking and Markdown format visibility", () => {
  it("hides format button for Markdown files in both source and preview modes while keeping Markdown mode switcher docked in toolbarHost", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    try {
      const { rerender } = render(
        <CodeEditorPane
          doc={makeDoc({ pathForDetect: "report.md", markdownMode: "source" })}
          formatTriggerNonce={0}
          toolbarHost={host}
        />,
      );

      const actionBar = screen.getByTestId("editor-action-bar");
      expect(host.contains(actionBar)).toBe(true);
      expect(actionBar).toHaveAttribute("data-docked", "true");
      expect(screen.getByTestId("md-mode-switcher")).toBeInTheDocument();
      expect(screen.queryByTestId("editor-format-controls")).not.toBeInTheDocument();

      rerender(
        <CodeEditorPane
          doc={makeDoc({ pathForDetect: "report.md", markdownMode: "preview" })}
          formatTriggerNonce={0}
          toolbarHost={host}
        />,
      );
      expect(screen.getByTestId("md-mode-switcher")).toBeInTheDocument();
      expect(screen.queryByTestId("editor-format-controls")).not.toBeInTheDocument();
    } finally {
      document.body.removeChild(host);
    }
  });

  it("docks format controls into toolbarHost for non-Markdown formattable files like JSON", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    try {
      render(
        <CodeEditorPane
          doc={makeDoc({
            pathForDetect: "config.json",
            modelUri: { toString: () => "hammer://loose/f2/config.json" } as unknown as monaco.Uri,
            currentText: '{"a":1}',
          })}
          formatTriggerNonce={0}
          toolbarHost={host}
        />,
      );

      const formatControls = screen.getByTestId("editor-format-controls");
      expect(host.contains(formatControls)).toBe(true);
      expect(screen.queryByTestId("md-mode-switcher")).not.toBeInTheDocument();
    } finally {
      document.body.removeChild(host);
    }
  });
});
