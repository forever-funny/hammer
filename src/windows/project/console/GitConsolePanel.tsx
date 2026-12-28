import React, { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Trash2 } from "lucide-react";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";

interface Props {
  store: ProjectStoreApi;
}

export const GitConsolePanel: React.FC<Props> = ({ store }) => {
  const { t } = useTranslation();
  const logs = useStore(store, (s) => s.consoleLogs);
  const clear = useStore(store, (s) => s.clearConsoleLogs);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [logs.length]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg-base)" }}>
      <div
        style={{
          height: 28,
          padding: "0 10px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 11.5,
          flexShrink: 0,
        }}
      >
        <span style={{ color: "var(--text-secondary)" }}>{t("console.title")}</span>
        <button
          type="button"
          className="hm-icon-btn"
          title={t("console.clear")}
          onClick={clear}
        >
          <Trash2 size={13} />
        </button>
      </div>

      <div
        style={{
          flex: 1,
          overflow: "auto",
          padding: "8px 12px",
          fontFamily: "var(--font-mono)",
          fontSize: 11.5,
          lineHeight: 1.55,
          userSelect: "text",
        }}
      >
        {logs.length === 0 ? (
          <div style={{ color: "var(--text-muted)", padding: 12 }}>{t("console.empty")}</div>
        ) : (
          logs.map((entry) => (
            <div key={entry.id} style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ color: "var(--text-muted)" }}>[{entry.timestamp}]</span>
                <span style={{ color: "var(--accent)", fontWeight: 600 }}>$ {entry.command}</span>
                <span
                  style={{
                    color: entry.exitCode === 0 ? "var(--git-added)" : "var(--danger)",
                    fontSize: 11,
                  }}
                >
                  {t("console.exitCode", { code: entry.exitCode })} ·{" "}
                  {t("console.duration", { ms: entry.durationMs })}
                </span>
              </div>
              {entry.stdout.trim() && (
                <pre style={{ margin: "2px 0 0 14px", color: "var(--text-primary)", whiteSpace: "pre-wrap" }}>
                  {entry.stdout.trim()}
                </pre>
              )}
              {entry.stderr.trim() && (
                <pre
                  style={{
                    margin: "2px 0 0 14px",
                    color: entry.exitCode === 0 ? "var(--text-secondary)" : "var(--danger-text)",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {entry.stderr.trim()}
                </pre>
              )}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
