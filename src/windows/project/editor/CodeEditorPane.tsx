import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import * as monaco from "monaco-editor";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Braces,
  ChevronDown,
  Columns2,
  Eye,
  FileCode,
  GitCompare,
  History,
  Image as ImageIcon,
  ListTree,
  RotateCcw,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { BlameLine, FileContent, LineMarker, Scope } from "@/ipc/types";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";
import {
  detectLanguageByPath,
  getLanguageById,
  getMonacoLanguageId,
  isMarkdownPath,
} from "@/features/language/detect";
import {
  detectUnformatted,
  formatDocument,
  formatSelectionSnippet,
  looksLikeJsonSnippet,
  looksLikeXmlSnippet,
  minifyDocument,
  minifySelectionSnippet,
  sniffContentFormat,
  sniffSnippetFormat,
  urlDecodeText,
  urlEncodeText,
  validateSyntax,
  type FormatKind,
} from "@/features/format";
import { initMonaco } from "@/theme/monacoTheme";
import { getMonacoThemeName } from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useNotifications } from "@/stores/notifications";
import { MarkdownPreview } from "@/windows/project/viewers/MarkdownPreview";
import {
  loadMarkdownOutlineOpen,
  saveMarkdownOutlineOpen,
} from "@/windows/project/viewers/markdownOutline";
import {
  getModelViewState,
  getOrCreateModel,
  saveModelViewState,
} from "./monacoModels";

export interface EditorDocumentProps {
  scope: Scope;
  pathForDetect: string;
  relPath: string;
  modelUri: monaco.Uri;
  content: FileContent;
  currentText: string;
  markdownMode: "source" | "split" | "preview";
  languageOverride?: string;
  wordWrapOverride?: boolean;
  bannerDismissed: boolean;
  deletedExternally: boolean;
  cursorLine: number;
  cursorCol: number;
  initialScrollTop?: number;
  pendingJump?: { line: number; column?: number; nonce: number };
  gitAvailable: boolean;
  gitHeadOid?: string | null;
  onChangeText: (text: string) => void;
  onChangeCursor: (line: number, col: number, scrollTop?: number) => void;
  onSave: () => Promise<boolean> | void;
  onSetMarkdownMode: (mode: "source" | "split" | "preview") => void;
  onSetWordWrap?: (wordWrap: boolean) => void;
  onToggleSvgMode?: () => Promise<void> | void;
  onDismissFormatBanner: (permanently?: boolean) => Promise<void> | void;
  onOpenDiff?: () => void;
  onJumpToLogCommit?: (sha: string) => void;
  onOpenFileHistory?: () => void;
  onCompareClipboard?: (clipboardText: string, currentEditorText: string) => void;
}

interface Props {
  doc: EditorDocumentProps;
  formatTriggerNonce: number;
  /** Optional header slot DOM element (EditorTabsBar / LooseFileView right side) to dock the action bar inline with the filename/tabs */
  toolbarHost?: HTMLElement | null;
}

