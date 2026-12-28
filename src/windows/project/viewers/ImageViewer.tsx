import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Code2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { toAssetUrl } from "@/ipc/client";
import type { FileContent } from "@/ipc/types";

interface Props {
  content: FileContent;
  onToggleSvgSource?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ImageViewer: React.FC<Props> = ({ content, onToggleSvgSource }) => {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(1);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const src = toAssetUrl(content.absPath);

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
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("editor.zoomOut")}
            onClick={() => setZoom((z) => Math.max(0.1, Number((z - 0.25).toFixed(2))))}
          >
            <ZoomOut size={14} />
          </button>
          <span style={{ minWidth: 44, textAlign: "center", color: "var(--text-bright)" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("editor.zoomIn")}
            onClick={() => setZoom((z) => Math.min(8, Number((z + 0.25).toFixed(2))))}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="hm-icon-btn"
            title={t("editor.zoomReset")}
            onClick={() => setZoom(1)}
          >
            <RotateCcw size={13} />
          </button>
          {content.isSvg && onToggleSvgSource && (
            <button
              type="button"
              className="hm-btn"
              style={{ marginLeft: 8, height: 22 }}
              onClick={onToggleSvgSource}
            >
              <Code2 size={13} />
              {t("editor.viewSource")}
            </button>
          )}
        </div>
        <div style={{ color: "var(--text-secondary)", display: "flex", gap: 12 }}>
          {dims && <span>{dims.w} × {dims.h} px</span>}
          <span>{formatBytes(content.size)}</span>
          {content.mime && <span>{content.mime}</span>}
        </div>
      </div>

      <div
        style={{
          flex: 1,
          overflow: "auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          backgroundImage:
            "linear-gradient(45deg, var(--bg-checker) 25%, transparent 25%), linear-gradient(-45deg, var(--bg-checker) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg-checker) 75%), linear-gradient(-45deg, transparent 75%, var(--bg-checker) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
        <img
          src={src}
          alt={content.relPath}
          onLoad={(e) =>
            setDims({
              w: e.currentTarget.naturalWidth,
              h: e.currentTarget.naturalHeight,
            })
          }
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: "center center",
            maxWidth: zoom === 1 ? "100%" : "none",
            maxHeight: zoom === 1 ? "100%" : "none",
            boxShadow: "0 6px 24px rgba(0,0,0,0.5)",
          }}
        />
      </div>
    </div>
  );
};
