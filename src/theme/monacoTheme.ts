import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import cssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import { registerMonacoLinkOpener } from "./monacoLinkOpener";
import { getMonacoThemeName } from "./themeUtils";

let initialized = false;

export function initMonaco() {
  if (initialized) return;
  initialized = true;

  // Offline/local Web Workers — zero CDN requests
  const monacoEnv = {
    getWorker(_workerId: string, label: string) {
      if (label === "json") return new jsonWorker();
      if (label === "css" || label === "scss" || label === "less") {
        return new cssWorker();
      }
      if (label === "html" || label === "handlebars" || label === "razor") {
        return new htmlWorker();
      }
      if (label === "typescript" || label === "javascript") {
        return new tsWorker();
      }
      return new editorWorker();
    },
  };
  (self as unknown as { MonacoEnvironment: typeof monacoEnv }).MonacoEnvironment =
    monacoEnv;

  // Relax JSON worker validation for jsonc/tsconfig comments
  monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: "warning",
  });

  // Antigravity Default Light Editor Theme (#FFFFFF / #0A0A0C / #2F75C3)
  monaco.editor.defineTheme("hammer-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "", foreground: "0A0A0C", background: "FFFFFF" },
      { token: "comment", foreground: "6B7280", fontStyle: "italic" },
      { token: "keyword", foreground: "2F75C3", fontStyle: "bold" },
      { token: "string", foreground: "16794B" },
      { token: "number", foreground: "B45309" },
      { token: "regexp", foreground: "2F75C3" },
      { token: "type", foreground: "0E6B8A" },
      { token: "class", foreground: "0A0A0C" },
      { token: "function", foreground: "0E6B8A" },
      { token: "variable", foreground: "0A0A0C" },
      { token: "attribute.name", foreground: "2F75C3" },
      { token: "tag", foreground: "2F75C3" },
      { token: "delimiter", foreground: "525660" },
      { token: "key", foreground: "7C3AED" },
      { token: "string.key.json", foreground: "7C3AED" },
      { token: "string.value.json", foreground: "16794B" },
    ],
    colors: {
      "editor.background": "#FFFFFF",
      "editor.foreground": "#0A0A0C",
      "editor.lineHighlightBackground": "#F5F7FA",
      "editor.selectionBackground": "#CBE0FA",
      "editor.inactiveSelectionBackground": "#E5ECF6",
      "editor.selectionHighlightBackground": "#2F75C32E",
      "editor.selectionHighlightBorder": "#2F75C370",
      "editor.wordHighlightBackground": "#0A0A0C12",
      "editor.wordHighlightTextBackground": "#0A0A0C12",
      "editor.wordHighlightStrongBackground": "#2F75C31E",
      "editorLineNumber.foreground": "#9CA3AF",
      "editorLineNumber.activeForeground": "#0A0A0C",
      "editorCursor.foreground": "#2F75C3",
      "editorGutter.background": "#FAFAFB",
      "editorWidget.background": "#F7F8FA",
      "editorWidget.foreground": "#0A0A0C",
      "editorWidget.border": "#DFE2E8",
      "editorHoverWidget.background": "#FFFFFF",
      "editorHoverWidget.border": "#DFE2E8",
      "menu.background": "#FFFFFF",
      "menu.foreground": "#0A0A0C",
      "menu.selectionBackground": "#E6F0FB",
      "menu.selectionForeground": "#0A0A0C",
      "menu.separatorBackground": "#E5E7EB",
      "menu.border": "#D5D9E0",
      "quickInput.background": "#FFFFFF",
      "quickInput.foreground": "#0A0A0C",
      "quickInputTitle.background": "#F7F8FA",
      "quickInputList.focusBackground": "#E6F0FB",
      "quickInputList.focusForeground": "#0A0A0C",
      "list.hoverBackground": "#F3F4F6",
      "list.activeSelectionBackground": "#E6F0FB",
      "list.activeSelectionForeground": "#0A0A0C",
      "list.focusBackground": "#E6F0FB",
      "list.highlightForeground": "#2F75C3",
      "input.background": "#FFFFFF",
      "input.foreground": "#0A0A0C",
      "input.border": "#D1D5DB",
      "focusBorder": "#2F75C3",
      "widget.shadow": "#0A0A0C1A",
      "editorIndentGuide.background1": "#ECEEF2",
      "editorIndentGuide.activeBackground1": "#CBD2DC",
      "scrollbarSlider.background": "#0A0A0C26",
      "scrollbarSlider.hoverBackground": "#0A0A0C4D",
    },
  });

  // Antigravity Default Dark Editor Theme (#070708 / #FFFFFF / #2F71E3)
  monaco.editor.defineTheme("hammer-darcula", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "", foreground: "ECEEF2", background: "070708" },
      { token: "comment", foreground: "7A8190", fontStyle: "italic" },
      { token: "keyword", foreground: "79B2FF" },
      { token: "string", foreground: "6EE7B7" },
      { token: "number", foreground: "FCD34D" },
      { token: "regexp", foreground: "67E8F9" },
      { token: "type", foreground: "C4B5FD" },
      { token: "class", foreground: "C4B5FD" },
      { token: "function", foreground: "93C5FD" },
      { token: "variable", foreground: "ECEEF2" },
      { token: "attribute.name", foreground: "D0D4DC" },
      { token: "tag", foreground: "79B2FF" },
      { token: "delimiter", foreground: "9A9FA9" },
      { token: "key", foreground: "C4B5FD" },
      { token: "string.key.json", foreground: "C4B5FD" },
      { token: "string.value.json", foreground: "6EE7B7" },
    ],
    colors: {
      "editor.background": "#070708",
      "editor.foreground": "#ECEEF2",
      "editor.lineHighlightBackground": "#111318",
      "editor.selectionBackground": "#1E3A6E",
      "editor.inactiveSelectionBackground": "#172540",
      "editor.selectionHighlightBackground": "#2F71E344",
      "editor.selectionHighlightBorder": "#4B89F080",
      "editor.wordHighlightBackground": "#FFFFFF18",
      "editor.wordHighlightTextBackground": "#FFFFFF18",
      "editor.wordHighlightStrongBackground": "#2F71E330",
      "editorLineNumber.foreground": "#5C6270",
      "editorLineNumber.activeForeground": "#FFFFFF",
      "editorCursor.foreground": "#2F71E3",
      "editorGutter.background": "#0B0C0F",
      "editorWidget.background": "#12141A",
      "editorWidget.foreground": "#ECEEF2",
      "editorWidget.border": "#262A34",
      "editorHoverWidget.background": "#14161D",
      "editorHoverWidget.border": "#262A34",
      "menu.background": "#14161D",
      "menu.foreground": "#ECEEF2",
      "menu.selectionBackground": "#1E3A6E",
      "menu.selectionForeground": "#FFFFFF",
      "menu.separatorBackground": "#232630",
      "menu.border": "#2A2E39",
      "quickInput.background": "#14161D",
      "quickInput.foreground": "#ECEEF2",
      "quickInputTitle.background": "#0F1117",
      "quickInputList.focusBackground": "#1E3A6E",
      "quickInputList.focusForeground": "#FFFFFF",
      "list.hoverBackground": "#1A1D26",
      "list.activeSelectionBackground": "#1E3A6E",
      "list.activeSelectionForeground": "#FFFFFF",
      "list.focusBackground": "#1E3A6E",
      "list.highlightForeground": "#4B89F0",
      "input.background": "#0B0C0F",
      "input.foreground": "#FFFFFF",
      "input.border": "#262A34",
      "focusBorder": "#2F71E3",
      "widget.shadow": "#00000099",
      "editorIndentGuide.background1": "#1B1E26",
      "editorIndentGuide.activeBackground1": "#353A47",
      "scrollbarSlider.background": "#FFFFFF24",
      "scrollbarSlider.hoverBackground": "#FFFFFF48",
    },
  });

  registerMonacoLinkOpener();

  monaco.editor.setTheme(getMonacoThemeName(document.documentElement.dataset.theme));
}
