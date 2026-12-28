import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Binary, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "@/ipc/client";
import type { FileContent, Scope } from "@/ipc/types";

interface Props {
  scope: Scope;
  content: FileContent;
}

const CHUNK_SIZE = 4096;

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const BinaryHexViewer: React.FC<Props> = ({ scope, content }) => {
  const { t } = useTranslation();
  const [hexMode, setHexMode] = useState(false);
  const [offset, setOffset] = useState(0);
  const [bytes, setBytes] = useState<Uint8Array>(new Uint8Array());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!hexMode) return;
    setLoading(true);
    void api
      .fsReadBytes(scope, content.relPath, offset, CHUNK_SIZE, false)
      .then((res) => setBytes(decodeBase64ToBytes(res.base64)))
      .finally(() => setLoading(false));
  }, [hexMode, offset, content.relPath, scope]);

  if (!hexMode) {
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          background: "var(--bg-base)",
          color: "var(--text-secondary)",
        }}
      >
        <Binary size={40} color="var(--text-muted)" />
        <div style={{ fontSize: 13 }}>
          {t("editor.binaryNotice", { size: formatSize(content.size) })}
        </div>
        <button
          type="button"
          className="hm-btn hm-btn-primary"
          onClick={() => setHexMode(true)}
        >
          {t("editor.openHexView")}
        </button>
      </div>
    );
  }

  const rows: { addr: string; hex: string; ascii: string }[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const slice = bytes.slice(i, i + 16);
    const addr = (offset + i).toString(16).padStart(8, "0").toUpperCase();
    const hexParts: string[] = [];
    let ascii = "";
    for (let j = 0; j < 16; j++) {
      if (j < slice.length) {
        const b = slice[j];
        hexParts.push(b.toString(16).padStart(2, "0").toUpperCase());
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ".";
      } else {
        hexParts.push("  ");
        ascii += " ";
      }
    }
    rows.push({
      addr,
      hex: `${hexParts.slice(0, 8).join(" ")}  ${hexParts.slice(8).join(" ")}`,
      ascii,
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg-base)" }}>
      <div
        style={{
          height: 34,
          padding: "0 12px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 12,
        }}
      >
        <span style={{ color: "var(--text-bright)" }}>
          十六进制只读视图 — 偏移 0x{offset.toString(16).toUpperCase()} / {formatSize(content.size)}
        </span>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 22 }}
            disabled={offset === 0 || loading}
            onClick={() => setOffset((o) => Math.max(0, o - CHUNK_SIZE))}
          >
            <ChevronLeft size={13} />
            {t("editor.loadPrevChunk")}
          </button>
          <button
            type="button"
            className="hm-btn"
            style={{ height: 22 }}
            disabled={offset + CHUNK_SIZE >= content.size || loading}
            onClick={() => setOffset((o) => o + CHUNK_SIZE)}
          >
            {t("editor.loadNextChunk")}
            <ChevronRight size={13} />
          </button>
        </div>
      </div>

      <div
        style={{
          flex: 1,
          overflow: "auto",
          padding: 12,
          fontFamily: "var(--font-mono)",
          fontSize: 12,
          lineHeight: 1.6,
          userSelect: "text",
        }}
      >
        {rows.map((r) => (
          <div key={r.addr} style={{ display: "flex", gap: 18, whiteSpace: "pre" }}>
            <span style={{ color: "var(--git-modified)" }}>{r.addr}</span>
            <span style={{ color: "var(--text-bright)" }}>{r.hex}</span>
            <span style={{ color: "var(--git-added)" }}>{r.ascii}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
