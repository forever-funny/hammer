import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as monaco from "monaco-editor";
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  ChevronsRight,
  Columns2,
  ExternalLink,
  FoldVertical,
  Link2,
  Rows2,
  Save,
  X,
} from "lucide-react";
import { api, parseAppError, toAssetUrl } from "@/ipc/client";
import type { DiffHunk, IgnoreWhitespace } from "@/ipc/types";
import { detectLanguageByPath, getMonacoLanguageId } from "@/features/language/detect";
import { useStore } from "zustand";
import { initMonaco } from "@/theme/monacoTheme";
import { getMonacoThemeName } from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";
import type { DiffTab, ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";

interface Props {
  store: ProjectStoreApi;
  tab: DiffTab;
  navSignal: { dir: 1 | -1; nonce: number } | null;
  isStandalone?: boolean;
}

interface RibbonGeom {
  hunk: DiffHunk;
  lTop: number;
  lBot: number;
  rTop: number;
  rBot: number;
  midY: number;
}

const GUTTER_WIDTH = 38;

function colorForHunk(kind: DiffHunk["kind"]): { fill: string; stroke: string } {
  if (kind === "insert") {
    return { fill: "var(--diff-insert-ribbon)", stroke: "var(--diff-insert-stroke)" };
  }
  if (kind === "delete") {
    return { fill: "var(--diff-delete-ribbon)", stroke: "var(--diff-delete-stroke)" };
  }
  return { fill: "var(--diff-modify-ribbon)", stroke: "var(--diff-modify-stroke)" };
}

export const IdeaDiffViewer: React.FC<Props> = ({
  store,
  tab,
  navSignal,
  isStandalone = false,
}) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const settings = useAppConfigStore((s) => s.settings);
  const flashStatus = useAppConfigStore((s) => s.flashStatus);
  const status = useStore(store, (s) => s.status);
  const openDiffTab = useStore(store, (s) => s.openDiffTab);
  const partialSelections = useStore(store, (s) => s.partialSelections);
  const setPartialSelection = useStore(store, (s) => s.setPartialSelection);

  const [viewMode, setViewMode] = useState<"sideBySide" | "unified">("sideBySide");
  const [ignoreWs, setIgnoreWs] = useState<IgnoreWhitespace>("none");
  const [highlightLevel, setHighlightLevel] = useState<"words" | "lines" | "none">("words");
  const [syncScroll, setSyncScroll] = useState(true);
  const [collapseUnchanged, setCollapseUnchanged] = useState(false);
  const [partialMode, setPartialMode] = useState(false);
  const [linePickHunk, setLinePickHunk] = useState<DiffHunk | null>(null);

  const isRightEditable = !tab.rightRev && tab.rightTextOverride === undefined;
  const canPartialCommit = isRightEditable && !tab.isUntracked && !tab.isDeleted && !isStandalone;

  const [loading, setLoading] = useState(true);
  const [nonTextKind, setNonTextKind] = useState<"binary" | "image" | null>(null);
  const [imageAbsPath, setImageAbsPath] = useState<string | null>(null);
  const [leftImageDataUrl, setLeftImageDataUrl] = useState<string | null>(null);

  const [leftText, setLeftText] = useState("");
  const [rightText, setRightText] = useState("");
  const [rightSavedText, setRightSavedText] = useState("");
  const [rightMeta, setRightMeta] = useState<{
    encoding: string;
    hasBom: boolean;
    eol: string;
    mtimeMs: number;
  }>({ encoding: "UTF-8", hasBom: false, eol: "LF", mtimeMs: 0 });
  const [leftExists, setLeftExists] = useState(true);
  const [rightExists, setRightExists] = useState(true);

  const [hunks, setHunks] = useState<DiffHunk[]>([]);
  const [ignoredHunkIds, setIgnoredHunkIds] = useState<Set<number>>(new Set());
  const [activeHunkIdx, setActiveHunkIdx] = useState(0);
  const [ribbons, setRibbons] = useState<RibbonGeom[]>([]);

  const leftHostRef = useRef<HTMLDivElement>(null);
  const rightHostRef = useRef<HTMLDivElement>(null);
  const leftEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const rightEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const leftDecsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const rightDecsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const hunksRef = useRef<DiffHunk[]>([]);
  const syncingScrollRef = useRef(false);
  const suppressRightChangeRef = useRef(false);

  const monacoLang = useMemo(
    () => getMonacoLanguageId(detectLanguageByPath(tab.relPath)),
    [tab.relPath],
  );

  // Load Left (HEAD) and Right (Worktree) contents
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNonTextKind(null);
    setIgnoredHunkIds(new Set());

    const load = async () => {
      try {
        const leftPath = tab.origPath || tab.relPath;
        const leftPromise =
          tab.leftTextOverride !== undefined
            ? Promise.resolve({
                rev: tab.leftRev || "",
                relPath: leftPath,
                exists: true,
                text: tab.leftTextOverride,
                encoding: "UTF-8",
                eol: "LF",
              })
            : tab.isUntracked || !tab.leftRev
              ? Promise.resolve({
                  rev: tab.leftRev || "",
                  relPath: leftPath,
                  exists: false,
                  text: "",
                  encoding: "UTF-8",
                  eol: "LF",
                })
              : api.gitFileContent(projectId, tab.leftRev, leftPath);

        if (tab.rightTextOverride !== undefined) {
          const leftRes = await leftPromise;
          if (cancelled) return;
          setLeftExists(leftRes.exists);
          setRightExists(true);
          setLeftText(leftRes.text);
          setRightText(tab.rightTextOverride);
          setRightSavedText(tab.rightTextOverride);
          return;
        }

        if (tab.rightRev) {
          const [leftRes, rightGitRes] = await Promise.all([
            leftPromise,
            api.gitFileContent(projectId, tab.rightRev, tab.relPath),
          ]);
          if (cancelled) return;
          setLeftExists(leftRes.exists);
          setRightExists(rightGitRes.exists);
          setLeftText(leftRes.text);
          setRightText(rightGitRes.text);
          setRightSavedText(rightGitRes.text);
          return;
        }

        const [leftRes, rightRes] = await Promise.all([
          leftPromise,
          tab.isDeleted
            ? Promise.resolve(null)
            : api.fsReadFile({ project: projectId }, tab.relPath, null, false).catch(() => null),
        ]);

        if (cancelled) return;

        if (rightRes && rightRes.kind === "image") {
          setNonTextKind("image");
          setImageAbsPath(rightRes.absPath);
          setLeftImageDataUrl(null);
          if (!tab.isUntracked && tab.leftRev) {
            const b64 = await api
              .gitFileBase64(projectId, tab.leftRev, leftPath)
              .catch(() => null);
            if (!cancelled && b64) {
              const mime = rightRes.mime || "image/png";
              setLeftImageDataUrl(`data:${mime};base64,${b64}`);
            }
          }
          setLoading(false);
          return;
        }
        if (rightRes && rightRes.kind === "binary") {
          setNonTextKind("binary");
          setLoading(false);
          return;
        }

        const rText = rightRes?.text ?? "";
        setLeftExists(leftRes.exists);
        setRightExists(Boolean(rightRes));
        setLeftText(leftRes.text);
        setRightText(rText);
        setRightSavedText(rText);
        if (rightRes) {
          setRightMeta({
            encoding: rightRes.encoding,
            hasBom: rightRes.hasBom,
            eol: rightRes.eol,
            mtimeMs: rightRes.mtimeMs,
          });
        }
      } catch (err) {
        if (!cancelled) {
          const appErr = parseAppError(err);
          useNotifications.getState().push("error", "加载差异内容失败", appErr.detail ?? appErr.message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    projectId,
    tab.relPath,
    tab.origPath,
    tab.leftRev,
    tab.leftTextOverride,
    tab.rightRev,
    tab.rightTextOverride,
    tab.isUntracked,
    tab.isDeleted,
    tab.revisionNonce,
  ]);

  // Recompute diff hunks via Rust imara-diff (throttled when editing right side)
  useEffect(() => {
    if (loading || nonTextKind) return;
    const timer = setTimeout(() => {
      void api.gitDiffTexts(leftText, rightText, ignoreWs).then((res) => {
        hunksRef.current = res;
        setHunks(res);
        setActiveHunkIdx((prev) => (res.length === 0 ? 0 : Math.min(prev, res.length - 1)));
      });
    }, 100);
    return () => clearTimeout(timer);
  }, [leftText, rightText, ignoreWs, loading, nonTextKind]);

  // Save right pane edits back to worktree & sync with open file tab
  const saveRight = useCallback(async () => {
    if (!isRightEditable || !rightExists || rightText === rightSavedText) return;
    try {
      const res = await api.fsWriteFile({
        scope: { project: projectId },
        relPath: tab.relPath,
        text: rightText,
        encoding: rightMeta.encoding,
        hasBom: rightMeta.hasBom,
        eol: rightMeta.eol,
        expectedMtimeMs: null,
      });
      setRightSavedText(rightText);
      setRightMeta((m) => ({ ...m, mtimeMs: res.mtimeMs }));
      // Sync open file tab if any
      const openTab = store
        .getState()
        .tabs.find((x) => x.kind === "file" && x.relPath === tab.relPath);
      if (openTab) {
        store.setState((s) => ({
          tabs: s.tabs.map((x) =>
            x.id === openTab.id && x.kind === "file"
              ? { ...x, currentText: rightText, savedText: rightText, mtimeMs: res.mtimeMs }
              : x,
          ),
        }));
      }
      flashStatus(`已保存右侧修改：${tab.relPath}`);
    } catch (err) {
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  }, [
    projectId,
    store,
    isRightEditable,
    rightExists,
    rightText,
    rightSavedText,
    tab.relPath,
    rightMeta,
    flashStatus,
  ]);

  // Compute pixel coordinates for SVG curved ribbons
  const recomputeRibbons = useCallback(() => {
    const leftEd = leftEditorRef.current;
    const rightEd = rightEditorRef.current;
    if (!leftEd || !rightEd) return;

    const lineH = leftEd.getOption(monaco.editor.EditorOption.lineHeight);
    const lScroll = leftEd.getScrollTop();
    const rScroll = rightEd.getScrollTop();

    const geoms: RibbonGeom[] = hunksRef.current.map((h) => {
      const lTop =
        h.leftCount > 0
          ? leftEd.getTopForLineNumber(h.leftStart) - lScroll
          : h.leftStart === 0
            ? -lScroll
            : leftEd.getTopForLineNumber(h.leftStart) + lineH - lScroll;
      const lBot =
        h.leftCount > 0
          ? leftEd.getTopForLineNumber(h.leftStart + h.leftCount - 1) + lineH - lScroll
          : lTop + 2;

      const rTop =
        h.rightCount > 0
          ? rightEd.getTopForLineNumber(h.rightStart) - rScroll
          : h.rightStart === 0
            ? -rScroll
            : rightEd.getTopForLineNumber(h.rightStart) + lineH - rScroll;
      const rBot =
        h.rightCount > 0
          ? rightEd.getTopForLineNumber(h.rightStart + h.rightCount - 1) + lineH - rScroll
          : rTop + 2;

      const midY = (lTop + lBot + rTop + rBot) / 4;
      return { hunk: h, lTop, lBot, rTop, rBot, midY };
    });

    setRibbons(geoms);
  }, []);

  // Mount dual Monaco instances for Side-by-Side mode
  useEffect(() => {
    if (viewMode !== "sideBySide" || loading || nonTextKind) return;
    if (!leftHostRef.current || !rightHostRef.current) return;
    initMonaco();

    const commonOpts: monaco.editor.IStandaloneEditorConstructionOptions = {
      language: monacoLang,
      theme: getMonacoThemeName(settings?.theme),
      automaticLayout: true,
      fontFamily: settings?.fontFamily,
      fontSize: settings?.fontSize ?? 15,
      tabSize: settings?.tabSize ?? 4,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: false,
      glyphMargin: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 4,
      wordWrap: "off",
      folding: true,
      unicodeHighlight: {
        ambiguousCharacters: Boolean(settings?.highlightAmbiguousCharacters),
      },
    };

    const leftEd = monaco.editor.create(leftHostRef.current, {
      ...commonOpts,
      value: leftText,
      readOnly: true,
    });
    const rightEd = monaco.editor.create(rightHostRef.current, {
      ...commonOpts,
      value: rightText,
      readOnly: !rightExists || !isRightEditable,
    });

    leftEditorRef.current = leftEd;
    rightEditorRef.current = rightEd;
    leftDecsRef.current = leftEd.createDecorationsCollection();
    rightDecsRef.current = rightEd.createDecorationsCollection();

    rightEd.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      void saveRight();
    });

    const syncFrom = (
      src: monaco.editor.IStandaloneCodeEditor,
      dst: monaco.editor.IStandaloneCodeEditor,
    ) => {
      if (syncScroll && !syncingScrollRef.current) {
        syncingScrollRef.current = true;
        const srcMax = Math.max(1, src.getScrollHeight() - src.getLayoutInfo().height);
        const dstMax = Math.max(1, dst.getScrollHeight() - dst.getLayoutInfo().height);
        const ratio = src.getScrollTop() / srcMax;
        dst.setScrollTop(ratio * dstMax);
        dst.setScrollLeft(src.getScrollLeft());
        requestAnimationFrame(() => {
          syncingScrollRef.current = false;
          recomputeRibbons();
        });
      } else {
        recomputeRibbons();
      }
    };

    const disposables = [
      leftEd.onDidScrollChange(() => syncFrom(leftEd, rightEd)),
      rightEd.onDidScrollChange(() => syncFrom(rightEd, leftEd)),
      leftEd.onDidLayoutChange(recomputeRibbons),
      rightEd.onDidLayoutChange(recomputeRibbons),
      rightEd.onDidChangeModelContent(() => {
        if (suppressRightChangeRef.current) return;
        setRightText(rightEd.getValue());
      }),
    ];

    requestAnimationFrame(recomputeRibbons);

    return () => {
      disposables.forEach((d) => d.dispose());
      leftEd.dispose();
      rightEd.dispose();
      leftEditorRef.current = null;
      rightEditorRef.current = null;
      leftDecsRef.current = null;
      rightDecsRef.current = null;
    };
  }, [viewMode, loading, nonTextKind, monacoLang, rightExists]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep Monaco theme & unicodeHighlight synced with settings
  useEffect(() => {
    monaco.editor.setTheme(getMonacoThemeName(settings?.theme));
    const unicodeHighlight = {
      ambiguousCharacters: Boolean(settings?.highlightAmbiguousCharacters),
    };
    leftEditorRef.current?.updateOptions({ unicodeHighlight });
    rightEditorRef.current?.updateOptions({ unicodeHighlight });
  }, [settings?.theme, settings?.highlightAmbiguousCharacters]);

  // Sync Monaco values if reloaded externally
  useEffect(() => {
    const leftEd = leftEditorRef.current;
    if (leftEd && leftEd.getValue() !== leftText) {
      leftEd.setValue(leftText);
    }
  }, [leftText]);

  useEffect(() => {
    const rightEd = rightEditorRef.current;
    if (rightEd && rightEd.getValue() !== rightText) {
      const pos = rightEd.getPosition();
      suppressRightChangeRef.current = true;
      rightEd.setValue(rightText);
      suppressRightChangeRef.current = false;
      if (pos) rightEd.setPosition(pos);
    }
  }, [rightText]);

  // Apply line & word decorations in both editors
  useEffect(() => {
    const leftDecs = leftDecsRef.current;
    const rightDecs = rightDecsRef.current;
    if (!leftDecs || !rightDecs) return;

    const lList: monaco.editor.IModelDeltaDecoration[] = [];
    const rList: monaco.editor.IModelDeltaDecoration[] = [];

    if (highlightLevel === "none") {
      leftDecs.set([]);
      rightDecs.set([]);
      requestAnimationFrame(recomputeRibbons);
      return;
    }

    hunks.forEach((h, idx) => {
      if (ignoredHunkIds.has(h.id)) return;
      const isActive = idx === activeHunkIdx;
      const cls =
        h.kind === "insert"
          ? "hm-diff-line-insert"
          : h.kind === "delete"
            ? "hm-diff-line-delete"
            : "hm-diff-line-modify";
      const lineCls = isActive ? `${cls} hm-diff-line-active` : cls;

      if (h.leftCount > 0) {
        lList.push({
          range: new monaco.Range(h.leftStart, 1, h.leftStart + h.leftCount - 1, 1),
          options: { isWholeLine: true, className: lineCls },
        });
      }
      if (h.rightCount > 0) {
        rList.push({
          range: new monaco.Range(h.rightStart, 1, h.rightStart + h.rightCount - 1, 1),
          options: { isWholeLine: true, className: lineCls },
        });
      }
      if (highlightLevel === "words") {
        for (const w of h.leftWordRanges) {
          lList.push({
            range: new monaco.Range(w.line, w.startCol, w.line, w.endCol),
            options: { inlineClassName: "hm-diff-word-modify" },
          });
        }
        for (const w of h.rightWordRanges) {
          rList.push({
            range: new monaco.Range(w.line, w.startCol, w.line, w.endCol),
            options: { inlineClassName: "hm-diff-word-modify" },
          });
        }
      }
    });

    leftDecs.set(lList);
    rightDecs.set(rList);
    requestAnimationFrame(recomputeRibbons);
  }, [hunks, ignoredHunkIds, activeHunkIdx, highlightLevel, recomputeRibbons]);

  // Rollback a single hunk (`>>` arrow in IDEA Diff, F-DIF-02)
  const rollbackHunk = useCallback(
    (hunk: DiffHunk) => {
      if (!isRightEditable || !rightExists) return;
      const leftLines = leftText === "" ? [] : leftText.split("\n");
      const rightLines = rightText === "" ? [] : rightText.split("\n");
      const replacement =
        hunk.leftCount > 0
          ? leftLines.slice(hunk.leftStart - 1, hunk.leftStart - 1 + hunk.leftCount)
          : [];

      const nextRight = [...rightLines];
      if (hunk.rightCount > 0) {
        nextRight.splice(hunk.rightStart - 1, hunk.rightCount, ...replacement);
      } else {
        const insertIdx = hunk.rightStart === 0 ? 0 : Math.min(nextRight.length, hunk.rightStart);
        nextRight.splice(insertIdx, 0, ...replacement);
      }

      const nextStr = nextRight.join("\n");
      const rightEd = rightEditorRef.current;
      const model = rightEd?.getModel();
      if (rightEd && model) {
        rightEd.pushUndoStop();
        rightEd.executeEdits("hammer-diff-rollback", [
          {
            range: model.getFullModelRange(),
            text: nextStr,
            forceMoveMarkers: true,
          },
        ]);
        rightEd.pushUndoStop();
      } else {
        setRightText(nextStr);
      }
    },
    [leftText, rightText, isRightEditable, rightExists],
  );

  // Navigate to next/prev hunk (F7 / Shift+F7), jumping across changed files at boundaries (F-DIF-08)
  const navigateHunk = useCallback(
    (dir: 1 | -1) => {
      if (hunks.length > 0) {
        const next = activeHunkIdx + dir;
        if (next >= 0 && next < hunks.length) {
          setActiveHunkIdx(next);
          const target = hunks[next];
          if (target.leftStart > 0) leftEditorRef.current?.revealLineInCenter(target.leftStart);
          if (target.rightStart > 0) rightEditorRef.current?.revealLineInCenter(target.rightStart);
          return;
        }
      }

      // Cross-file navigation when reaching end/start of current file's hunks
      const entries = (status?.entries ?? []).filter((e) => !e.isUntracked);
      const curIdx = entries.findIndex((e) => e.path === tab.relPath);
      if (curIdx >= 0 && entries.length > 1) {
        const nextFileIdx = curIdx + dir;
        if (nextFileIdx >= 0 && nextFileIdx < entries.length) {
          const nextEntry = entries[nextFileIdx];
          openDiffTab({
            relPath: nextEntry.path,
            origPath: nextEntry.origPath,
            isDeleted: nextEntry.status === "deleted",
          });
          return;
        }
      }
      flashStatus(dir === 1 ? t("diff.reachedLastDiff") : t("diff.reachedFirstDiff"));
    },
    [hunks, activeHunkIdx, status, tab.relPath, openDiffTab, flashStatus, t],
  );

  // Respond to global F7 / Shift+F7 shortcut
  const lastNavNonce = useRef<number>(0);
  useEffect(() => {
    if (navSignal && navSignal.nonce !== lastNavNonce.current) {
      lastNavNonce.current = navSignal.nonce;
      navigateHunk(navSignal.dir);
    }
  }, [navSignal, navigateHunk]);

  // Unified view lines (with optional unchanged context collapsing, F-DIF-01 & F-DIF-07)
  const unifiedRows = useMemo(() => {
    if (viewMode !== "unified") return [];
    const lLines = leftText === "" ? [] : leftText.split("\n");
    const rLines = rightText === "" ? [] : rightText.split("\n");
    const rows: {
      key: string;
      kind: "context" | "delete" | "insert" | "collapsed";
      lNo?: number;
      rNo?: number;
      text: string;
    }[] = [];

    let lCursor = 1;
    let rCursor = 1;

    const pushContext = (count: number) => {
      if (count <= 0) return;
      if (collapseUnchanged && count > 10) {
        for (let i = 0; i < 4; i++) {
          rows.push({
            key: `c-${lCursor}-${rCursor}`,
            kind: "context",
            lNo: lCursor,
            rNo: rCursor,
            text: rLines[rCursor - 1] ?? "",
          });
          lCursor++;
          rCursor++;
        }
        const skipped = count - 8;
        rows.push({
          key: `fold-${lCursor}`,
          kind: "collapsed",
          text: `… 已折叠 ${skipped} 行未改动代码 …`,
        });
        lCursor += skipped;
        rCursor += skipped;
        for (let i = 0; i < 4; i++) {
          rows.push({
            key: `c-${lCursor}-${rCursor}`,
            kind: "context",
            lNo: lCursor,
            rNo: rCursor,
            text: rLines[rCursor - 1] ?? "",
          });
          lCursor++;
          rCursor++;
        }
      } else {
        for (let i = 0; i < count; i++) {
          rows.push({
            key: `c-${lCursor}-${rCursor}`,
            kind: "context",
            lNo: lCursor,
            rNo: rCursor,
            text: rLines[rCursor - 1] ?? "",
          });
          lCursor++;
          rCursor++;
        }
      }
    };

    for (const h of hunks) {
      const targetLeftStart = h.leftCount > 0 ? h.leftStart : h.leftStart + 1;
      pushContext(Math.max(0, targetLeftStart - lCursor));

      for (let i = 0; i < h.leftCount; i++) {
        rows.push({
          key: `d-${h.id}-${i}`,
          kind: "delete",
          lNo: lCursor,
          text: lLines[lCursor - 1] ?? "",
        });
        lCursor++;
      }
      for (let i = 0; i < h.rightCount; i++) {
        rows.push({
          key: `i-${h.id}-${i}`,
          kind: "insert",
          rNo: rCursor,
          text: rLines[rCursor - 1] ?? "",
        });
        rCursor++;
      }
    }

    pushContext(Math.max(0, rLines.length - rCursor + 1));
    return rows;
  }, [viewMode, leftText, rightText, hunks, collapseUnchanged]);

  const rightDirty = rightText !== rightSavedText;
  const visibleHunkCount = hunks.filter((h) => !ignoredHunkIds.has(h.id)).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg-base)" }}>
      {/* IDEA Diff Toolbar (F-DIF-05..09) */}
      <div
        style={{
          height: 34,
          padding: "0 10px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          fontSize: 12,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("diff.prevDiff")}
            onClick={() => navigateHunk(-1)}
          >
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("diff.nextDiff")}
            onClick={() => navigateHunk(1)}
          >
            <ArrowDown size={14} />
          </button>
        </div>

        <span style={{ color: "var(--text-bright)", fontWeight: 500 }}>
          {visibleHunkCount > 0
            ? t("diff.differencesCount", { count: visibleHunkCount })
            : t("diff.noDifferences")}
        </span>

        <div style={{ width: 1, height: 16, background: "var(--border-subtle)" }} />

        {/* View mode toggle */}
        <div style={{ display: "inline-flex", gap: 2 }}>
          <button
            type="button"
            className={`hm-icon-btn${viewMode === "sideBySide" ? " active" : ""}`}
            title={t("diff.sideBySide")}
            onClick={() => setViewMode("sideBySide")}
          >
            <Columns2 size={14} />
          </button>
          <button
            type="button"
            className={`hm-icon-btn${viewMode === "unified" ? " active" : ""}`}
            title={t("diff.unified")}
            onClick={() => setViewMode("unified")}
          >
            <Rows2 size={14} />
          </button>
        </div>

        {/* Ignore whitespace selector */}
        <select
          className="hm-select"
          value={ignoreWs}
          onChange={(e) => setIgnoreWs(e.target.value as IgnoreWhitespace)}
        >
          <option value="none">{t("diff.ignoreNone")}</option>
          <option value="trim">{t("diff.ignoreTrim")}</option>
          <option value="all">{t("diff.ignoreAll")}</option>
          <option value="allAndBlankLines">{t("diff.ignoreAllAndBlank")}</option>
        </select>

        {/* Highlight level selector (F-DIF-06) */}
        <select
          className="hm-select"
          value={highlightLevel}
          onChange={(e) => setHighlightLevel(e.target.value as "words" | "lines" | "none")}
        >
          <option value="words">按单词高亮</option>
          <option value="lines">按行高亮</option>
          <option value="none">不高亮</option>
        </select>

        {viewMode === "sideBySide" && (
          <button
            type="button"
            className={`hm-icon-btn${syncScroll ? " active" : ""}`}
            title={t("diff.syncScroll")}
            onClick={() => setSyncScroll((v) => !v)}
          >
            <Link2 size={14} />
          </button>
        )}

        {viewMode === "unified" && (
          <button
            type="button"
            className={`hm-icon-btn${collapseUnchanged ? " active" : ""}`}
            title={t("diff.collapseUnchanged")}
            onClick={() => setCollapseUnchanged((v) => !v)}
          >
            <FoldVertical size={14} />
          </button>
        )}

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          {canPartialCommit && hunks.length > 0 && (
            <button
              type="button"
              className={`hm-btn${partialMode ? " hm-btn-primary" : ""}`}
              style={{ height: 24, fontSize: 11.5 }}
              onClick={() => setPartialMode((v) => !v)}
            >
              <CheckSquare size={12} />
              {t("m4.partialCommitMode")}
              {partialSelections[tab.relPath]
                ? ` (${partialSelections[tab.relPath].selectedLines}/${partialSelections[tab.relPath].totalLines})`
                : ""}
            </button>
          )}
          {!isStandalone && tab.rightTextOverride === undefined && (
            <button
              type="button"
              className="hm-icon-btn"
              style={{ width: 24, height: 24 }}
              title={t("m4.openDiffWindow")}
              onClick={() =>
                void api.windowOpenDiff({
                  projectId,
                  relPath: tab.relPath,
                  origPath: tab.origPath,
                  leftRev: tab.leftRev,
                  rightRev: tab.rightRev,
                  title: tab.title,
                })
              }
            >
              <ExternalLink size={13} />
            </button>
          )}
          {rightDirty && (
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              style={{ height: 24 }}
              onClick={() => void saveRight()}
            >
              <Save size={12} />
              {t("diff.saveRight")}
            </button>
          )}
        </div>
      </div>

      {/* Partial Hunk & Line Commit Bar (F-CMT-18) */}
      {partialMode && canPartialCommit && hunks.length > 0 && (() => {
        const allLeft: number[] = [];
        const allRight: number[] = [];
        for (const h of hunks) {
          for (let i = 0; i < h.leftCount; i++) allLeft.push(h.leftStart + i);
          for (let i = 0; i < h.rightCount; i++) allRight.push(h.rightStart + i);
        }
        const totalLines = allLeft.length + allRight.length;
        const curSel = partialSelections[tab.relPath];
        const incLeft = new Set<number>(curSel ? curSel.includedLeftLines : allLeft);
        const incRight = new Set<number>(curSel ? curSel.includedRightLines : allRight);

        const commitUpdate = (nextL: Set<number>, nextR: Set<number>) => {
          const leftArr = [...nextL].sort((a, b) => a - b);
          const rightArr = [...nextR].sort((a, b) => a - b);
          setPartialSelection(tab.relPath, {
            includedLeftLines: leftArr,
            includedRightLines: rightArr,
            totalLines,
            selectedLines: leftArr.length + rightArr.length,
          });
        };

        return (
          <div
            style={{
              padding: "5px 10px",
              background: "var(--bg-panel-sub)",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              alignItems: "center",
              gap: 6,
              overflowX: "auto",
              flexShrink: 0,
              fontSize: 11.5,
            }}
          >
            <span style={{ color: "var(--text-secondary)", flexShrink: 0 }}>勾选要提交的改动块/行：</span>
            {hunks.map((h, idx) => {
              const hLeft = Array.from({ length: h.leftCount }, (_, i) => h.leftStart + i);
              const hRight = Array.from({ length: h.rightCount }, (_, i) => h.rightStart + i);
              const totalH = hLeft.length + hRight.length;
              const selH =
                hLeft.filter((l) => incLeft.has(l)).length +
                hRight.filter((r) => incRight.has(r)).length;
              const allChecked = selH === totalH;
              return (
                <div
                  key={h.id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "2px 6px",
                    borderRadius: 4,
                    border: "1px solid var(--border-strong)",
                    background: "var(--bg-elevated)",
                    flexShrink: 0,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => {
                      const nl = new Set(incLeft);
                      const nr = new Set(incRight);
                      if (e.target.checked) {
                        hLeft.forEach((l) => nl.add(l));
                        hRight.forEach((r) => nr.add(r));
                      } else {
                        hLeft.forEach((l) => nl.delete(l));
                        hRight.forEach((r) => nr.delete(r));
                      }
                      commitUpdate(nl, nr);
                    }}
                    style={{ accentColor: "var(--accent)" }}
                  />
                  <span>
                    块 #{idx + 1} ({selH}/{totalH}行)
                  </span>
                  <button
                    type="button"
                    className="hm-btn hm-btn-ghost"
                    style={{ height: 18, padding: "0 4px", fontSize: 10.5 }}
                    onClick={() => setLinePickHunk(linePickHunk?.id === h.id ? null : h)}
                  >
                    按行选
                  </button>
                </div>
              );
            })}
            {linePickHunk && (() => {
              const lLines = leftText === "" ? [] : leftText.split("\n");
              const rLines = rightText === "" ? [] : rightText.split("\n");
              const h = linePickHunk;
              const hLeft = Array.from({ length: h.leftCount }, (_, i) => h.leftStart + i);
              const hRight = Array.from({ length: h.rightCount }, (_, i) => h.rightStart + i);
              return (
                <div className="hm-modal-backdrop" onClick={() => setLinePickHunk(null)}>
                  <div className="hm-modal" style={{ width: 620, maxHeight: "75vh" }} onClick={(e) => e.stopPropagation()}>
                    <div className="hm-modal-header">
                      <span>按行选择提交内容</span>
                      <button type="button" className="hm-icon-btn" onClick={() => setLinePickHunk(null)}>
                        <X size={14} />
                      </button>
                    </div>
                    <div className="hm-modal-body" style={{ overflow: "auto", fontFamily: "var(--font-mono)", fontSize: 12, display: "flex", flexDirection: "column", gap: 3 }}>
                      {hLeft.map((ln) => (
                        <label
                          key={`l-${ln}`}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "2px 6px",
                            background: "var(--diff-delete-bg)",
                            borderRadius: 3,
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={incLeft.has(ln)}
                            onChange={(e) => {
                              const nl = new Set(incLeft);
                              if (e.target.checked) nl.add(ln);
                              else nl.delete(ln);
                              commitUpdate(nl, incRight);
                            }}
                            style={{ accentColor: "var(--accent)" }}
                          />
                          <span style={{ color: "var(--danger)", width: 38 }}>-{ln}</span>
                          <span style={{ whiteSpace: "pre" }}>{lLines[ln - 1] ?? ""}</span>
                        </label>
                      ))}
                      {hRight.map((rn) => (
                        <label
                          key={`r-${rn}`}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "2px 6px",
                            background: "var(--diff-insert-bg)",
                            borderRadius: 3,
                            cursor: "pointer",
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={incRight.has(rn)}
                            onChange={(e) => {
                              const nr = new Set(incRight);
                              if (e.target.checked) nr.add(rn);
                              else nr.delete(rn);
                              commitUpdate(incLeft, nr);
                            }}
                            style={{ accentColor: "var(--accent)" }}
                          />
                          <span style={{ color: "var(--git-added)", width: 38 }}>+{rn}</span>
                          <span style={{ whiteSpace: "pre" }}>{rLines[rn - 1] ?? ""}</span>
                        </label>
                      ))}
                    </div>
                    <div className="hm-modal-footer">
                      <button type="button" className="hm-btn hm-btn-primary" onClick={() => setLinePickHunk(null)}>
                        {t("common.confirm")}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        );
      })()}

      {/* Main Diff Body */}
      {loading ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-secondary)" }}>
          {t("common.loading")}
        </div>
      ) : nonTextKind === "binary" ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-secondary)" }}>
          {t("diff.binaryDifferent")}
        </div>
      ) : nonTextKind === "image" && imageAbsPath ? (
        <div
          style={{
            flex: 1,
            display: "grid",
            gridTemplateColumns: leftImageDataUrl ? "1fr 1fr" : "1fr",
            gap: 16,
            padding: 20,
            overflow: "auto",
            alignItems: "center",
            justifyItems: "center",
          }}
        >
          {leftImageDataUrl && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {tab.leftRev}
              </span>
              <img
                src={leftImageDataUrl}
                alt={`${tab.relPath} (${tab.leftRev})`}
                style={{ maxWidth: "100%", maxHeight: "72vh", border: "1px solid var(--border-subtle)", borderRadius: 6 }}
              />
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12, color: "var(--text-bright)" }}>
              {t("diff.yourVersion")}
            </span>
            <img
              src={toAssetUrl(imageAbsPath)}
              alt={tab.relPath}
              style={{ maxWidth: "100%", maxHeight: "72vh", border: "1px solid var(--border-subtle)", borderRadius: 6 }}
            />
          </div>
        </div>
      ) : viewMode === "sideBySide" ? (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          {/* Pane headers */}
          <div
            style={{
              height: 24,
              display: "flex",
              background: "var(--bg-panel-sub)",
              borderBottom: "1px solid var(--border-subtle)",
              fontSize: 11.5,
              color: "var(--text-secondary)",
              flexShrink: 0,
            }}
          >
            <div style={{ flex: 1, padding: "0 12px", display: "flex", alignItems: "center", gap: 6 }}>
              <span>
                {tab.leftLabelOverride
                  ? tab.leftLabelOverride
                  : tab.leftRev === "HEAD" && status?.headOid
                    ? `HEAD (${status.headOid.slice(0, 7)})`
                    : tab.leftRev || "（空）"}
              </span>
              {!leftExists && <span style={{ color: "var(--text-muted)" }}>{t("diff.newFileHead")}</span>}
            </div>
            <div style={{ width: GUTTER_WIDTH, background: "var(--bg-panel-header)", borderLeft: "1px solid var(--border-subtle)", borderRight: "1px solid var(--border-subtle)" }} />
            <div style={{ flex: 1, padding: "0 12px", display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ color: "var(--text-bright)" }}>
                {tab.rightLabelOverride
                  ? tab.rightLabelOverride
                  : tab.rightRev
                    ? tab.rightRev
                    : rightExists
                      ? t("diff.yourVersion")
                      : t("diff.deletedFileWorktree")}
              </span>
              {isRightEditable && rightDirty && <span style={{ color: "var(--warning)" }}>*</span>}
            </div>
          </div>

          {/* Dual Monaco Editors + Center IDEA SVG Curved-Ribbon Gutter */}
          <div style={{ flex: 1, display: "flex", minHeight: 0, position: "relative" }}>
            <div ref={leftHostRef} style={{ flex: 1, minWidth: 0, height: "100%" }} />

            {/* IDEA Center Curved-Ribbon Connector Layer (F-DIF-02) */}
            <div
              style={{
                width: GUTTER_WIDTH,
                height: "100%",
                background: "var(--bg-panel-sub)",
                borderLeft: "1px solid var(--border-subtle)",
                borderRight: "1px solid var(--border-subtle)",
                position: "relative",
                overflow: "hidden",
                flexShrink: 0,
              }}
            >
              <svg
                width={GUTTER_WIDTH}
                height="100%"
                style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
              >
                {ribbons.map((g) => {
                  if (ignoredHunkIds.has(g.hunk.id)) return null;
                  const { fill, stroke } = colorForHunk(g.hunk.kind);
                  const w = GUTTER_WIDTH;
                  const c1 = w * 0.45;
                  const c2 = w * 0.55;
                  const d = [
                    `M 0 ${g.lTop}`,
                    `C ${c1} ${g.lTop}, ${c2} ${g.rTop}, ${w} ${g.rTop}`,
                    `L ${w} ${g.rBot}`,
                    `C ${c2} ${g.rBot}, ${c1} ${g.lBot}, 0 ${g.lBot}`,
                    "Z",
                  ].join(" ");
                  return (
                    <path
                      key={g.hunk.id}
                      d={d}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={1}
                    />
                  );
                })}
              </svg>

              {/* Clickable >> rollback & x ignore buttons per hunk */}
              {ribbons.map((g) => {
                if (ignoredHunkIds.has(g.hunk.id)) return null;
                if (g.midY < -20 || g.midY > 2000) return null;
                return (
                  <div
                    key={`btn-${g.hunk.id}`}
                    style={{
                      position: "absolute",
                      left: 1,
                      top: Math.max(2, g.lTop + 1),
                      display: "flex",
                      alignItems: "center",
                      gap: 1,
                      zIndex: 5,
                    }}
                  >
                    {rightExists && (
                      <button
                        type="button"
                        title={t("diff.rollbackHunkTooltip")}
                        onClick={() => rollbackHunk(g.hunk)}
                        style={{
                          width: 17,
                          height: 17,
                          padding: 0,
                          border: "1px solid var(--border-strong)",
                          borderRadius: 3,
                          background: "var(--bg-floating)",
                          color: "var(--text-bright)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          cursor: "pointer",
                        }}
                      >
                        <ChevronsRight size={11} />
                      </button>
                    )}
                    <button
                      type="button"
                      title={t("diff.ignoreHunkTooltip")}
                      onClick={() =>
                        setIgnoredHunkIds((prev) => new Set(prev).add(g.hunk.id))
                      }
                      style={{
                        width: 15,
                        height: 17,
                        padding: 0,
                        border: "1px solid var(--border-subtle)",
                        borderRadius: 3,
                        background: "var(--bg-floating)",
                        color: "var(--text-secondary)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <X size={9} />
                    </button>
                  </div>
                );
              })}
            </div>

            <div ref={rightHostRef} style={{ flex: 1, minWidth: 0, height: "100%" }} />
          </div>
        </div>
      ) : (
        /* Unified Single-Column Diff View */
        <div
          style={{
            flex: 1,
            overflow: "auto",
            fontFamily: "var(--font-mono)",
            fontSize: settings?.fontSize ?? 15,
            lineHeight: 1.55,
            userSelect: "text",
          }}
        >
          {unifiedRows.map((row) => (
            <div
              key={row.key}
              style={{
                display: "flex",
                background:
                  row.kind === "insert"
                    ? "var(--diff-insert-bg)"
                    : row.kind === "delete"
                      ? "var(--diff-delete-bg)"
                      : row.kind === "collapsed"
                        ? "var(--bg-panel-header)"
                        : "transparent",
                color: row.kind === "collapsed" ? "var(--git-modified)" : "var(--text-primary)",
                padding: row.kind === "collapsed" ? "4px 16px" : "0 10px 0 0",
                cursor: row.kind === "collapsed" ? "pointer" : "text",
              }}
              onClick={row.kind === "collapsed" ? () => setCollapseUnchanged(false) : undefined}
            >
              {row.kind !== "collapsed" && (
                <>
                  <span style={{ width: 46, textAlign: "right", paddingRight: 8, color: "var(--text-muted)", flexShrink: 0 }}>
                    {row.lNo ?? ""}
                  </span>
                  <span style={{ width: 46, textAlign: "right", paddingRight: 8, color: "var(--text-muted)", flexShrink: 0 }}>
                    {row.rNo ?? ""}
                  </span>
                  <span style={{ width: 18, textAlign: "center", color: row.kind === "insert" ? "var(--git-added)" : row.kind === "delete" ? "var(--text-secondary)" : "var(--text-muted)", flexShrink: 0 }}>
                    {row.kind === "insert" ? "+" : row.kind === "delete" ? "-" : " "}
                  </span>
                </>
              )}
              <span style={{ whiteSpace: "pre" }}>{row.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
