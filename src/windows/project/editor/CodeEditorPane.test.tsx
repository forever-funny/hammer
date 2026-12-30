import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as monaco from "monaco-editor";
import "@/i18n";
import { CodeEditorPane, type EditorDocumentProps } from "./CodeEditorPane";

const {
  readTextMock,
  writeTextMock,
  mockState,
  createMockEditor,
} = vi.hoisted(() => {
  const readTextMock = vi.fn().mockResolvedValue("clipboard-data");
  const writeTextMock = vi.fn().mockResolvedValue(undefined);
  const mockState = {
    text: "# Title",
    selectedText: "",
    selection: null as {
      startLineNumber: number;
      startColumn: number;
      endLineNumber: number;
      endColumn: number;
      isEmpty: () => boolean;
      getStartPosition: () => { lineNumber: number; column: number };
      getEndPosition: () => { lineNumber: number; column: number };
    } | null,
    contextMenuHandler: null as
      | ((e: {
          event: {
            preventDefault: () => void;
            stopPropagation: () => void;
            browserEvent: { clientX: number; clientY: number };
          };
          target: { position: { lineNumber: number; column: number } | null };
        }) => void)
      | null,
    lastCreateOptions: null as Record<string, unknown> | null,
    executeEdits: vi.fn(),
    pushUndoStop: vi.fn(),
    updateOptions: vi.fn(),
  };

  const disposable = { dispose: vi.fn() };
  const mockModel = {
    uri: { toString: () => "hammer://mock" },
    getValue: () => mockState.text,
    setValue: vi.fn((val: string) => {
      mockState.text = val;
    }),
    getValueInRange: () => mockState.selectedText,
    getLineContent: (lineNumber: number) =>
      mockState.text.split("\n")[lineNumber - 1] ?? "",
    getFullModelRange: () => ({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: mockState.text.length + 1,
    }),
    getOffsetAt: () => 0,
  };
  const mockEditor = {
    getModel: () => mockModel,
    setModel: vi.fn(),
    saveViewState: vi.fn(() => null),
    restoreViewState: vi.fn(),
    getPosition: () => ({ lineNumber: 1, column: 1 }),
    setPosition: vi.fn(),
    setSelection: vi.fn(),
    revealLineInCenter: vi.fn(),
    revealLineInCenterIfOutsideViewport: vi.fn(),
    getScrollTop: () => 0,
    setScrollTop: vi.fn(),
    getScrollHeight: () => 100,
    getLayoutInfo: () => ({ height: 100 }),
    getOption: () => 21,
    getValue: () => mockState.text,
    getSelection: () => mockState.selection,
    getSelections: () => (mockState.selection ? [mockState.selection] : []),
    updateOptions: mockState.updateOptions,
    focus: vi.fn(),
    dispose: vi.fn(),
    addCommand: vi.fn(),
    addAction: vi.fn(),
    trigger: vi.fn(),
    pushUndoStop: mockState.pushUndoStop,
    executeEdits: mockState.executeEdits,
    createDecorationsCollection: () => ({ set: vi.fn() }),
    onContextMenu: (cb: NonNullable<typeof mockState.contextMenuHandler>) => {
      mockState.contextMenuHandler = cb;
      return disposable;
    },
    onDidChangeModelContent: () => disposable,
    onDidChangeCursorPosition: () => disposable,
    onDidChangeCursorSelection: () => disposable,
    onDidScrollChange: () => disposable,
    onMouseDown: () => disposable,
  };
  const createMockEditor = vi.fn((_el: unknown, opts: Record<string, unknown>) => {
    mockState.lastCreateOptions = opts;
    return mockEditor;
  });

  return { readTextMock, writeTextMock, mockState, createMockEditor };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue({ indentSize: null }),
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: readTextMock,
  writeText: writeTextMock,
}));

vi.mock("@/theme/monacoTheme", () => ({
  initMonaco: vi.fn(),
}));

vi.mock("@/windows/project/viewers/MarkdownPreview", () => ({
  MarkdownPreview: ({
    outlineOpen,
    onCloseOutline,
  }: {
    outlineOpen?: boolean;
    onCloseOutline?: () => void;
  }) => (
    <div
      data-testid="markdown-preview"
      data-outline-open={outlineOpen ? "true" : "false"}
    >
      {outlineOpen && (
        <button
          type="button"
          data-testid="mock-outline-close"
          onClick={onCloseOutline}
        >
          close
        </button>
      )}
    </div>
  ),
}));

