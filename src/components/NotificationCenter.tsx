import React, { useState } from "react";
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X, ChevronDown, ChevronRight } from "lucide-react";
import { useNotifications, type NotificationItem } from "@/stores/notifications";

function LevelIcon({ level }: { level: NotificationItem["level"] }) {
  switch (level) {
    case "success":
      return <CheckCircle2 size={15} color="var(--success)" />;
    case "warning":
      return <AlertTriangle size={15} color="var(--warning)" />;
    case "error":
      return <AlertCircle size={15} color="var(--danger)" />;
    default:
      return <Info size={15} color="var(--accent)" />;
  }
}

function ToastCard({ item, onDismiss }: { item: NotificationItem; onDismiss: () => void }) {
  const [expanded, setExpanded] = useState(item.level === "error");
  return (
    <div
      style={{
        background: "var(--bg-floating)",
        backdropFilter: "var(--glass-blur-strong)",
        WebkitBackdropFilter: "var(--glass-blur-strong)",
        border: `1px solid ${item.level === "error" ? "var(--danger-border)" : "var(--border-strong)"}`,
        borderRadius: "var(--radius-card)",
        padding: "11px 13px",
        boxShadow: "var(--shadow-popover), var(--glass-highlight)",
        width: 380,
        maxWidth: "90vw",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <div style={{ marginTop: 1, flexShrink: 0 }}>
          <LevelIcon level={item.level} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: "var(--text-bright)", fontSize: 12, fontWeight: 500, wordBreak: "break-word" }}>
            {item.title}
          </div>
          {item.actions && item.actions.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
              {item.actions.map((act, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={`hm-btn${act.primary ? " hm-btn-primary" : ""}`}
                  style={{ height: 22, padding: "0 8px", fontSize: 11 }}
                  onClick={() => {
                    onDismiss();
                    void act.onClick();
                  }}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
          {item.detail && (
            <div style={{ marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--accent)",
                  fontSize: 11,
                  padding: 0,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 2,
                }}
              >
                {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {expanded ? "收起输出" : "查看输出详情"}
              </button>
              {expanded && (
                <pre
                  style={{
                    margin: "6px 0 0",
                    padding: 8,
                    background: "var(--bg-code)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 4,
                    fontSize: 11,
                    fontFamily: "var(--font-mono)",
                    color: "var(--text-primary)",
                    maxHeight: 160,
                    overflow: "auto",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-all",
                    userSelect: "text",
                  }}
                >
                  {item.detail}
                </pre>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="hm-icon-btn"
          style={{ width: 20, height: 20, flexShrink: 0 }}
          onClick={onDismiss}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}

export const NotificationCenter: React.FC = () => {
  const { items, dismiss, historyOpen, setHistoryOpen, clearHistory } = useNotifications();
  const visible = items.filter((it) => !it.dismissed).slice(0, 4);

  return (
    <>
      {visible.length > 0 && (
        <div
          style={{
            position: "fixed",
            right: 14,
            bottom: 34,
            display: "flex",
            flexDirection: "column",
            gap: 8,
            zIndex: 2500,
          }}
        >
          {visible.map((item) => (
            <ToastCard key={item.id} item={item} onDismiss={() => dismiss(item.id)} />
          ))}
        </div>
      )}

      {historyOpen && (
        <div
          style={{
            position: "fixed",
            right: 14,
            bottom: 42,
            width: 400,
            maxHeight: 440,
            background: "var(--bg-floating)",
            backdropFilter: "var(--glass-blur-strong)",
            WebkitBackdropFilter: "var(--glass-blur-strong)",
            border: "1px solid var(--border-strong)",
            borderRadius: "var(--radius-panel)",
            boxShadow: "var(--shadow-modal), var(--glass-highlight)",
            zIndex: 2600,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "8px 12px",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            <span style={{ fontWeight: 600, color: "var(--text-bright)", fontSize: 12 }}>通知历史</span>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="hm-btn hm-btn-ghost"
                style={{ height: 22, padding: "0 6px" }}
                onClick={clearHistory}
              >
                清空
              </button>
              <button
                type="button"
                className="hm-icon-btn"
                onClick={() => setHistoryOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
          </div>
          <div style={{ overflow: "auto", flex: 1, padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {items.length === 0 ? (
              <div style={{ color: "var(--text-muted)", textAlign: "center", padding: 24, fontSize: 12 }}>
                暂无通知记录
              </div>
            ) : (
              items.map((it) => (
                <div
                  key={it.id}
                  style={{
                    background: "var(--bg-panel-sub)",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: 5,
                    padding: "8px 10px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <LevelIcon level={it.level} />
                    <span style={{ flex: 1, color: "var(--text-bright)", fontSize: 12 }}>{it.title}</span>
                    <span style={{ color: "var(--text-muted)", fontSize: 11 }}>{it.timestamp}</span>
                  </div>
                  {it.detail && (
                    <pre
                      style={{
                        margin: "6px 0 0",
                        padding: 6,
                        background: "var(--bg-code)",
                        borderRadius: 4,
                        fontSize: 11,
                        fontFamily: "var(--font-mono)",
                        maxHeight: 110,
                        overflow: "auto",
                        whiteSpace: "pre-wrap",
                        userSelect: "text",
                      }}
                    >
                      {it.detail}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </>
  );
};
