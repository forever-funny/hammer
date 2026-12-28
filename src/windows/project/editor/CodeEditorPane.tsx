import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import * as monaco from "monaco-editor";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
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
  RotateCcw,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { BlameLine, FileContent, LineMarker, Scope } from "@/ipc/types";
import {
  detectLanguageByPath,
  getLanguageById,
  getMonacoLanguageId,
  isMarkdownPath,
} from "@/features/language/detect";
import {
  detectUnformatted,
  formatDocument,
  minifyDocument,
  sniffContentFormat,
  validateSyntax,
  type FormatKind,
} from "@/features/format";
import { initMonaco } from "@/theme/monacoTheme";
import { getMonacoThemeName } from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";
import { useNotifications } from "@/stores/notifications";
import { MarkdownPreview } from "@/windows/project/viewers/MarkdownPreview";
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
  onToggleSvgMode?: () => Promise<void> | void;
  onDismissFormatBanner: (permanently?: boolean) => Promise<void> | void;
  onOpenDiff?: () => void;
  onJumpToLogCommit?: (sha: string) => void;
  onOpenFileHistory?: () => void;
  onCompareClipboard?: (clipboardText: string) => void;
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
  const [hasSelection, setHasSelection] = useState(false);
  const [lineMarkers, setLineMarkers] = useState<LineMarker[]>([]);
  const [activeMarkerPopup, setActiveMarkerPopup] = useState<{
    marker: LineMarker;
    top: number;
  } | null>(null);
  const [mdScrollFraction, setMdScrollFraction] = useState<number>(0);
  const [blameOpen, setBlameOpen] = useState(false);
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

  // Reset blame & format menu when switching file
  useEffect(() => {
    setBlameOpen(false);
    setBlameLines([]);
    setFormatMenuOpen(false);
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

  const runFormat = useCallback(
    async (selectionOnly = false) => {
      if (!effectiveFormatKind) return;
      clearFormatDiagnostics();
      const editor = editorRef.current;
      const model = editor?.getModel();
      const text = model ? model.getValue() : docRef.current.currentText;

      let selectionRange: { start: number; end: number } | null = null;
      if (selectionOnly && editor && model) {
        const sel = editor.getSelection();
        if (sel && !sel.isEmpty()) {
          selectionRange = {
            start: model.getOffsetAt(sel.getStartPosition()),
            end: model.getOffsetAt(sel.getEndPosition()),
          };
        }
      }

      // Resolve `.editorconfig` indent_size first (F-FMT-12), falling back to global settings.tabSize
      let effectiveTabSize = settings?.tabSize ?? 2;
      try {
        const ec = await api.formatResolveIndent(docRef.current.scope, docRef.current.relPath);
        if (ec.indentSize && ec.indentSize > 0) {
          effectiveTabSize = ec.indentSize;
        }
      } catch {
        // Ignore editorconfig lookup errors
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
        outcome.usedFallbackFullDoc ? t("format.selectionFallback") : t("format.formattedOk"),
      );
    },
    [
      effectiveFormatKind,
      clearFormatDiagnostics,
      settings?.tabSize,
      showFormatError,
      applyUndoableFullEdit,
      flashStatus,
      t,
    ],
  );

  const runFormatRef = useRef(runFormat);
  runFormatRef.current = runFormat;

  const runMinify = useCallback(() => {
    if (!effectiveFormatKind) return;
    clearFormatDiagnostics();
    const text = editorRef.current?.getValue() ?? docRef.current.currentText;
    const outcome = minifyDocument(effectiveFormatKind, text);
    if (!outcome.ok || outcome.formatted === undefined) {
      if (outcome.error) showFormatError(outcome.error);
      return;
    }
    applyUndoableFullEdit(outcome.formatted);
    flashStatus(t("format.minifiedOk"));
  }, [
    effectiveFormatKind,
    clearFormatDiagnostics,
    showFormatError,
    applyUndoableFullEdit,
    flashStatus,
    t,
  ]);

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
      tabSize: settings?.tabSize ?? 2,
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
      tabSize: curSettings?.tabSize ?? 2,
      wordWrap: curSettings?.wordWrap ? "on" : "off",
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      glyphMargin: false,
      lineDecorationsWidth: 12,
      renderWhitespace: "selection",
      smoothScrolling: true,
      cursorBlinking: "smooth",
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

    editor.addAction({
      id: "hammer.formatDoc",
      label: t("format.formatDoc"),
      contextMenuGroupId: "1_modification",
      contextMenuOrder: 1,
      run: () => {
        void runFormatRef.current(false);
      },
    });
    editor.addAction({
      id: "hammer.formatSelection",
      label: t("format.formatSelection"),
      contextMenuGroupId: "1_modification",
      contextMenuOrder: 2,
      run: () => {
        void runFormatRef.current(true);
      },
    });
    editor.addAction({
      id: "hammer.toggleBlame",
      label: t("blame.toggle"),
      contextMenuGroupId: "9_cutcopypaste",
      contextMenuOrder: 20,
      run: () => {
        void toggleBlameRef.current();
      },
    });
    editor.addAction({
      id: "hammer.showFileHistory",
      label: t("history.title"),
      contextMenuGroupId: "9_cutcopypaste",
      contextMenuOrder: 21,
      run: () => {
        docRef.current.onOpenFileHistory?.();
      },
    });
    editor.addAction({
      id: "hammer.compareClipboard",
      label: t("m4.compareClipboard"),
      contextMenuGroupId: "9_cutcopypaste",
      contextMenuOrder: 22,
      run: async () => {
        try {
          const clip = await readText();
          docRef.current.onCompareClipboard?.(clip ?? "");
        } catch {
          useNotifications.getState().push("warning", "无法读取剪贴板文本");
        }
      },
    });

    setEditorLineHeight(editor.getOption(monaco.editor.EditorOption.lineHeight));

    const disposables = [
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

  // Update settings, theme & readonly dynamically
  useEffect(() => {
    monaco.editor.setTheme(getMonacoThemeName(settings?.theme));
    editorRef.current?.updateOptions({
      fontFamily: settings?.fontFamily,
      fontSize: settings?.fontSize ?? 15,
      tabSize: settings?.tabSize ?? 2,
      wordWrap: settings?.wordWrap ? "on" : "off",
      readOnly: doc.content.readonly,
    });
  }, [settings, doc.content.readonly]);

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
            />
          </div>
        )}
      </div>
    </div>
  );
};
