import React from "react";
import ReactDOM from "react-dom/client";
import "./i18n";
import "./theme/darcula.css";
import { applyDocumentTheme, getInitialTheme } from "./theme/themeUtils";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useNotifications } from "./stores/notifications";
import { MainWindow } from "./windows/main/MainWindow";
import { StandaloneDiffWindow } from "./windows/diff/StandaloneDiffWindow";

// Apply cached/default theme synchronously before first paint (defaults to "light")
applyDocumentTheme(getInitialTheme());

// Capture unexpected runtime errors/rejections so they are surfaced cleanly instead of failing silently
window.addEventListener("error", (ev) => {
  console.error("[Hammer window.error]", ev.error ?? ev.message);
});
window.addEventListener("unhandledrejection", (ev) => {
  console.error("[Hammer unhandledrejection]", ev.reason);
  const msg =
    ev.reason instanceof Error
      ? ev.reason.message
      : typeof ev.reason === "string"
        ? ev.reason
        : null;
  if (msg && !msg.includes("ResizeObserver")) {
    useNotifications.getState().push("error", "操作遇到未处理异常", msg);
  }
});

const viewParam = new URLSearchParams(window.location.search).get("view");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {viewParam === "diff" ? <StandaloneDiffWindow /> : <MainWindow />}
    </ErrorBoundary>
  </React.StrictMode>,
);
