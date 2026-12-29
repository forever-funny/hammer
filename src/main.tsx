import React from "react";
import ReactDOM from "react-dom/client";
import "./i18n";
import "./theme/darcula.css";
import {
  applyDocumentTheme,
  applyDocumentUiFontSize,
  getInitialTheme,
  getInitialUiFontSize,
} from "./theme/themeUtils";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installNativeContextMenuGuard } from "./components/nativeContextMenu";
import {
  extractUnhandledRejectionMessage,
  isBenignUnhandledRejection,
} from "./components/unhandledRejection";
import { useNotifications } from "./stores/notifications";
import { MainWindow } from "./windows/main/MainWindow";
import { StandaloneDiffWindow } from "./windows/diff/StandaloneDiffWindow";

// Apply cached/default theme and UI font size synchronously before first paint (defaults to "light", 13px)
applyDocumentTheme(getInitialTheme());
applyDocumentUiFontSize(getInitialUiFontSize());

// Hide WebView2's default browser context menu (Save As, Print, More Tools) outside editable inputs
installNativeContextMenuGuard();

// Capture unexpected runtime errors/rejections so they are surfaced cleanly instead of failing silently
window.addEventListener("error", (ev) => {
  console.error("[Hammer window.error]", ev.error ?? ev.message);
});
window.addEventListener("unhandledrejection", (ev) => {
  if (isBenignUnhandledRejection(ev.reason)) {
    ev.preventDefault();
    return;
  }
  console.error("[Hammer unhandledrejection]", ev.reason);
  const msg = extractUnhandledRejectionMessage(ev.reason);
  if (msg) {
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
