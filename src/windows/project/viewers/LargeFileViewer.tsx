import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, FileWarning } from "lucide-react";
import { api } from "@/ipc/client";
import type { FileContent, Scope } from "@/ipc/types";

interface Props {
  scope: Scope;
  content: FileContent;
}

const CHUNK_BYTES = 256 * 1024;

export const LargeFileViewer: React.FC<Props> = ({ scope, content }) => {
  const { t } = useTranslation();
  const [offset, setOffset] = useState(0);
  const [text, setText] = useState(content.text ?? "");
  const [loading, setLoading] = useState(false);

  const loadChunk = async (nextOffset: number) => {
    setLoading(true);
    try {
      const res = await api.fsReadBytes(scope, content.relPath, nextOffset, CHUNK_BYTES, true);
      setOffset(nextOffset);
      setText(res.textPreview ?? "");
    } finally {
      setLoading(false);
    }
  };

  const sizeMb = (content.size / (1024 * 1024)).toFixed(1);
  const startKb = Math.floor(offset / 1024);
  const endKb = Math.min(Math.ceil(content.size / 1024), Math.floor((offset + CHUNK_BYTES) / 1024));

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg-base)" }}>
      <div
        style={{
          padding: "6px 12px",
          background: "var(--warning-bg)",
          borderBottom: "1px solid var(--warning-border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 12,
          color: "var(--warning-text)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <FileWarning size={15} />
          <span>{t("editor.largeFileNotice", { size: `${sizeMb} MB` })}</span>
          <span style={{ color: "var(--text-secondary)" }}>
            （当前显示：{startKb} KB – {endKb} KB）
          </span>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 22 }}
            disabled={offset === 0 || loading}
            onClick={() => void loadChunk(Math.max(0, offset - CHUNK_BYTES))}
          >
            <ChevronLeft size={13} />
            {t("editor.loadPrevChunk")}
          </button>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 22 }}
            disabled={offset + CHUNK_BYTES >= content.size || loading}
            onClick={() => void loadChunk(offset + CHUNK_BYTES)}
          >
            {t("editor.loadNextChunk")}
            <ChevronRight size={13} />
          </button>
        </div>
      </div>

      <pre
        style={{
          flex: 1,
          margin: 0,
          padding: 14,
          overflow: "auto",
          fontFamily: "var(--font-mono)",
          fontSize: 12.5,
          lineHeight: 1.55,
          color: "var(--text-primary)",
          userSelect: "text",
          whiteSpace: "pre",
        }}
      >
        {text}
      </pre>
    </div>
  );
};
