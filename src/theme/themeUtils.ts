import * as monaco from "monaco-editor";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "hammer.theme";

export function normalizeTheme(raw?: string | null): ThemeMode {
  if (raw === "dark" || raw === "darcula") return "dark";
  return "light";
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
