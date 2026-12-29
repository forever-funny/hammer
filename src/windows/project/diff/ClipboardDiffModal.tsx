import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as monaco from "monaco-editor";
import { Columns2, Rows2, X } from "lucide-react";
import {
  detectLanguageByPath,
  getLanguageById,
  getMonacoLanguageId,
} from "@/features/language/detect";
import { initMonaco } from "@/theme/monacoTheme";
import { getMonacoThemeName } from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";

export interface ClipboardDiffState {
  title: string;
  leftLabel: string;
  rightLabel: string;
  leftText: string;
  rightText: string;
  pathForDetect: string;
  languageOverride?: string;
}

interface Props {
  data: ClipboardDiffState | null;
  onClose: () => void;
}

export const ClipboardDiffModal: React.FC<Props> = ({ data, onClose }) => {
  const { t } = useTranslation();
  const settings = useAppConfigStore((s) => s.settings);
  const [sideBySide, setSideBySide] = useState(true);
  const hostRef = useRef<HTMLDivElement>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);

  const monacoLang = useMemo(() => {
    if (!data) return "plaintext";
    const info = data.languageOverride
      ? getLanguageById(data.languageOverride, data.pathForDetect)
      : detectLanguageByPath(data.pathForDetect);
    return getMonacoLanguageId(info);
  }, [data]);

  useEffect(() => {
    if (!data) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data, onClose]);

  useEffect(() => {
    if (!data || !hostRef.current) return;
    initMonaco();

    const curSettings = useAppConfigStore.getState().settings;
    const diffEditor = monaco.editor.createDiffEditor(hostRef.current, {
      theme: getMonacoThemeName(curSettings?.theme),
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: sideBySide,
      fontFamily: curSettings?.fontFamily,
      fontSize: curSettings?.fontSize ?? 14,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      glyphMargin: false,
      lineNumbersMinChars: 3,
      lineDecorationsWidth: 4,
      contextmenu: false,
      unicodeHighlight: {
        ambiguousCharacters: Boolean(curSettings?.highlightAmbiguousCharacters),
      },
    });

    const originalModel = monaco.editor.createModel(data.leftText, monacoLang);
    const modifiedModel = monaco.editor.createModel(data.rightText, monacoLang);
    diffEditor.setModel({ original: originalModel, modified: modifiedModel });
    diffEditorRef.current = diffEditor;

    return () => {
      diffEditor.setModel(null);
      diffEditor.dispose();
      originalModel.dispose();
      modifiedModel.dispose();
      diffEditorRef.current = null;
    };
  }, [data, monacoLang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    diffEditorRef.current?.updateOptions({
      renderSideBySide: sideBySide,
      fontFamily: settings?.fontFamily,
      fontSize: settings?.fontSize ?? 14,
      unicodeHighlight: {
        ambiguousCharacters: Boolean(settings?.highlightAmbiguousCharacters),
      },
    });
    if (data) {
      monaco.editor.setTheme(getMonacoThemeName(settings?.theme));
    }
  }, [sideBySide, settings, data]);

  if (!data) return null;

  const isIdentical = data.leftText === data.rightText;

  return (
    <div
      className="hm-modal-backdrop"
      data-testid="clipboard-diff-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="hm-modal"
        style={{
          width: "86vw",
          height: "80vh",
          maxWidth: 1280,
          maxHeight: "88vh",
        }}
      >
        <div className="hm-modal-header" style={{ padding: "8px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                fontSize: 13,
              }}
            >
              {data.title}
            </span>
            {isIdentical && (
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: "var(--success)",
                }}
              >
                {t("diff.noDifferences")}
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={`hm-icon-btn${sideBySide ? " active" : ""}`}
              style={{ width: 26, height: 26 }}
              title={t("diff.sideBySide")}
              onClick={() => setSideBySide(true)}
            >
              <Columns2 size={14} />
            </button>
            <button
              type="button"
              className={`hm-icon-btn${!sideBySide ? " active" : ""}`}
              style={{ width: 26, height: 26 }}
              title={t("diff.unified")}
              onClick={() => setSideBySide(false)}
            >
              <Rows2 size={14} />
            </button>
            <button
              type="button"
              className="hm-icon-btn"
              style={{ width: 26, height: 26 }}
              title={t("common.close")}
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {sideBySide && (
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
            <div style={{ flex: 1, padding: "0 12px", display: "flex", alignItems: "center" }}>
              {data.leftLabel}
            </div>
            <div
              style={{
                flex: 1,
                padding: "0 12px",
                display: "flex",
                alignItems: "center",
                borderLeft: "1px solid var(--border-subtle)",
                color: "var(--text-bright)",
              }}
            >
              {data.rightLabel}
            </div>
          </div>
        )}

        <div ref={hostRef} style={{ flex: 1, minHeight: 0, background: "var(--bg-base)" }} />
      </div>
    </div>
  );
};
