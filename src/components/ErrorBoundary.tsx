import React from "react";
import { AlertTriangle, RotateCw } from "lucide-react";

interface State {
  hasError: boolean;
  message: string;
  stack: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "", stack: "" };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || String(error),
      stack: error?.stack || "",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[Hammer ErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        style={{
          height: "100vh",
          width: "100vw",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-canvas, var(--bg-base))",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="hm-modal"
          style={{
            width: 520,
            maxWidth: "92vw",
            padding: 20,
            gap: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <AlertTriangle size={20} color="var(--danger)" />
            <span style={{ fontSize: 15, fontWeight: 600, color: "var(--text-bright)" }}>
              界面渲染遇到意外异常
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.6 }}>
            已拦截本次异常以防止程序闪退。你的未保存草稿已受保护，可以尝试恢复界面或重新加载。
          </div>
          <pre
            style={{
              margin: 0,
              padding: 10,
              borderRadius: "var(--radius-sm, 6px)",
              background: "var(--bg-code)",
              border: "1px solid var(--border-subtle)",
              fontSize: 11,
              fontFamily: "var(--font-mono)",
              color: "var(--danger-text)",
              maxHeight: 180,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              userSelect: "text",
            }}
          >
            {this.state.message}
            {this.state.stack ? `\n\n${this.state.stack}` : ""}
          </pre>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              type="button"
              className="hm-btn"
              onClick={() => this.setState({ hasError: false, message: "", stack: "" })}
            >
              尝试继续
            </button>
            <button
              type="button"
              className="hm-btn hm-btn-primary"
              onClick={() => window.location.reload()}
            >
              <RotateCw size={13} />
              重新加载界面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