export const CodeEditorPane: React.FC<Props> = ({
  doc,
  formatTriggerNonce,
  toolbarHost = null,
}) => {
  const { t } = useTranslation();
  const settings = useAppConfigStore((s) => s.settings);
  const flashStatus = useAppConfigStore((s) => s.flashStatus);

  const editorHostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const suppressChangeRef = useRef(false);
  const latestMarkersRef = useRef<LineMarker[]>([]);
  const activeUriStrRef = useRef<string | null>(null);
  const docRef = useRef<EditorDocumentProps>(doc);
  docRef.current = doc;

  const [formatMenuOpen, setFormatMenuOpen] = useState(false);
  const formatMenuRef = useRef<HTMLDivElement>(null);
  const [editorContextMenu, setEditorContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [lineMarkers, setLineMarkers] = useState<LineMarker[]>([]);
  const [activeMarkerPopup, setActiveMarkerPopup] = useState<{
    marker: LineMarker;
    top: number;
  } | null>(null);
  const [mdScrollFraction, setMdScrollFraction] = useState<number>(0);
  const [mdOutlineOpen, setMdOutlineOpen] = useState<boolean>(() =>
    loadMarkdownOutlineOpen(),
  );
  const [blameOpen, setBlameOpen] = useState(false);

  const toggleMdOutline = useCallback(() => {
    setMdOutlineOpen((prev) => {
      const next = !prev;
      saveMarkdownOutlineOpen(next);
      return next;
    });
  }, []);

  const closeMdOutline = useCallback(() => {
    setMdOutlineOpen(false);
    saveMarkdownOutlineOpen(false);
  }, []);

  const jumpEditorToLine = useCallback((line: number) => {
    const editor = editorRef.current;
    if (!editor) return;
    const safeLine = Math.max(1, line);
    editor.revealLineInCenter(safeLine);
    editor.setPosition({ lineNumber: safeLine, column: 1 });
  }, []);
  const [blameLines, setBlameLines] = useState<BlameLine[]>([]);
  const [editorScrollTop, setEditorScrollTop] = useState(0);
  const [editorLineHeight, setEditorLineHeight] = useState(21);

  const toggleBlame = useCallback(async () => {
    const curDoc = docRef.current;
    if (!curDoc.gitAvailable || !("project" in curDoc.scope) || !curDoc.relPath) return;
    if (blameOpen) {
      setBlameOpen(false);
      setBlameLines([]);
      return;
    }
    try {
      const list = await api.gitBlame(curDoc.scope.project, curDoc.relPath);
      setBlameLines(list);
      setBlameOpen(true);
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    }
  }, [blameOpen]);

  const toggleBlameRef = useRef(toggleBlame);
  toggleBlameRef.current = toggleBlame;

  // Reset blame & menus when switching file
  useEffect(() => {
    setBlameOpen(false);
    setBlameLines([]);
    setFormatMenuOpen(false);
    setEditorContextMenu(null);
  }, [doc.modelUri]);

  useEffect(() => {
    if (!formatMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (formatMenuRef.current && !formatMenuRef.current.contains(e.target as Node)) {
        setFormatMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFormatMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [formatMenuOpen]);

  const langInfo = useMemo(
    () =>
      doc.languageOverride
        ? getLanguageById(doc.languageOverride, doc.pathForDetect)
        : detectLanguageByPath(doc.pathForDetect),
    [doc.languageOverride, doc.pathForDetect],
  );

  const monacoLang = useMemo(() => getMonacoLanguageId(langInfo), [langInfo]);
  const isMd = useMemo(
    () => isMarkdownPath(doc.pathForDetect, langInfo.id),
    [doc.pathForDetect, langInfo.id],
  );

  const sniffedFormat = useMemo(() => {
    if (langInfo.formatKind) return null;
    return sniffContentFormat(doc.pathForDetect, doc.currentText);
  }, [langInfo.formatKind, doc.pathForDetect, doc.currentText]);

  const effectiveFormatKind: FormatKind | null = langInfo.formatKind ?? sniffedFormat;
  const effectiveWordWrap = doc.wordWrapOverride ?? Boolean(settings?.wordWrap);
  // Hide toolbar format button for Markdown files (Ctrl+Alt+L & editor context menu remain available)
  const showFormatButton = Boolean(effectiveFormatKind) && !isMd && effectiveFormatKind !== "markdown";
  const canMinify = effectiveFormatKind === "json" || effectiveFormatKind === "xml";

  const showUnformattedBanner = useMemo(() => {
    if (!settings?.showUnformattedBanner) return false;
    if (doc.bannerDismissed) return false;
    return detectUnformatted(effectiveFormatKind, doc.currentText);
  }, [settings?.showUnformattedBanner, doc.bannerDismissed, effectiveFormatKind, doc.currentText]);

  const clearFormatDiagnostics = useCallback(() => {
    const model = editorRef.current?.getModel();
    if (model) {
      monaco.editor.setModelMarkers(model, "hammer-format", []);
    }
  }, []);

  const showFormatError = useCallback(
    (err: { line: number; column: number; message: string }) => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (model) {
        monaco.editor.setModelMarkers(model, "hammer-format", [
          {
            startLineNumber: Math.max(1, err.line),
            startColumn: Math.max(1, err.column),
            endLineNumber: Math.max(1, err.line),
            endColumn: Math.max(1, err.column + 2),
            message: err.message,
            severity: monaco.MarkerSeverity.Error,
          },
        ]);
        editor?.revealLineInCenter(Math.max(1, err.line));
        editor?.setPosition({
          lineNumber: Math.max(1, err.line),
          column: Math.max(1, err.column),
        });
      }
      useNotifications.getState().push(
        "error",
        t("format.syntaxError", {
          line: err.line,
          col: err.column,
          msg: err.message,
        }),
      );
    },
    [t],
  );

  const applyUndoableFullEdit = useCallback((newText: string) => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) {
      docRef.current.onChangeText(newText);
      return;
    }
    if (model.getValue() === newText) return;
    editor.pushUndoStop();
    editor.executeEdits("hammer-format", [
      {
        range: model.getFullModelRange(),
        text: newText,
        forceMoveMarkers: true,
      },
    ]);
    editor.pushUndoStop();
  }, []);

  const applyUndoableRangeEdit = useCallback(
    (range: monaco.IRange, newText: string) => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!editor || !model) return;
      if (model.getValueInRange(range) === newText) return;
      editor.pushUndoStop();
      editor.executeEdits("hammer-format", [
        {
          range,
          text: newText,
          forceMoveMarkers: true,
        },
      ]);
      editor.pushUndoStop();
    },
    [],
  );

  const shiftSelectionError = useCallback(
    (
      err: { line: number; column: number; message: string },
      sel: monaco.Selection,
    ) => ({
      line: sel.startLineNumber + Math.max(1, err.line) - 1,
      column:
        err.line <= 1 ? sel.startColumn + Math.max(1, err.column) - 1 : err.column,
      message: err.message,
    }),
    [],
  );

  const runFormat = useCallback(
    async (selectionOnly = false) => {
      if (docRef.current.content.readonly) return;
      clearFormatDiagnostics();
      const editor = editorRef.current;
      const model = editor?.getModel();
      const text = model ? model.getValue() : docRef.current.currentText;
      const sel = editor?.getSelection() ?? null;
      const hasSel = Boolean(sel && !sel.isEmpty() && model);

      // Resolve `.editorconfig` indent_size first (F-FMT-12), falling back to global settings.tabSize
      let effectiveTabSize = settings?.tabSize ?? 4;
      try {
        const ec = await api.formatResolveIndent(docRef.current.scope, docRef.current.relPath);
        if (ec.indentSize && ec.indentSize > 0) {
          effectiveTabSize = ec.indentSize;
        }
      } catch {
        // Ignore editorconfig lookup errors
      }

      // True in-place selection formatting for standalone JSON/JSONC/XML snippets
      // (works even inside .txt / multi-packet log / plaintext files)
      if (selectionOnly && hasSel && sel && model) {
        const selectedText = model.getValueInRange(sel);
        const lineText = model.getLineContent(sel.startLineNumber);
        const beforeSel = lineText.slice(0, Math.max(0, sel.startColumn - 1));
        const baseIndent = beforeSel.match(/^[ \t]*/)?.[0] ?? "";

        let snippetKind: "json" | "jsonc" | "xml" | null = null;
        if (
          effectiveFormatKind === "json" ||
          effectiveFormatKind === "jsonc" ||
          effectiveFormatKind === "xml"
        ) {
          snippetKind = effectiveFormatKind;
        } else if (!effectiveFormatKind) {
          const sniffed = sniffSnippetFormat(selectedText);
          if (sniffed) {
            snippetKind = sniffed;
          } else if (looksLikeJsonSnippet(selectedText)) {
            snippetKind = "json";
          } else if (looksLikeXmlSnippet(selectedText)) {
            snippetKind = "xml";
          } else {
            flashStatus(t("format.unsupportedFormat"));
            return;
          }
        }

        if (snippetKind) {
          const snippetOutcome = await formatSelectionSnippet({
            kind: snippetKind,
            selectedText,
            tabSize: effectiveTabSize,
            baseIndent,
          });
          if (snippetOutcome.ok && snippetOutcome.formatted !== undefined) {
            applyUndoableRangeEdit(sel, snippetOutcome.formatted);
            flashStatus(t("format.formatSelectionOk"));
            return;
          }
          // If the document itself has no formatKind (e.g. .txt), surface the snippet syntax error directly
          if (!effectiveFormatKind) {
            if (snippetOutcome.error) {
              showFormatError(shiftSelectionError(snippetOutcome.error, sel));
            } else {
              flashStatus(t("format.unsupportedFormat"));
            }
            return;
          }
        }
      }

      if (!effectiveFormatKind) {
        flashStatus(t("format.unsupportedFormat"));
        return;
      }

      let selectionRange: { start: number; end: number } | null = null;
      if (selectionOnly && hasSel && sel && model) {
        selectionRange = {
          start: model.getOffsetAt(sel.getStartPosition()),
          end: model.getOffsetAt(sel.getEndPosition()),
        };
      }

      const outcome = await formatDocument({
        kind: effectiveFormatKind,
        text,
        tabSize: effectiveTabSize,
        selectionRange,
      });

      if (!outcome.ok || outcome.formatted === undefined) {
        if (outcome.error) showFormatError(outcome.error);
        return;
      }

      applyUndoableFullEdit(outcome.formatted);
      flashStatus(
        outcome.usedFallbackFullDoc
          ? t("format.selectionFallback")
          : selectionOnly && selectionRange
            ? t("format.formatSelectionOk")
            : t("format.formattedOk"),
      );
    },
    [
      effectiveFormatKind,
      clearFormatDiagnostics,
      settings?.tabSize,
      showFormatError,
      applyUndoableFullEdit,
      applyUndoableRangeEdit,
      shiftSelectionError,
      flashStatus,
      t,
    ],
  );

  const runFormatRef = useRef(runFormat);
  runFormatRef.current = runFormat;

  const runMinify = useCallback(
    (preferSelection = false) => {
      if (docRef.current.content.readonly) return;
      clearFormatDiagnostics();
      const editor = editorRef.current;
      const model = editor?.getModel();
      const sel = editor?.getSelection() ?? null;
      const hasSel = Boolean(sel && !sel.isEmpty() && model);

      if (preferSelection && hasSel && sel && model) {
        const selectedText = model.getValueInRange(sel);
        const sniffed = sniffSnippetFormat(selectedText);
        let targetKind: "json" | "xml" | null = null;
        if (sniffed) {
          targetKind = sniffed;
        } else if (looksLikeJsonSnippet(selectedText)) {
          targetKind = "json";
        } else if (looksLikeXmlSnippet(selectedText)) {
          targetKind = "xml";
        } else if (effectiveFormatKind === "json" || effectiveFormatKind === "xml") {
          targetKind = effectiveFormatKind;
        }

        if (!targetKind) {
          flashStatus(t("format.unsupportedMinify"));
          return;
        }

        const outcome = minifySelectionSnippet({
          kind: targetKind,
          selectedText,
        });
        if (!outcome.ok || outcome.formatted === undefined) {
          if (outcome.error) {
            showFormatError(shiftSelectionError(outcome.error, sel));
          } else {
            flashStatus(t("format.unsupportedMinify"));
          }
          return;
        }
        applyUndoableRangeEdit(sel, outcome.formatted);
        flashStatus(t("format.minifySelectionOk"));
        return;
      }

      const text = editor?.getValue() ?? docRef.current.currentText;
      let docKind: "json" | "xml" | null = null;
      if (effectiveFormatKind === "json" || effectiveFormatKind === "xml") {
        docKind = effectiveFormatKind;
      } else {
        const sniffed = sniffSnippetFormat(text);
        if (sniffed) {
          docKind = sniffed;
        } else if (looksLikeJsonSnippet(text)) {
          docKind = "json";
        } else if (looksLikeXmlSnippet(text)) {
          docKind = "xml";
        }
      }

      if (!docKind) {
        flashStatus(t("format.unsupportedMinify"));
        return;
      }

      const outcome = minifyDocument(docKind, text);
      if (!outcome.ok || outcome.formatted === undefined) {
        if (outcome.error) showFormatError(outcome.error);
        return;
      }
      applyUndoableFullEdit(outcome.formatted);
      flashStatus(t("format.minifiedOk"));
    },
    [
      effectiveFormatKind,
      clearFormatDiagnostics,
      showFormatError,
      applyUndoableFullEdit,
      applyUndoableRangeEdit,
      shiftSelectionError,
      flashStatus,
      t,
    ],
  );

  const runMinifyRef = useRef(runMinify);
  runMinifyRef.current = runMinify;

  const runUrlTransform = useCallback(
    (mode: "encode" | "decode") => {
      if (docRef.current.content.readonly) return;
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!editor || !model) return;

      const transform = mode === "encode" ? urlEncodeText : urlDecodeText;
      const nonEmptySels = (editor.getSelections() ?? []).filter((s) => !s.isEmpty());

      if (nonEmptySels.length > 0) {
        const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
        let changed = false;
        for (const range of nonEmptySels) {
          const raw = model.getValueInRange(range);
          const out = transform(raw);
          if (!out.ok || out.result === undefined) {
            useNotifications
              .getState()
              .push(
                "error",
                mode === "encode"
                  ? t("format.urlEncodeError")
                  : t("format.urlDecodeError"),
              );
            return;
          }
          if (out.result !== raw) {
            changed = true;
            edits.push({
              range,
              text: out.result,
              forceMoveMarkers: true,
            });
          }
        }
        if (changed) {
          editor.pushUndoStop();
          editor.executeEdits("hammer-url-codec", edits);
          editor.pushUndoStop();
        }
        flashStatus(
          mode === "encode"
            ? t("format.urlEncodedSelectionOk")
            : t("format.urlDecodedSelectionOk"),
        );
        editor.focus();
        return;
      }

      const fullText = model.getValue();
      const out = transform(fullText);
      if (!out.ok || out.result === undefined) {
        useNotifications
          .getState()
          .push(
            "error",
            mode === "encode"
              ? t("format.urlEncodeError")
              : t("format.urlDecodeError"),
          );
        return;
      }
      applyUndoableFullEdit(out.result);
      flashStatus(
        mode === "encode" ? t("format.urlEncodedOk") : t("format.urlDecodedOk"),
      );
      editor.focus();
    },
    [applyUndoableFullEdit, flashStatus, t],
  );

  const runUrlTransformRef = useRef(runUrlTransform);
  runUrlTransformRef.current = runUrlTransform;

  const handleCopy = useCallback(async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const sels = (editor.getSelections() ?? []).filter((s) => !s.isEmpty());
    if (sels.length === 0) return;
    const copied = sels.map((s) => model.getValueInRange(s)).join("\n");
    try {
      await writeText(copied);
    } catch {
      try {
        await navigator.clipboard.writeText(copied);
      } catch {
        useNotifications.getState().push("warning", t("editor.clipboardWriteError"));
      }
    }
    editor.focus();
  }, [t]);

  const handleCut = useCallback(async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model || docRef.current.content.readonly) return;
    const sels = (editor.getSelections() ?? []).filter((s) => !s.isEmpty());
    if (sels.length === 0) return;
    const copied = sels.map((s) => model.getValueInRange(s)).join("\n");
    try {
      await writeText(copied);
    } catch {
      try {
        await navigator.clipboard.writeText(copied);
      } catch {
        useNotifications.getState().push("warning", t("editor.clipboardWriteError"));
        return;
      }
    }
    editor.pushUndoStop();
    editor.executeEdits(
      "hammer-cut",
      sels.map((range) => ({ range, text: "", forceMoveMarkers: true })),
    );
    editor.pushUndoStop();
    editor.focus();
  }, [t]);

  const handlePaste = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor || docRef.current.content.readonly) return;
    let clip = "";
    try {
      clip = (await readText()) ?? "";
    } catch {
      try {
        clip = await navigator.clipboard.readText();
      } catch {
        useNotifications.getState().push("warning", t("editor.clipboardReadError"));
        return;
      }
    }
    const sels = editor.getSelections();
    if (!sels || sels.length === 0) return;
    editor.pushUndoStop();
    editor.executeEdits(
      "hammer-paste",
      sels.map((range) => ({ range, text: clip, forceMoveMarkers: true })),
    );
    editor.pushUndoStop();
    editor.focus();
  }, [t]);

  const handleSelectAll = useCallback(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    editor.setSelection(model.getFullModelRange());
    editor.focus();
  }, []);

  const handleCompareClipboard = useCallback(async () => {
    try {
      const clip = await readText();
      const currentText =
        editorRef.current?.getModel()?.getValue() ?? docRef.current.currentText;
      docRef.current.onCompareClipboard?.(clip ?? "", currentText);
    } catch {
      useNotifications.getState().push("warning", t("editor.clipboardReadError"));
    }
  }, [t]);

  const handleCompareClipboardRef = useRef(handleCompareClipboard);
  handleCompareClipboardRef.current = handleCompareClipboard;

  const runValidate = useCallback(async () => {
    if (!effectiveFormatKind) return;
    clearFormatDiagnostics();
    const text = editorRef.current?.getValue() ?? docRef.current.currentText;
    const syncErr = validateSyntax(effectiveFormatKind, text);
    if (syncErr) {
      showFormatError(syncErr);
      return;
    }
    const res = await formatDocument({
      kind: effectiveFormatKind,
      text,
      tabSize: settings?.tabSize ?? 4,
    });
    if (!res.ok && res.error) {
      showFormatError(res.error);
    } else {
      flashStatus(t("format.validOk"));
    }
  }, [
    effectiveFormatKind,
    clearFormatDiagnostics,
    settings?.tabSize,
    showFormatError,
    flashStatus,
    t,
  ]);

  // Listen to global Ctrl+Alt+L trigger
  const lastFmtTriggerRef = useRef(formatTriggerNonce);
  useEffect(() => {
    if (formatTriggerNonce !== lastFmtTriggerRef.current) {
      lastFmtTriggerRef.current = formatTriggerNonce;
      void runFormat(false);
    }
  }, [formatTriggerNonce, runFormat]);

  // Mount SINGLE Monaco Editor instance ONCE (Spec 6.4)
  useEffect(() => {
    if (!editorHostRef.current) return;
    initMonaco();

    const curSettings = useAppConfigStore.getState().settings;
    const editor = monaco.editor.create(editorHostRef.current, {
      model: null,
      theme: getMonacoThemeName(curSettings?.theme),
      automaticLayout: true,
      fontFamily: curSettings?.fontFamily,
      fontSize: curSettings?.fontSize ?? 15,
      tabSize: curSettings?.tabSize ?? 4,
      wordWrap:
        (docRef.current.wordWrapOverride ?? Boolean(curSettings?.wordWrap))
          ? "on"
          : "off",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      glyphMargin: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 4,
      renderWhitespace: "selection",
      smoothScrolling: true,
      cursorBlinking: "smooth",
      contextmenu: false,
      unicodeHighlight: {
        ambiguousCharacters: Boolean(curSettings?.highlightAmbiguousCharacters),
      },
      readOnly: docRef.current.content.readonly,
    });

    editorRef.current = editor;
    decorationsRef.current = editor.createDecorationsCollection();

    // IDEA Keybindings inside Monaco (Spec Section 5)
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, () => {
      editor.trigger("hammer", "editor.action.deleteLines", null);
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, () => {
      editor.trigger("hammer", "editor.action.copyLinesDownAction", null);
    });
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ,
      () => {
        editor.trigger("hammer", "redo", null);
      },
    );
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL,
      () => {
        void runFormatRef.current(false);
      },
    );
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      void docRef.current.onSave();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyR, () => {
      editor.trigger("hammer", "editor.action.startFindReplaceAction", null);
    });

    // Register Hammer actions for Command Palette (F1); right-click menu is rendered via Hammer's frosted-glass ContextMenu
    editor.addAction({
      id: "hammer.formatDoc",
      label: t("format.formatDoc"),
      run: () => {
        void runFormatRef.current(false);
      },
    });
    editor.addAction({
      id: "hammer.formatSelection",
      label: t("format.formatSelection"),
      run: () => {
        void runFormatRef.current(true);
      },
    });
    editor.addAction({
      id: "hammer.minifyJson",
      label: t("format.minifyJson"),
      run: () => {
        runMinifyRef.current(true);
      },
    });
    editor.addAction({
      id: "hammer.urlEncode",
      label: t("format.urlEncode"),
      run: () => {
        runUrlTransformRef.current("encode");
      },
    });
    editor.addAction({
      id: "hammer.urlDecode",
      label: t("format.urlDecode"),
      run: () => {
        runUrlTransformRef.current("decode");
      },
    });
    editor.addAction({
      id: "hammer.toggleBlame",
      label: t("blame.toggle"),
      run: () => {
        void toggleBlameRef.current();
      },
    });
    editor.addAction({
      id: "hammer.showFileHistory",
      label: t("history.title"),
      run: () => {
        docRef.current.onOpenFileHistory?.();
      },
    });
    editor.addAction({
      id: "hammer.compareClipboard",
      label: t("m4.compareClipboard"),
      run: async () => {
        await handleCompareClipboardRef.current();
      },
    });

    setEditorLineHeight(editor.getOption(monaco.editor.EditorOption.lineHeight));

    const disposables = [
      editor.onContextMenu((e) => {
        e.event.preventDefault();
        e.event.stopPropagation();
        const curSel = editor.getSelection();
        if ((!curSel || curSel.isEmpty()) && e.target.position) {
          editor.setPosition(e.target.position);
        }
        setEditorContextMenu({
          x: e.event.browserEvent.clientX,
          y: e.event.browserEvent.clientY,
        });
      }),
      editor.onDidScrollChange((e) => {
        setEditorScrollTop(e.scrollTop);
        setEditorLineHeight(editor.getOption(monaco.editor.EditorOption.lineHeight));
      }),
      editor.onDidChangeModelContent(() => {
        if (suppressChangeRef.current) return;
        const m = editor.getModel();
        if (m) {
          docRef.current.onChangeText(m.getValue());
        }
      }),
      editor.onDidChangeCursorPosition((e) => {
        docRef.current.onChangeCursor(
          e.position.lineNumber,
          e.position.column,
          editor.getScrollTop(),
        );
      }),
      editor.onDidChangeCursorSelection((e) => {
        setHasSelection(!e.selection.isEmpty());
      }),
      editor.onDidScrollChange((e) => {
        const maxScroll = Math.max(1, e.scrollHeight - editor.getLayoutInfo().height);
        setMdScrollFraction(e.scrollTop / maxScroll);
        const pos = editor.getPosition();
        if (pos && e.scrollTopChanged) {
          docRef.current.onChangeCursor(pos.lineNumber, pos.column, e.scrollTop);
        }
      }),
      editor.onMouseDown((e) => {
        if (e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) {
          const line = e.target.position?.lineNumber;
          if (!line) return;
          const marker = latestMarkersRef.current.find(
            (m) => line >= m.startLine && line <= m.endLine,
          );
          if (marker) {
            const top = Math.max(
              8,
              editor.getTopForLineNumber(marker.startLine) - editor.getScrollTop(),
            );
            setActiveMarkerPopup({ marker, top });
          }
        } else {
          setActiveMarkerPopup(null);
        }
      }),
    ];

    return () => {
      if (activeUriStrRef.current) {
        saveModelViewState(activeUriStrRef.current, editor.saveViewState());
      }
      disposables.forEach((d) => d.dispose());
      editor.setModel(null);
      editor.dispose();
      editorRef.current = null;
      decorationsRef.current = null;
      activeUriStrRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Swap Monaco model when `modelUri` changes, saving/restoring viewState (Spec 6.4)
  const modelUriStr = doc.modelUri.toString();
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    if (activeUriStrRef.current && activeUriStrRef.current !== modelUriStr) {
      saveModelViewState(activeUriStrRef.current, editor.saveViewState());
    }

    const nextModel = getOrCreateModel(doc.modelUri, doc.currentText, monacoLang);
    if (nextModel.getValue() !== doc.currentText) {
      suppressChangeRef.current = true;
      nextModel.setValue(doc.currentText);
      suppressChangeRef.current = false;
    }

    suppressChangeRef.current = true;
    editor.setModel(nextModel);
    suppressChangeRef.current = false;
    activeUriStrRef.current = modelUriStr;
    setActiveMarkerPopup(null);
    setFormatMenuOpen(false);
    decorationsRef.current = editor.createDecorationsCollection();

    const savedState = getModelViewState(modelUriStr);
    if (savedState) {
      editor.restoreViewState(savedState);
    } else {
      editor.setPosition({
        lineNumber: Math.max(1, doc.cursorLine),
        column: Math.max(1, doc.cursorCol),
      });
      if (doc.initialScrollTop && doc.initialScrollTop > 0) {
        editor.setScrollTop(doc.initialScrollTop);
      } else {
        editor.revealLineInCenterIfOutsideViewport(Math.max(1, doc.cursorLine));
      }
      if ("file" in doc.scope && doc.content.absPath === "" && doc.currentText === "") {
        editor.focus();
      }
    }
  }, [modelUriStr]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep active model synced when external reload / format updates `doc.currentText`
  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model || model.uri.toString() !== modelUriStr) return;
    if (model.getValue() !== doc.currentText) {
      const pos = editor.getPosition();
      const scrollTop = editor.getScrollTop();
      suppressChangeRef.current = true;
      model.setValue(doc.currentText);
      suppressChangeRef.current = false;
      if (pos) editor.setPosition(pos);
      editor.setScrollTop(scrollTop);
    }
  }, [doc.currentText, modelUriStr]);

  // Update language dynamically
  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (model && model.uri.toString() === modelUriStr) {
      monaco.editor.setModelLanguage(model, monacoLang);
    }
  }, [monacoLang, modelUriStr]);

  // Update settings, theme, per-file wordWrap & readonly dynamically
  useEffect(() => {
    monaco.editor.setTheme(getMonacoThemeName(settings?.theme));
    editorRef.current?.updateOptions({
      fontFamily: settings?.fontFamily,
      fontSize: settings?.fontSize ?? 15,
      tabSize: settings?.tabSize ?? 4,
      wordWrap: effectiveWordWrap ? "on" : "off",
      unicodeHighlight: {
        ambiguousCharacters: Boolean(settings?.highlightAmbiguousCharacters),
      },
      readOnly: doc.content.readonly,
    });
  }, [settings, effectiveWordWrap, doc.content.readonly]);

  // Jump to pending line/column (from search or F4)
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !doc.pendingJump) return;
    const { line, column = 1 } = doc.pendingJump;
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column });
    editor.focus();
  }, [doc.pendingJump]);

  // Compute Git Gutter Line Markers ONLY for Git projects (F-ED-08 & Spec 4.11)
  const projectId = "project" in doc.scope ? doc.scope.project : null;
  useEffect(() => {
    if (!doc.gitAvailable || !projectId) {
      latestMarkersRef.current = [];
      setLineMarkers([]);
      setActiveMarkerPopup(null);
      return;
    }
    const timer = setTimeout(() => {
      void api
        .gitLineMarkers(projectId, doc.relPath, doc.currentText)
        .then((markers) => {
          latestMarkersRef.current = markers;
          setLineMarkers(markers);
        })
        .catch(() => {
          latestMarkersRef.current = [];
          setLineMarkers([]);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [projectId, doc.relPath, doc.currentText, doc.gitAvailable, doc.gitHeadOid]);

  // Render Gutter Decorations in Monaco
  useEffect(() => {
    if (!decorationsRef.current) return;
    const decs: monaco.editor.IModelDeltaDecoration[] = lineMarkers.map((m) => ({
      range: new monaco.Range(m.startLine, 1, m.endLine, 1),
      options: {
        isWholeLine: true,
        linesDecorationsClassName:
          m.kind === "added"
            ? "hm-gutter-added"
            : m.kind === "deleted"
              ? "hm-gutter-deleted"
              : "hm-gutter-modified",
      },
    }));
    decorationsRef.current.set(decs);
  }, [lineMarkers, modelUriStr]);

  const rollbackGutterMarker = (marker: LineMarker) => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const lines = model.getValue().split("\n");

    if (marker.kind === "added") {
      const startIdx = Math.max(0, marker.startLine - 1);
      const count = marker.endLine - marker.startLine + 1;
      lines.splice(startIdx, count);
    } else if (marker.kind === "deleted") {
      const insertAt = marker.originalStart === 0 ? 0 : Math.min(lines.length, marker.startLine);
      const origLines = marker.originalText ? marker.originalText.split("\n") : [];
      lines.splice(insertAt, 0, ...origLines);
    } else {
      const startIdx = Math.max(0, marker.startLine - 1);
      const count = marker.endLine - marker.startLine + 1;
      const origLines = marker.originalText ? marker.originalText.split("\n") : [];
      lines.splice(startIdx, count, ...origLines);
    }

    applyUndoableFullEdit(lines.join("\n"));
    setActiveMarkerPopup(null);
  };

  const navigateMarker = (delta: number) => {
    if (!activeMarkerPopup || lineMarkers.length === 0) return;
    const idx = lineMarkers.findIndex((m) => m.id === activeMarkerPopup.marker.id);
    const nextIdx = (idx + delta + lineMarkers.length) % lineMarkers.length;
    const next = lineMarkers[nextIdx];
    const editor = editorRef.current;
    if (editor) {
      editor.revealLineInCenter(next.startLine);
      const top = Math.max(8, editor.getTopForLineNumber(next.startLine) - editor.getScrollTop());
      setActiveMarkerPopup({ marker: next, top });
    }
  };

  const showEditor = !isMd || doc.markdownMode !== "preview";
  const showMdPreview = isMd && doc.markdownMode !== "source";

  const showGitActions = Boolean(doc.gitAvailable && doc.relPath);
  const showSvgToggle = Boolean(doc.content.isSvg && doc.onToggleSvgMode);
  const hasToolbarActions = showGitActions || showSvgToggle || isMd || showFormatButton;
  const isDocked = Boolean(toolbarHost);

  const editorContextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!editorContextMenu) return [];
    const editor = editorRef.current;
    const model = editor?.getModel();
    const sel = editor?.getSelection();
    const hasSel = Boolean(sel && !sel.isEmpty() && model);
    const selectedText = hasSel && sel && model ? model.getValueInRange(sel) : "";
    const readonly = doc.content.readonly;

    const selSniffed = hasSel ? sniffSnippetFormat(selectedText) : null;
    const selLooksJson = hasSel && looksLikeJsonSnippet(selectedText);
    const selLooksXml = hasSel && looksLikeXmlSnippet(selectedText);

    const canFormatDoc = !readonly && Boolean(effectiveFormatKind);
    const canFormatSelection =
      !readonly &&
      hasSel &&
      (Boolean(effectiveFormatKind) ||
        selSniffed !== null ||
        selLooksJson ||
        selLooksXml);

    const showMinifyItem =
      effectiveFormatKind === "json" ||
      effectiveFormatKind === "xml" ||
      effectiveFormatKind === null ||
      selSniffed === "json" ||
      selSniffed === "xml" ||
      selLooksJson;

    const canMinifyNow =
      !readonly &&
      (hasSel
        ? effectiveFormatKind === "json" ||
          effectiveFormatKind === "xml" ||
          selSniffed !== null ||
          selLooksJson ||
          selLooksXml
        : effectiveFormatKind === "json" || effectiveFormatKind === "xml");

    const minifyLabel =
      effectiveFormatKind === "xml" && !selLooksJson && selSniffed !== "json"
        ? t("format.minify")
        : t("format.minifyJson");

    const onSetWordWrap = doc.onSetWordWrap;
    const items: ContextMenuItem[] = [
      {
        id: "cut",
        label: t("editor.cut"),
        shortcut: "Ctrl+X",
        disabled: readonly || !hasSel,
        onClick: () => void handleCut(),
      },
      {
        id: "copy",
        label: t("editor.copy"),
        shortcut: "Ctrl+C",
        disabled: !hasSel,
        onClick: () => void handleCopy(),
      },
      {
        id: "paste",
        label: t("editor.paste"),
        shortcut: "Ctrl+V",
        disabled: readonly,
        onClick: () => void handlePaste(),
      },
      {
        id: "select-all",
        label: t("editor.selectAll"),
        shortcut: "Ctrl+A",
        disabled: !model,
        onClick: handleSelectAll,
      },
      ...(onSetWordWrap
        ? [
            { id: "sep-view", separator: true },
            {
              id: "toggle-word-wrap",
              label: t("editor.wordWrap"),
              checked: effectiveWordWrap,
              onClick: () => {
                onSetWordWrap(!effectiveWordWrap);
                editor?.focus();
              },
            },
          ]
        : []),
      { id: "sep-format", separator: true },
      {
        id: "format-doc",
        label: t("format.formatDocLabel"),
        shortcut: "Ctrl+Alt+L",
        disabled: !canFormatDoc,
        onClick: () => void runFormat(false),
      },
      {
        id: "format-selection",
        label: t("format.formatSelection"),
        disabled: !canFormatSelection,
        onClick: () => void runFormat(true),
      },
    ];

    if (showMinifyItem) {
      items.push({
        id: "minify-json",
        label: minifyLabel,
        disabled: !canMinifyNow,
        onClick: () => runMinify(true),
      });
    }

    items.push(
      {
        id: "url-encode",
        label: t("format.urlEncode"),
        disabled: readonly || !model,
        onClick: () => runUrlTransform("encode"),
      },
      {
        id: "url-decode",
        label: t("format.urlDecode"),
        disabled: readonly || !model,
        onClick: () => runUrlTransform("decode"),
      },
      {
        id: "change-all",
        label: t("editor.changeAllOccurrences"),
        shortcut: "Ctrl+F2",
        disabled: readonly,
        onClick: () => {
          editor?.focus();
          editor?.trigger("hammer", "editor.action.changeAll", null);
        },
      },
    );

    const compareAndGitItems: ContextMenuItem[] = [];
    if (doc.onCompareClipboard) {
      compareAndGitItems.push({
        id: "compare-clipboard",
        label: t("m4.compareClipboard"),
        onClick: () => void handleCompareClipboard(),
      });
    }
    if (showGitActions) {
      compareAndGitItems.push({
        id: "toggle-blame",
        label: blameOpen ? t("blame.close") : t("blame.toggle"),
        onClick: () => void toggleBlame(),
      });
      const openFileHistory = doc.onOpenFileHistory;
      if (openFileHistory) {
        compareAndGitItems.push({
          id: "file-history",
          label: t("history.title"),
          onClick: () => openFileHistory(),
        });
      }
    }

    if (compareAndGitItems.length > 0) {
      items.push({ id: "sep-git", separator: true }, ...compareAndGitItems);
    }

    items.push(
      { id: "sep-tools", separator: true },
      {
        id: "command-palette",
        label: t("editor.commandPalette"),
        shortcut: "F1",
        onClick: () => {
          editor?.focus();
          editor?.trigger("hammer", "editor.action.quickCommand", null);
        },
      },
    );

    return items;
  }, [
    editorContextMenu,
    doc.content.readonly,
    doc.onSetWordWrap,
    doc.onCompareClipboard,
    doc.onOpenFileHistory,
    effectiveFormatKind,
    effectiveWordWrap,
    showGitActions,
    blameOpen,
    handleCut,
    handleCopy,
    handlePaste,
    handleSelectAll,
    runFormat,
    runMinify,
    runUrlTransform,
    handleCompareClipboard,
    toggleBlame,
    t,
  ]);

  const actionBarContent = hasToolbarActions ? (
    <div
      data-testid="editor-action-bar"
      data-docked={isDocked ? "true" : "false"}
      style={
        isDocked
          ? {
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              flexShrink: 0,
              position: "relative",
            }
          : {
              position: "absolute",
              top: 8,
              right: 16,
              zIndex: 40,
              display: "flex",
              alignItems: "center",
              gap: 6,
              opacity: formatMenuOpen ? 1 : 0.88,
              transition: "opacity 0.15s",
            }
      }
      onMouseEnter={(e) => {
        if (!isDocked) e.currentTarget.style.opacity = "1";
      }}
      onMouseLeave={(e) => {
        if (!isDocked && !formatMenuOpen) e.currentTarget.style.opacity = "0.88";
      }}
    >
      {showGitActions && (
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className={`hm-btn${blameOpen ? " hm-btn-primary" : ""}`}
            style={{
              height: 26,
              background: blameOpen ? undefined : isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
            }}
            title={t("blame.toggle")}
            onClick={() => void toggleBlame()}
          >
            <UserCheck size={13} />
            <span>{blameOpen ? t("blame.close") : "追溯"}</span>
          </button>
          {doc.onOpenFileHistory && (
            <button
              type="button"
              className="hm-icon-btn"
              style={{
                width: 26,
                height: 26,
                background: isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
                border: `1px solid ${isDocked ? "var(--border-subtle)" : "var(--border-strong)"}`,
              }}
              title={t("history.title")}
              onClick={() => doc.onOpenFileHistory?.()}
            >
              <History size={13} />
            </button>
          )}
        </div>
      )}

      {showSvgToggle && (
        <button
          type="button"
          className="hm-btn"
          style={{
            height: 26,
            background: isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
          }}
          onClick={() => void doc.onToggleSvgMode?.()}
        >
          <ImageIcon size={13} />
          {t("editor.viewImage")}
        </button>
      )}

      {isMd && showMdPreview && (
        <div
          data-testid="md-outline-toggle-wrap"
          style={{
            display: "inline-flex",
            alignItems: "center",
            background: isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
            backdropFilter: isDocked ? undefined : "var(--glass-blur)",
            WebkitBackdropFilter: isDocked ? undefined : "var(--glass-blur)",
            border: `1px solid ${isDocked ? "var(--border-subtle)" : "var(--border-strong)"}`,
            borderRadius: "var(--radius-control)",
            padding: 2,
            boxShadow: isDocked ? "var(--shadow-btn)" : "var(--shadow-popover)",
          }}
        >
          <button
            type="button"
            data-testid="md-outline-toggle"
            className={`hm-icon-btn${mdOutlineOpen ? " active" : ""}`}
            style={{ width: 24, height: 22 }}
            title={t("editor.mdToggleOutline")}
            aria-label={t("editor.mdToggleOutline")}
            aria-pressed={mdOutlineOpen}
            onClick={toggleMdOutline}
          >
            <ListTree size={13} />
          </button>
        </div>
      )}

      {isMd && (
        <div
          data-testid="md-mode-switcher"
          style={{
            display: "inline-flex",
            alignItems: "center",
            background: isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
            backdropFilter: isDocked ? undefined : "var(--glass-blur)",
            WebkitBackdropFilter: isDocked ? undefined : "var(--glass-blur)",
            border: `1px solid ${isDocked ? "var(--border-subtle)" : "var(--border-strong)"}`,
            borderRadius: "var(--radius-control)",
            padding: 2,
            gap: 2,
            boxShadow: isDocked ? "var(--shadow-btn)" : "var(--shadow-popover)",
          }}
        >
          <button
            type="button"
            className={`hm-icon-btn${doc.markdownMode === "source" ? " active" : ""}`}
            style={{ width: 24, height: 22 }}
            title={t("editor.mdModeSource")}
            onClick={() => doc.onSetMarkdownMode("source")}
          >
            <FileCode size={13} />
          </button>
          <button
            type="button"
            className={`hm-icon-btn${doc.markdownMode === "split" ? " active" : ""}`}
            style={{ width: 24, height: 22 }}
            title={t("editor.mdModeSplit")}
            onClick={() => doc.onSetMarkdownMode("split")}
          >
            <Columns2 size={13} />
          </button>
          <button
            type="button"
            className={`hm-icon-btn${doc.markdownMode === "preview" ? " active" : ""}`}
            style={{ width: 24, height: 22 }}
            title={t("editor.mdModePreview")}
            onClick={() => doc.onSetMarkdownMode("preview")}
          >
            <Eye size={13} />
          </button>
        </div>
      )}

      {showFormatButton && (
        <div
          ref={formatMenuRef}
          data-testid="editor-format-controls"
          style={{ position: "relative", display: "inline-flex" }}
        >
          <button
            type="button"
            className="hm-btn"
            style={{
              height: 26,
              borderTopRightRadius: 0,
              borderBottomRightRadius: 0,
              background: isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
              borderColor: isDocked ? "var(--border-subtle)" : "var(--border-strong)",
              color: "var(--text-bright)",
            }}
            onClick={() => void runFormat(false)}
            title={t("format.formatDoc")}
          >
            <Braces size={13} color="var(--accent)" />
            <span>
              {sniffedFormat
                ? t("format.formatAsBtn", { lang: sniffedFormat.toUpperCase() })
                : t("format.formatBtn")}
            </span>
          </button>
          <button
            type="button"
            className="hm-btn"
            style={{
              height: 26,
              padding: "0 5px",
              borderLeft: "none",
              borderTopLeftRadius: 0,
              borderBottomLeftRadius: 0,
              background: isDocked ? "var(--bg-elevated)" : "var(--bg-floating)",
              borderColor: isDocked ? "var(--border-subtle)" : "var(--border-strong)",
            }}
            onClick={() => setFormatMenuOpen((v) => !v)}
          >
            <ChevronDown size={13} />
          </button>

          {formatMenuOpen && (
            <div
              className="hm-menu"
              style={{ position: "absolute", right: 0, top: 30, minWidth: 185 }}
            >
              <button
                type="button"
                className="hm-menu-item"
                onClick={() => {
                  setFormatMenuOpen(false);
                  void runFormat(false);
                }}
              >
                <span>{t("format.formatDoc")}</span>
              </button>
              <button
                type="button"
                className="hm-menu-item"
                disabled={!hasSelection}
                onClick={() => {
                  setFormatMenuOpen(false);
                  void runFormat(true);
                }}
              >
                <span>{t("format.formatSelection")}</span>
              </button>
              {canMinify && (
                <button
                  type="button"
                  className="hm-menu-item"
                  onClick={() => {
                    setFormatMenuOpen(false);
                    runMinify();
                  }}
                >
                  <span>{t("format.minify")}</span>
                </button>
              )}
              <div className="hm-menu-sep" />
              <button
                type="button"
                className="hm-menu-item"
                onClick={() => {
                  setFormatMenuOpen(false);
                  void runValidate();
                }}
              >
                <span>{t("format.validate")}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative" }}>
      {toolbarHost && actionBarContent ? createPortal(actionBarContent, toolbarHost) : null}

      {doc.deletedExternally && (
        <div
          style={{
            padding: "5px 12px",
            background: "var(--danger-bg)",
            borderBottom: "1px solid var(--danger-border)",
            color: "var(--danger-text)",
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <AlertTriangle size={14} />
          <span>{t("editor.deletedExternally")}</span>
        </div>
      )}

      {showUnformattedBanner && effectiveFormatKind && (
        <div
          style={{
            padding: "6px 12px",
            background: "var(--info-bg)",
            borderBottom: "1px solid var(--info-border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 12,
            color: "var(--text-bright)",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={14} color="var(--accent)" />
            <span>{t("format.bannerText")}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              style={{ height: 22, padding: "0 10px" }}
              onClick={() => void runFormat(false)}
            >
              {t("format.bannerFormat")}
            </button>
            <button
              type="button"
              className="hm-btn"
              style={{ height: 22 }}
              onClick={() => void doc.onDismissFormatBanner(false)}
            >
              {t("format.bannerIgnore")}
            </button>
            <button
              type="button"
              className="hm-btn hm-btn-ghost"
              style={{ height: 22 }}
              onClick={() => void doc.onDismissFormatBanner(true)}
            >
              {t("format.bannerNeverShow")}
            </button>
          </div>
        </div>
      )}

      <div style={{ flex: 1, display: "flex", minHeight: 0, position: "relative" }}>
        {!toolbarHost && actionBarContent}

        {/* Single Monaco Container + Optional Git Blame (Annotate) Gutter (F-ADV-05) */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: showEditor ? "flex" : "none",
            position: "relative",
            borderRight: showMdPreview ? "1px solid var(--border-subtle)" : "none",
            overflow: "hidden",
          }}
        >
          {blameOpen && doc.gitAvailable && blameLines.length > 0 && (() => {
            const times = blameLines.filter((b) => !b.isUncommitted && b.authorTime > 0).map((b) => b.authorTime);
            const minT = times.length ? Math.min(...times) : 0;
            const maxT = times.length ? Math.max(...times) : 1;
            const span = Math.max(1, maxT - minT);
            return (
              <div
                style={{
                  width: 175,
                  height: "100%",
                  overflow: "hidden",
                  background: "var(--bg-panel-sub)",
                  borderRight: "1px solid var(--border-subtle)",
                  position: "relative",
                  flexShrink: 0,
                  fontSize: 11,
                  fontFamily: "var(--font-mono)",
                }}
              >
                <div style={{ transform: `translateY(${-editorScrollTop}px)` }}>
                  {blameLines.map((bl) => {
                    const ratio = bl.isUncommitted ? 1 : (bl.authorTime - minT) / span;
                    const dateStr = bl.isUncommitted
                      ? "未提交"
                      : new Date(bl.authorTime * 1000).toISOString().slice(0, 10);
                    const bgAlpha = 0.05 + ratio * 0.22;
                    return (
                      <div
                        key={bl.lineNumber}
                        onClick={() => {
                          if (!bl.isUncommitted) doc.onJumpToLogCommit?.(bl.sha);
                        }}
                        title={`${bl.shortSha} · ${bl.author} (${dateStr})\n${bl.summary}\n${
                          bl.isUncommitted ? "" : t("blame.jumpToLog", { sha: bl.shortSha })
                        }`}
                        style={{
                          height: editorLineHeight,
                          lineHeight: `${editorLineHeight}px`,
                          padding: "0 6px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 4,
                          background: bl.isUncommitted
                            ? "rgba(89, 168, 105, 0.16)"
                            : `rgba(53, 116, 240, ${bgAlpha.toFixed(2)})`,
                          color: "var(--text-secondary)",
                          cursor: bl.isUncommitted ? "default" : "pointer",
                          overflow: "hidden",
                          whiteSpace: "nowrap",
                        }}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          {bl.author}
                        </span>
                        <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>
                          {dateStr}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <div ref={editorHostRef} style={{ flex: 1, minWidth: 0, height: "100%" }} />

          {activeMarkerPopup && doc.gitAvailable && (
            <div
              style={{
                position: "absolute",
                left: 56,
                top: Math.min(activeMarkerPopup.top, 380),
                width: 480,
                maxWidth: "calc(100% - 80px)",
                background: "var(--bg-floating)",
                backdropFilter: "var(--glass-blur-strong)",
                WebkitBackdropFilter: "var(--glass-blur-strong)",
                border: "1px solid var(--border-strong)",
                borderRadius: "var(--radius-card)",
                boxShadow: "var(--shadow-popover), var(--glass-highlight)",
                zIndex: 100,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "4px 8px",
                  background: "var(--bg-panel-header)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <button
                    type="button"
                    className="hm-icon-btn"
                    title={t("editor.gutterPrevChange")}
                    onClick={() => navigateMarker(-1)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="hm-icon-btn"
                    title={t("editor.gutterNextChange")}
                    onClick={() => navigateMarker(1)}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="hm-btn hm-btn-ghost"
                    style={{ height: 22, padding: "0 6px" }}
                    onClick={() => rollbackGutterMarker(activeMarkerPopup.marker)}
                  >
                    <RotateCcw size={12} />
                    {t("editor.gutterRollback")}
                  </button>
                  {doc.onOpenDiff && (
                    <button
                      type="button"
                      className="hm-btn hm-btn-ghost"
                      style={{ height: 22, padding: "0 6px" }}
                      onClick={() => {
                        setActiveMarkerPopup(null);
                        doc.onOpenDiff?.();
                      }}
                    >
                      <GitCompare size={12} />
                      {t("editor.gutterShowDiff")}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="hm-icon-btn"
                  onClick={() => setActiveMarkerPopup(null)}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ padding: 10, maxHeight: 220, overflow: "auto" }}>
                {activeMarkerPopup.marker.kind === "added" ? (
                  <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                    {t("editor.gutterAddedBlock")}
                  </div>
                ) : (
                  <>
                    <div
                      style={{
                        fontSize: 11,
                        color: "var(--text-muted)",
                        marginBottom: 4,
                      }}
                    >
                      {t("editor.gutterOriginalContent")}
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        padding: 8,
                        background: "var(--bg-code)",
                        border: "1px solid var(--border-subtle)",
                        borderRadius: 4,
                        fontFamily: "var(--font-mono)",
                        fontSize: 12,
                        color: "var(--text-bright)",
                        whiteSpace: "pre-wrap",
                        userSelect: "text",
                      }}
                    >
                      {activeMarkerPopup.marker.originalText}
                    </pre>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Markdown Live Preview */}
        {showMdPreview && (
          <div style={{ flex: 1, minWidth: 0, height: "100%" }}>
            <MarkdownPreview
              scope={doc.scope}
              relPath={doc.relPath}
              text={doc.currentText}
              scrollFraction={doc.markdownMode === "split" ? mdScrollFraction : undefined}
              outlineOpen={mdOutlineOpen}
              onCloseOutline={closeMdOutline}
              onSelectHeadingLine={
                doc.markdownMode === "split" ? jumpEditorToLine : undefined
              }
            />
          </div>
        )}
      </div>
      {editorContextMenu && (
        <ContextMenu
          x={editorContextMenu.x}
          y={editorContextMenu.y}
          items={editorContextMenuItems}
          onClose={() => setEditorContextMenu(null)}
        />
      )}
    </div>
  );
};
