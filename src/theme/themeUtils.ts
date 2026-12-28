import * as monaco from "monaco-editor";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "hammer.theme";
const UI_FONT_SIZE_STORAGE_KEY = "hammer.uiFontSize";

export const DEFAULT_UI_FONT_SIZE = 13;
export const MIN_UI_FONT_SIZE = 11;
export const MAX_UI_FONT_SIZE = 18;

export function normalizeTheme(raw?: string | null): ThemeMode {
  if (raw === "dark" || raw === "darcula") return "dark";
  return "light";
}

export function normalizeUiFontSize(raw?: number | null): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_UI_FONT_SIZE;
  return Math.max(MIN_UI_FONT_SIZE, Math.min(MAX_UI_FONT_SIZE, Math.round(raw)));
}

export function getTreeRowHeight(uiFontSize?: number | null): number {
  const size = normalizeUiFontSize(uiFontSize);
  return Math.max(24, Math.round(size * 2));
}

export function getSidebarProjectRowHeight(uiFontSize?: number | null): number {
  const size = normalizeUiFontSize(uiFontSize);
  return Math.max(30, Math.round(size * 2.6));
}

export function getSidebarFileRowHeight(uiFontSize?: number | null): number {
  const size = normalizeUiFontSize(uiFontSize);
  return Math.max(28, Math.round(size * 2.45));
}

export function getInitialUiFontSize(): number {
  try {
    const cached = window.localStorage.getItem(UI_FONT_SIZE_STORAGE_KEY);
    if (cached !== null) return normalizeUiFontSize(Number(cached));
  } catch {
    // ignore storage errors
  }
  return DEFAULT_UI_FONT_SIZE;
}

export function applyDocumentUiFontSize(raw?: number | null): number {
  const size = normalizeUiFontSize(raw);
  const root = document.documentElement;
  root.style.setProperty("--font-size-ui", `${size}px`);
  root.style.setProperty("--font-size-ui-sm", `${Math.max(10, size - 1)}px`);
  root.style.setProperty("--font-size-ui-xs", `${Math.max(10, size - 2)}px`);
  root.style.setProperty("--tree-row-height", `${getTreeRowHeight(size)}px`);
  root.style.setProperty(
    "--sidebar-project-row-height",
    `${getSidebarProjectRowHeight(size)}px`,
  );
  root.style.setProperty(
    "--sidebar-file-row-height",
    `${getSidebarFileRowHeight(size)}px`,
  );
  try {
    window.localStorage.setItem(UI_FONT_SIZE_STORAGE_KEY, String(size));
  } catch {
    // ignore
  }
  return size;
}

export function getInitialTheme(): ThemeMode {
  try {
    const cached = window.localStorage.getItem(STORAGE_KEY);
    if (cached === "dark" || cached === "light") return cached;
  } catch {
    // ignore storage errors
  }
  return "light";
}

export function getMonacoThemeName(theme?: string | null): "hammer-light" | "hammer-darcula" {
  return normalizeTheme(theme) === "dark" ? "hammer-darcula" : "hammer-light";
}

export function applyDocumentTheme(raw?: string | null): ThemeMode {
  const mode = normalizeTheme(raw);
  document.documentElement.dataset.theme = mode;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore
  }
  try {
    monaco.editor.setTheme(getMonacoThemeName(mode));
  } catch {
    // Monaco may not be initialized yet
  }
  return mode;
}
