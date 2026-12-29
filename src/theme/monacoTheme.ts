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

  // Warm Alabaster Light Editor Theme (Craft-inspired, low glare)
  monaco.editor.defineTheme("hammer-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "", foreground: "272420", background: "FAF8F4" },
      { token: "comment", foreground: "91887B", fontStyle: "italic" },
      { token: "keyword", foreground: "2B54A8", fontStyle: "bold" },
      { token: "string", foreground: "257342" },
      { token: "number", foreground: "9E5C1F" },
      { token: "regexp", foreground: "3B6EC9" },
      { token: "type", foreground: "1D6B7D" },
      { token: "class", foreground: "272420" },
      { token: "function", foreground: "1D6B7D" },
      { token: "variable", foreground: "272420" },
      { token: "attribute.name", foreground: "2B54A8" },
      { token: "tag", foreground: "2B54A8" },
      { token: "delimiter", foreground: "5E564C" },
      { token: "key", foreground: "7C3B8E" },
      { token: "string.key.json", foreground: "7C3B8E" },
      { token: "string.value.json", foreground: "257342" },
    ],
    colors: {
      "editor.background": "#FAF8F4",
      "editor.foreground": "#272420",
      "editor.lineHighlightBackground": "#F2EDE4",
      "editor.selectionBackground": "#CBE0FA",
      "editor.inactiveSelectionBackground": "#E1E9F4",
      "editor.selectionHighlightBackground": "#A6CCF859",
      "editor.selectionHighlightBorder": "#3B6EC970",
      "editor.wordHighlightBackground": "#8C82751C",
      "editor.wordHighlightTextBackground": "#8C82751C",
      "editor.wordHighlightStrongBackground": "#3B6EC91E",
      "editorLineNumber.foreground": "#9E9487",
      "editorLineNumber.activeForeground": "#4A433A",
      "editorCursor.foreground": "#3B6EC9",
      "editorGutter.background": "#F2EDE4",
      "editorWidget.background": "#F6F2EA",
      "editorWidget.foreground": "#2D2924",
      "editorWidget.border": "#D9D1C5",
      "editorHoverWidget.background": "#F8F4EC",
      "editorHoverWidget.border": "#D9D1C5",
      "menu.background": "#FBF8F2",
      "menu.foreground": "#2D2924",
      "menu.selectionBackground": "#E2ECFA",
      "menu.selectionForeground": "#1C2433",
      "menu.separatorBackground": "#E2DAD0",
      "menu.border": "#D4CBBF",
      "quickInput.background": "#FBF8F2",
      "quickInput.foreground": "#2D2924",
      "quickInputTitle.background": "#F2EDE4",
      "quickInputList.focusBackground": "#E2ECFA",
      "quickInputList.focusForeground": "#1C2433",
      "list.hoverBackground": "#EFEAE1",
      "list.activeSelectionBackground": "#E2ECFA",
      "list.activeSelectionForeground": "#1C2433",
      "list.focusBackground": "#E2ECFA",
      "list.highlightForeground": "#3B6EC9",
      "input.background": "#FFFDF9",
      "input.foreground": "#2D2924",
      "input.border": "#D4CBBF",
      "focusBorder": "#3B6EC9",
      "widget.shadow": "#34281A24",
      "editorIndentGuide.background1": "#EAE4D9",
      "editorIndentGuide.activeBackground1": "#CEC5B7",
      "scrollbarSlider.background": "#9A8F8044",
      "scrollbarSlider.hoverBackground": "#857B6D77",
    },
  });

  // Warm Charcoal Dark Editor Theme (Low blue-light, eye-friendly)
  monaco.editor.defineTheme("hammer-darcula", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "", foreground: "D4CEC4", background: "1D1B19" },
      { token: "comment", foreground: "7E776D", fontStyle: "italic" },
      { token: "keyword", foreground: "D89B74" },
      { token: "string", foreground: "7EC289" },
      { token: "number", foreground: "5BC0C9" },
      { token: "regexp", foreground: "6DCAD4" },
      { token: "type", foreground: "C7BC74" },
      { token: "class", foreground: "C7BC74" },
      { token: "function", foreground: "76B2F5" },
      { token: "variable", foreground: "D4CEC4" },
      { token: "attribute.name", foreground: "C4BEB4" },
      { token: "tag", foreground: "DEC085" },
      { token: "delimiter", foreground: "A69F95" },
      { token: "key", foreground: "CF8EC4" },
      { token: "string.key.json", foreground: "CF8EC4" },
      { token: "string.value.json", foreground: "7EC289" },
    ],
    colors: {
      "editor.background": "#1D1B19",
      "editor.foreground": "#D4CEC4",
      "editor.lineHighlightBackground": "#272421",
      "editor.selectionBackground": "#2C4773",
      "editor.inactiveSelectionBackground": "#293549",
      "editor.selectionHighlightBackground": "#4A7EC74D",
      "editor.selectionHighlightBorder": "#73A2F280",
      "editor.wordHighlightBackground": "#B0A79A22",
      "editor.wordHighlightTextBackground": "#B0A79A22",
      "editor.wordHighlightStrongBackground": "#73A2F228",
      "editorLineNumber.foreground": "#756E64",
      "editorLineNumber.activeForeground": "#C8C1B6",
      "editorCursor.foreground": "#73A2F2",
      "editorGutter.background": "#24211E",
      "editorWidget.background": "#282522",
      "editorWidget.foreground": "#D4CEC4",
      "editorWidget.border": "#46413B",
      "editorHoverWidget.background": "#282522",
      "editorHoverWidget.border": "#46413B",
      "menu.background": "#2A2623",
      "menu.foreground": "#D4CEC4",
      "menu.selectionBackground": "#2C4773",
      "menu.selectionForeground": "#F6F2EB",
      "menu.separatorBackground": "#3D3833",
      "menu.border": "#46413B",
      "quickInput.background": "#2A2623",
      "quickInput.foreground": "#D4CEC4",
      "quickInputTitle.background": "#24211E",
      "quickInputList.focusBackground": "#2C4773",
      "quickInputList.focusForeground": "#F6F2EB",
      "list.hoverBackground": "#34302C",
      "list.activeSelectionBackground": "#2C4773",
      "list.activeSelectionForeground": "#F6F2EB",
      "list.focusBackground": "#2C4773",
      "list.highlightForeground": "#73A2F2",
      "input.background": "#1D1B19",
      "input.foreground": "#D4CEC4",
      "input.border": "#46413B",
      "focusBorder": "#6698EC",
      "widget.shadow": "#00000088",
      "editorIndentGuide.background1": "#2C2925",
      "editorIndentGuide.activeBackground1": "#4E4942",
      "scrollbarSlider.background": "#7C74694D",
      "scrollbarSlider.hoverBackground": "#948B7F80",
    },
  });

  registerMonacoLinkOpener();

  monaco.editor.setTheme(getMonacoThemeName(document.documentElement.dataset.theme));
}