vi.mock("monaco-editor", () => ({
  KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 },
  KeyCode: { KeyS: 1, KeyL: 2, KeyY: 3, KeyD: 4, KeyZ: 5, KeyR: 6 },
  MarkerSeverity: { Error: 8 },
  editor: {
    create: createMockEditor,
    setTheme: vi.fn(),
    setModelLanguage: vi.fn(),
    setModelMarkers: vi.fn(),
    EditorOption: { lineHeight: 65 },
    MouseTargetType: { GUTTER_LINE_DECORATIONS: 4 },
  },
}));

vi.mock("./monacoModels", () => ({
  getOrCreateModel: (uri: { toString: () => string }, text: string) => {
    mockState.text = text;
    return {
      uri,
      getValue: () => mockState.text,
      setValue: vi.fn((val: string) => {
        mockState.text = val;
      }),
      getValueInRange: () => mockState.selectedText,
      getLineContent: (lineNumber: number) =>
        mockState.text.split("\n")[lineNumber - 1] ?? "",
      getFullModelRange: () => ({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: mockState.text.length + 1,
      }),
      getOffsetAt: () => 0,
    };
  },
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
  beforeEach(() => {
    window.localStorage.clear();
    mockState.text = "# Title";
    mockState.selectedText = "";
    mockState.selection = null;
    mockState.contextMenuHandler = null;
    mockState.lastCreateOptions = null;
    mockState.executeEdits.mockReset();
    mockState.pushUndoStop.mockReset();
    mockState.updateOptions.mockReset();
    readTextMock.mockReset().mockResolvedValue("clipboard-data");
    writeTextMock.mockReset().mockResolvedValue(undefined);
  });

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

  it("renders Hammer custom context menu, hides Git items on loose txt files, and formats & minifies selected JSON in place", async () => {
    const packet1 = '{"a":1}';
    const packet2 = '{"v":"2.7.7","items":[1,2]}';
    const fullText = `${packet1}\n\n${packet2}`;
    mockState.text = fullText;
    mockState.selectedText = packet2;
    mockState.selection = {
      startLineNumber: 3,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: packet2.length + 1,
      isEmpty: () => false,
      getStartPosition: () => ({ lineNumber: 3, column: 1 }),
      getEndPosition: () => ({ lineNumber: 3, column: packet2.length + 1 }),
    };

    const onCompareClipboard = vi.fn();
    render(
      <CodeEditorPane
        doc={makeDoc({
          pathForDetect: "packets.txt",
          modelUri: { toString: () => "hammer://loose/f3/packets.txt" } as unknown as monaco.Uri,
          currentText: fullText,
          gitAvailable: false,
          onCompareClipboard,
        })}
        formatTriggerNonce={0}
      />,
    );

    expect(mockState.lastCreateOptions?.contextmenu).toBe(false);
    expect(mockState.lastCreateOptions?.glyphMargin).toBe(false);
    expect(mockState.lastCreateOptions?.lineNumbersMinChars).toBe(3);
    expect(mockState.lastCreateOptions?.lineDecorationsWidth).toBe(4);
    expect(mockState.lastCreateOptions?.tabSize).toBe(4);
    expect(mockState.lastCreateOptions?.unicodeHighlight).toEqual({
      ambiguousCharacters: false,
    });
    expect(mockState.contextMenuHandler).not.toBeNull();

    // Open Hammer custom context menu
    fireEvent(window, new Event("focus"));
    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 200, clientY: 160 },
      },
      target: { position: { lineNumber: 3, column: 5 } },
    });

    // Git-only actions must be hidden on loose files
    expect(await screen.findByText("格式化选中内容")).toBeInTheDocument();
    expect(screen.getByText("压缩 JSON")).toBeInTheDocument();
    expect(screen.getByText("与剪贴板对比")).toBeInTheDocument();
    expect(screen.queryByText("Git 追溯 (Annotate)")).not.toBeInTheDocument();
    expect(screen.queryByText("显示历史记录")).not.toBeInTheDocument();

    // Format selected JSON snippet in place (uses default tabSize = 4)
    fireEvent.click(screen.getByText("格式化选中内容"));
    await waitFor(() => {
      expect(mockState.executeEdits).toHaveBeenCalledWith(
        "hammer-format",
        expect.arrayContaining([
          expect.objectContaining({
            range: mockState.selection,
            text: '{\n    "v": "2.7.7",\n    "items": [\n        1,\n        2\n    ]\n}',
          }),
        ]),
      );
    });

    // Now test Minify JSON on formatted selection
    mockState.executeEdits.mockReset();
    mockState.selectedText = '{\n  "v": "2.7.7",\n  "items": [\n    1,\n    2\n  ]\n}';
    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 200, clientY: 160 },
      },
      target: { position: { lineNumber: 3, column: 5 } },
    });

    fireEvent.click(await screen.findByText("压缩 JSON"));
    expect(mockState.executeEdits).toHaveBeenCalledWith(
      "hammer-format",
      expect.arrayContaining([
        expect.objectContaining({
          range: mockState.selection,
          text: packet2,
        }),
      ]),
    );

    // Test Compare with Clipboard passes clipboard text and current editor text
    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 200, clientY: 160 },
      },
      target: { position: { lineNumber: 3, column: 5 } },
    });
    fireEvent.click(await screen.findByText("与剪贴板对比"));
    await waitFor(() => {
      expect(onCompareClipboard).toHaveBeenCalledWith("clipboard-data", fullText);
    });
  });

  it("shows Git actions in custom context menu when editing a Git project file", async () => {
    const onOpenFileHistory = vi.fn();
    render(
      <CodeEditorPane
        doc={makeDoc({
          scope: { project: "p1" },
          pathForDetect: "src/app.json",
          relPath: "src/app.json",
          modelUri: { toString: () => "hammer://project/p1/src/app.json" } as unknown as monaco.Uri,
          currentText: '{"a":1}',
          gitAvailable: true,
          onOpenFileHistory,
          onCompareClipboard: vi.fn(),
        })}
        formatTriggerNonce={0}
      />,
    );

    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 180, clientY: 120 },
      },
      target: { position: { lineNumber: 1, column: 1 } },
    });

    expect(await screen.findByText("Git 追溯 (Annotate)")).toBeInTheDocument();
    expect(screen.getByText("显示历史记录")).toBeInTheDocument();
    fireEvent.click(screen.getByText("显示历史记录"));
    expect(onOpenFileHistory).toHaveBeenCalledTimes(1);
  });

  it("encodes and decodes selected text via URL 编码 / URL 解码 in custom context menu and preserves buffer on malformed decode", async () => {
    const raw = "hello world+你好";
    const encoded = "hello%20world%2B%E4%BD%A0%E5%A5%BD";
    mockState.text = raw;
    mockState.selectedText = raw;
    mockState.selection = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: raw.length + 1,
      isEmpty: () => false,
      getStartPosition: () => ({ lineNumber: 1, column: 1 }),
      getEndPosition: () => ({ lineNumber: 1, column: raw.length + 1 }),
    };

    render(
      <CodeEditorPane
        doc={makeDoc({
          pathForDetect: "query.txt",
          modelUri: { toString: () => "hammer://loose/f4/query.txt" } as unknown as monaco.Uri,
          currentText: raw,
        })}
        formatTriggerNonce={0}
      />,
    );

    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 160, clientY: 140 },
      },
      target: { position: { lineNumber: 1, column: 1 } },
    });

    fireEvent.click(await screen.findByText("URL 编码"));
    expect(mockState.executeEdits).toHaveBeenCalledWith(
      "hammer-url-codec",
      expect.arrayContaining([
        expect.objectContaining({
          range: mockState.selection,
          text: encoded,
        }),
      ]),
    );

    // Decode valid selection (keeping literal + untouched)
    mockState.executeEdits.mockReset();
    mockState.selectedText = "a+b%20%E4%BD%A0%E5%A5%BD";
    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 160, clientY: 140 },
      },
      target: { position: { lineNumber: 1, column: 1 } },
    });
    fireEvent.click(await screen.findByText("URL 解码"));
    expect(mockState.executeEdits).toHaveBeenCalledWith(
      "hammer-url-codec",
      expect.arrayContaining([
        expect.objectContaining({
          range: mockState.selection,
          text: "a+b 你好",
        }),
      ]),
    );

    // Malformed decode must not modify buffer
    mockState.executeEdits.mockReset();
    mockState.selectedText = "bad%2Gseq";
    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 160, clientY: 140 },
      },
      target: { position: { lineNumber: 1, column: 1 } },
    });
    fireEvent.click(await screen.findByText("URL 解码"));
    expect(mockState.executeEdits).not.toHaveBeenCalled();
  });

  it("toggles per-file word wrap via right-click context menu without affecting other files", async () => {
    const onSetWordWrap = vi.fn();
    const { rerender } = render(
      <CodeEditorPane
        doc={makeDoc({
          pathForDetect: "packets.txt",
          modelUri: { toString: () => "hammer://loose/f5/packets.txt" } as unknown as monaco.Uri,
          currentText: "long line",
          onSetWordWrap,
        })}
        formatTriggerNonce={0}
      />,
    );

    expect(mockState.lastCreateOptions?.wordWrap).toBe("off");

    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 180, clientY: 140 },
      },
      target: { position: { lineNumber: 1, column: 1 } },
    });

    const wrapBtn = (await screen.findByText("自动换行")).closest("button");
    expect(wrapBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(wrapBtn!);
    expect(onSetWordWrap).toHaveBeenCalledWith(true);

    // Rerender current file with wordWrapOverride = true
    mockState.updateOptions.mockReset();
    rerender(
      <CodeEditorPane
        doc={makeDoc({
          pathForDetect: "packets.txt",
          modelUri: { toString: () => "hammer://loose/f5/packets.txt" } as unknown as monaco.Uri,
          currentText: "long line",
          wordWrapOverride: true,
          onSetWordWrap,
        })}
        formatTriggerNonce={0}
      />,
    );
    expect(mockState.updateOptions).toHaveBeenCalledWith(
      expect.objectContaining({ wordWrap: "on" }),
    );

    mockState.contextMenuHandler?.({
      event: {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        browserEvent: { clientX: 180, clientY: 140 },
      },
      target: { position: { lineNumber: 1, column: 1 } },
    });
    const checkedWrapBtn = (await screen.findByText("自动换行")).closest("button");
    expect(checkedWrapBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(checkedWrapBtn!);
    expect(onSetWordWrap).toHaveBeenCalledWith(false);

    // Switching to another file without override reverts Monaco to global default ("off")
    mockState.updateOptions.mockReset();
    rerender(
      <CodeEditorPane
        doc={makeDoc({
          pathForDetect: "other.txt",
          modelUri: { toString: () => "hammer://loose/f6/other.txt" } as unknown as monaco.Uri,
          currentText: "other",
          wordWrapOverride: undefined,
          onSetWordWrap,
        })}
        formatTriggerNonce={0}
      />,
    );
    expect(mockState.updateOptions).toHaveBeenCalledWith(
      expect.objectContaining({ wordWrap: "off" }),
    );
  });

  it("defaults Markdown outline to collapsed, toggles on demand, and remembers last state", () => {
    const { rerender, unmount } = render(
      <CodeEditorPane
        doc={makeDoc({ pathForDetect: "guide.md", markdownMode: "source" })}
        formatTriggerNonce={0}
      />,
    );

    // Outline toggle is hidden in source-only mode
    expect(screen.queryByTestId("md-outline-toggle")).toBeNull();

    // Switch to preview mode: outline button appears and defaults to collapsed
    rerender(
      <CodeEditorPane
        doc={makeDoc({ pathForDetect: "guide.md", markdownMode: "preview" })}
        formatTriggerNonce={0}
      />,
    );

    const toggleBtn = screen.getByTestId("md-outline-toggle");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("markdown-preview")).toHaveAttribute(
      "data-outline-open",
      "false",
    );

    // Click to open outline -> state persists
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("markdown-preview")).toHaveAttribute(
      "data-outline-open",
      "true",
    );

    unmount();

    // Remounting remembers the last open state
    render(
      <CodeEditorPane
        doc={makeDoc({ pathForDetect: "another.md", markdownMode: "split" })}
        formatTriggerNonce={0}
      />,
    );
    expect(screen.getByTestId("md-outline-toggle")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("markdown-preview")).toHaveAttribute(
      "data-outline-open",
      "true",
    );

    // Closing from inside the preview panel also updates and persists collapsed state
    fireEvent.click(screen.getByTestId("mock-outline-close"));
    expect(screen.getByTestId("md-outline-toggle")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(window.localStorage.getItem("hammer.markdownOutlineOpen")).toBe("false");
  });
});
