import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as monaco from "monaco-editor";
import { useStore } from "zustand";
import { Check, ChevronsLeft, ChevronsRight, Sparkles, Wand2, X } from "lucide-react";
import { api, parseAppError } from "@/ipc/client";
import type { MergeChunk, MergeVersions } from "@/ipc/types";
import { detectLanguageByPath, getMonacoLanguageId } from "@/features/language/detect";
import { initMonaco } from "@/theme/monacoTheme";
import { getMonacoThemeName } from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";

type ChunkResolution = "pending" | "ours" | "theirs" | "both-ot" | "both-to" | "ignored";

function buildMergedText(
  chunks: MergeChunk[],
  resolutions: Record<number, ChunkResolution>,
): string {
  const parts: string[] = [];
  for (const ch of chunks) {
    if (ch.kind === "common") {
      if (ch.baseText !== "" || ch.baseCount > 0) parts.push(ch.baseText);
      continue;
    }
    const res = resolutions[ch.id] ?? "pending";
    if (res === "ours") {
      if (ch.oursCount > 0) parts.push(ch.oursText);
    } else if (res === "theirs") {
      if (ch.theirsCount > 0) parts.push(ch.theirsText);
    } else if (res === "both-ot") {
      if (ch.oursCount > 0) parts.push(ch.oursText);
      if (ch.theirsCount > 0) parts.push(ch.theirsText);
    } else if (res === "both-to") {
      if (ch.theirsCount > 0) parts.push(ch.theirsText);
      if (ch.oursCount > 0) parts.push(ch.oursText);
    } else if (res === "ignored") {
      if (ch.baseCount > 0) parts.push(ch.baseText);
    } else {
      // Pending: show base or conflict markers for conflict chunks
      if (ch.kind === "conflict") {
        parts.push(
          `<<<<<<< Yours\n${ch.oursText}\n=======\n${ch.theirsText}\n>>>>>>> Theirs`,
        );
      } else if (ch.baseCount > 0) {
        parts.push(ch.baseText);
      }
    }
  }
  return parts.join("\n");
}

export const ThreeWayMergeModal: React.FC<{ store: ProjectStoreApi | null }> = ({ store }) => {
  if (!store) return null;
  return <ThreeWayMergeInner store={store} />;
};

const ThreeWayMergeInner: React.FC<{ store: ProjectStoreApi }> = ({ store }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const relPath = useStore(store, (s) => s.mergeTargetPath);
  const openThreeWayMerge = useStore(store, (s) => s.openThreeWayMerge);
  const settings = useAppConfigStore((s) => s.settings);

  const [versions, setVersions] = useState<MergeVersions | null>(null);
  const [resolutions, setResolutions] = useState<Record<number, ChunkResolution>>({});
  const [resultText, setResultText] = useState("");
  const [saving, setSaving] = useState(false);

  const oursHostRef = useRef<HTMLDivElement>(null);
  const resultHostRef = useRef<HTMLDivElement>(null);
  const theirsHostRef = useRef<HTMLDivElement>(null);
  const oursEdRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const resultEdRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const theirsEdRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const suppressResultChangeRef = useRef(false);

  const monacoLang = useMemo(
    () => (relPath ? getMonacoLanguageId(detectLanguageByPath(relPath)) : "plaintext"),
    [relPath],
  );

  useEffect(() => {
    if (!relPath) {
      setVersions(null);
      return;
    }
    let cancelled = false;
    void api
      .gitMergeVersions(projectId, relPath)
      .then((v) => {
        if (cancelled) return;
        const initRes: Record<number, ChunkResolution> = {};
        for (const ch of v.chunks) {
          if (ch.kind === "both-same") initRes[ch.id] = "ours";
          else if (ch.kind !== "common") initRes[ch.id] = "pending";
        }
        setVersions(v);
        setResolutions(initRes);
        setResultText(buildMergedText(v.chunks, initRes));
      })
      .catch((err) => {
        if (!cancelled) {
          const ae = parseAppError(err);
          useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
          openThreeWayMerge(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, relPath, openThreeWayMerge]);

  const actionableChunks = useMemo(
    () => (versions?.chunks ?? []).filter((c) => c.kind !== "common"),
    [versions],
  );

  const remainingConflicts = useMemo(
    () =>
      actionableChunks.filter(
        (c) => c.kind === "conflict" && (resolutions[c.id] ?? "pending") === "pending",
      ).length,
    [actionableChunks, resolutions],
  );

  const updateResolution = useCallback(
    (chunkId: number, res: ChunkResolution) => {
      if (!versions) return;
      setResolutions((prev) => {
        const next = { ...prev, [chunkId]: res };
        const merged = buildMergedText(versions.chunks, next);
        setResultText(merged);
        const ed = resultEdRef.current;
        if (ed && ed.getValue() !== merged) {
          suppressResultChangeRef.current = true;
          ed.setValue(merged);
          suppressResultChangeRef.current = false;
        }
        return next;
      });
    },
    [versions],
  );

  /** Magic Wand: auto-apply all non-conflicting chunks (F-ADV-03) */
  const handleAutoResolveNonConflicting = useCallback(() => {
    if (!versions) return;
    const next: Record<number, ChunkResolution> = { ...resolutions };
    let applied = 0;
    for (const ch of versions.chunks) {
      if ((next[ch.id] ?? "pending") !== "pending") continue;
      if (ch.kind === "ours" || ch.kind === "both-same") {
        next[ch.id] = "ours";
        applied += 1;
      } else if (ch.kind === "theirs") {
        next[ch.id] = "theirs";
        applied += 1;
      }
    }
    setResolutions(next);
    const merged = buildMergedText(versions.chunks, next);
    setResultText(merged);
    const ed = resultEdRef.current;
    if (ed) {
      suppressResultChangeRef.current = true;
      ed.setValue(merged);
      suppressResultChangeRef.current = false;
    }
    useNotifications
      .getState()
      .push("info", applied > 0 ? `已自动应用 ${applied} 处无冲突改动` : "没有可自动应用的无冲突改动");
  }, [versions, resolutions]);

  const handleAcceptAllSide = useCallback(
    (side: "ours" | "theirs") => {
      if (!versions) return;
      const next: Record<number, ChunkResolution> = {};
      for (const ch of versions.chunks) {
        if (ch.kind !== "common") next[ch.id] = side;
      }
      setResolutions(next);
      const text = side === "ours" ? versions.ours : versions.theirs;
      setResultText(text);
      const ed = resultEdRef.current;
      if (ed) {
        suppressResultChangeRef.current = true;
        ed.setValue(text);
        suppressResultChangeRef.current = false;
      }
    },
    [versions],
  );

  // Mount 3 synchronized Monaco editors
  useEffect(() => {
    if (!versions || !oursHostRef.current || !resultHostRef.current || !theirsHostRef.current) {
      return;
    }
    initMonaco();
    const opts: monaco.editor.IStandaloneEditorConstructionOptions = {
      language: monacoLang,
      theme: getMonacoThemeName(settings?.theme),
      automaticLayout: true,
      fontFamily: settings?.fontFamily,
      fontSize: settings?.fontSize ?? 14,
      tabSize: settings?.tabSize ?? 4,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      glyphMargin: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 4,
      wordWrap: "off",
      unicodeHighlight: {
        ambiguousCharacters: Boolean(settings?.highlightAmbiguousCharacters),
      },
    };

    const oursEd = monaco.editor.create(oursHostRef.current, {
      ...opts,
      value: versions.ours,
      readOnly: true,
    });
    const resultEd = monaco.editor.create(resultHostRef.current, {
      ...opts,
      value: resultText,
      readOnly: false,
    });
    const theirsEd = monaco.editor.create(theirsHostRef.current, {
      ...opts,
      value: versions.theirs,
      readOnly: true,
    });

    oursEdRef.current = oursEd;
    resultEdRef.current = resultEd;
    theirsEdRef.current = theirsEd;

    // Highlight conflict / single-side ranges in Ours and Theirs
    const oDecs: monaco.editor.IModelDeltaDecoration[] = [];
    const tDecs: monaco.editor.IModelDeltaDecoration[] = [];
    for (const ch of versions.chunks) {
      if (ch.kind === "common") continue;
      const cls =
        ch.kind === "conflict"
          ? "hm-diff-line-delete"
          : ch.kind === "ours"
            ? "hm-diff-line-modify"
            : "hm-diff-line-insert";
      if (ch.oursCount > 0) {
        oDecs.push({
          range: new monaco.Range(ch.oursStart, 1, ch.oursStart + ch.oursCount - 1, 1),
          options: { isWholeLine: true, className: cls },
        });
      }
      if (ch.theirsCount > 0) {
        tDecs.push({
          range: new monaco.Range(ch.theirsStart, 1, ch.theirsStart + ch.theirsCount - 1, 1),
          options: { isWholeLine: true, className: cls },
        });
      }
    }
    oursEd.createDecorationsCollection(oDecs);
    theirsEd.createDecorationsCollection(tDecs);

    const sub = resultEd.onDidChangeModelContent(() => {
      if (suppressResultChangeRef.current) return;
      setResultText(resultEd.getValue());
    });

    return () => {
      sub.dispose();
      oursEd.dispose();
      resultEd.dispose();
      theirsEd.dispose();
      oursEdRef.current = null;
      resultEdRef.current = null;
      theirsEdRef.current = null;
    };
  }, [versions, monacoLang, settings?.theme, settings?.fontFamily, settings?.fontSize, settings?.tabSize, settings?.highlightAmbiguousCharacters]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!relPath) return null;

  const handleClose = () => {
    if (remainingConflicts > 0) {
      if (!window.confirm(t("merge.closeWithConflictsConfirm", { count: remainingConflicts }))) {
        return;
      }
    }
    openThreeWayMerge(null);
  };

  const handleApply = async () => {
    if (!versions) return;
    if (remainingConflicts > 0 || resultText.includes("<<<<<<< Yours")) {
      if (!window.confirm("合并结果中仍包含未解决的冲突标记，确定保存并标记已解决吗？")) {
        return;
      }
    }
    setSaving(true);
    try {
      await api.gitResolveConflict({
        projectId,
        relPath,
        content: resultText,
        encoding: versions.encoding,
        hasBom: versions.hasBom,
        eol: versions.eol,
      });
      useNotifications.getState().push("success", `已保存合并结果并标记解决：${relPath}`);
      openThreeWayMerge(null);
    } catch (err) {
      const ae = parseAppError(err);
      useNotifications.getState().push("error", ae.message, ae.detail ?? undefined);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="hm-modal-backdrop" style={{ zIndex: 2700 }}>
      <div
        className="hm-modal"
        style={{
          width: "96vw",
          height: "92vh",
          maxWidth: "none",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Header & Magic Wand Toolbar */}
        <div className="hm-modal-header" style={{ gap: 10 }}>
          <span style={{ fontWeight: 600 }}>
            {t("merge.threeWayTitle", { path: relPath })}
          </span>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, marginLeft: "auto" }}>
            <span
              style={{
                fontSize: 11.5,
                padding: "2px 8px",
                borderRadius: 10,
                background: remainingConflicts > 0 ? "var(--danger-bg)" : "var(--info-bg)",
                color: remainingConflicts > 0 ? "var(--danger-text)" : "var(--success)",
                fontWeight: 600,
              }}
            >
              {remainingConflicts > 0
                ? t("merge.remainingConflicts", { count: remainingConflicts })
                : t("merge.allResolved")}
            </span>
            <button
              type="button"
              className="hm-btn"
              style={{ height: 24, fontSize: 11.5 }}
              onClick={handleAutoResolveNonConflicting}
            >
              <Wand2 size={13} color="var(--accent)" />
              {t("merge.autoResolveNonConflicting")}
            </button>
            <button
              type="button"
              className="hm-btn"
              style={{ height: 24, fontSize: 11.5 }}
              onClick={() => handleAcceptAllSide("ours")}
            >
              {t("merge.acceptAllLeft")}
            </button>
            <button
              type="button"
              className="hm-btn"
              style={{ height: 24, fontSize: 11.5 }}
              onClick={() => handleAcceptAllSide("theirs")}
            >
              {t("merge.acceptAllRight")}
            </button>
            <button type="button" className="hm-icon-btn" onClick={handleClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Chunk Resolution Strip (>> / << / Both / × per chunk) */}
        {actionableChunks.length > 0 && (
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
            }}
          >
            <span style={{ fontSize: 11, color: "var(--text-muted)", flexShrink: 0 }}>
              <Sparkles size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
              改动块操作 ({actionableChunks.length})：
            </span>
            {actionableChunks.map((ch, i) => {
              const res = resolutions[ch.id] ?? "pending";
              const isConflict = ch.kind === "conflict";
              const badgeColor =
                res !== "pending"
                  ? "var(--text-muted)"
                  : isConflict
                    ? "var(--danger)"
                    : ch.kind === "ours"
                      ? "var(--git-modified)"
                      : "var(--git-added)";
              return (
                <div
                  key={ch.id}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    padding: "2px 6px",
                    borderRadius: 4,
                    border: `1px solid ${badgeColor}`,
                    background: "var(--bg-elevated)",
                    fontSize: 11,
                    flexShrink: 0,
                  }}
                >
                  <button
                    type="button"
                    className="hm-btn hm-btn-ghost"
                    style={{ height: 18, padding: "0 4px", fontSize: 11, color: badgeColor, fontWeight: 600 }}
                    onClick={() => {
                      if (ch.oursStart > 0) oursEdRef.current?.revealLineInCenter(ch.oursStart);
                      if (ch.theirsStart > 0) theirsEdRef.current?.revealLineInCenter(ch.theirsStart);
                    }}
                  >
                    #{i + 1} {isConflict ? "冲突" : ch.kind === "ours" ? "左改" : ch.kind === "theirs" ? "右改" : "同改"}
                  </button>
                  <button
                    type="button"
                    className={`hm-icon-btn${res === "ours" ? " active" : ""}`}
                    style={{ width: 20, height: 18 }}
                    title="采用左侧 (>>)"
                    onClick={() => updateResolution(ch.id, "ours")}
                  >
                    <ChevronsRight size={12} />
                  </button>
                  <button
                    type="button"
                    className={`hm-icon-btn${res === "theirs" ? " active" : ""}`}
                    style={{ width: 20, height: 18 }}
                    title="采用右侧 (<<)"
                    onClick={() => updateResolution(ch.id, "theirs")}
                  >
                    <ChevronsLeft size={12} />
                  </button>
                  {isConflict && (
                    <button
                      type="button"
                      className={`hm-btn hm-btn-ghost${res === "both-ot" ? " active" : ""}`}
                      style={{ height: 18, padding: "0 4px", fontSize: 10 }}
                      title="同时保留两侧（先左后右）"
                      onClick={() => updateResolution(ch.id, "both-ot")}
                    >
                      两者
                    </button>
                  )}
                  <button
                    type="button"
                    className={`hm-icon-btn${res === "ignored" ? " active" : ""}`}
                    style={{ width: 18, height: 18 }}
                    title="忽略改动（保留基准）"
                    onClick={() => updateResolution(ch.id, "ignored")}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Three-Column Pane Headers */}
        <div
          style={{
            height: 24,
            display: "grid",
            gridTemplateColumns: "1fr 1.15fr 1fr",
            background: "var(--bg-panel-header)",
            borderBottom: "1px solid var(--border-subtle)",
            fontSize: 11.5,
            color: "var(--text-secondary)",
            flexShrink: 0,
          }}
        >
          <div style={{ padding: "3px 10px", borderRight: "1px solid var(--border-subtle)" }}>
            {t("merge.yoursHeader")}
          </div>
          <div style={{ padding: "3px 10px", borderRight: "1px solid var(--border-subtle)", color: "var(--text-bright)", fontWeight: 600 }}>
            {t("merge.resultHeader")}
          </div>
          <div style={{ padding: "3px 10px" }}>{t("merge.theirsHeader")}</div>
        </div>

        {/* Three Monaco Editors */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "grid",
            gridTemplateColumns: "1fr 1.15fr 1fr",
          }}
        >
          <div ref={oursHostRef} style={{ height: "100%", borderRight: "1px solid var(--border-subtle)" }} />
          <div ref={resultHostRef} style={{ height: "100%", borderRight: "1px solid var(--border-subtle)" }} />
          <div ref={theirsHostRef} style={{ height: "100%" }} />
        </div>

        {/* Footer */}
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={handleClose}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={saving}
            onClick={() => void handleApply()}
          >
            <Check size={13} />
            {t("merge.applyResolve")}
          </button>
        </div>
      </div>
    </div>
  );
};
