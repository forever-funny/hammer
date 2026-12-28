import * as prettier from "prettier/standalone";
import type { Plugin as PrettierPlugin } from "prettier";
import * as babelPlugin from "prettier/plugins/babel";
import * as estreePlugin from "prettier/plugins/estree";
import * as yamlPlugin from "prettier/plugins/yaml";
import * as markdownPlugin from "prettier/plugins/markdown";
import * as htmlPlugin from "prettier/plugins/html";
import * as postcssPlugin from "prettier/plugins/postcss";
import * as typescriptPlugin from "prettier/plugins/typescript";
import xmlPlugin from "@prettier/plugin-xml";
import { parseTree, printParseErrorCode, type ParseError } from "jsonc-parser";
import { api, parseAppError } from "@/ipc/client";
import type { LanguageInfo } from "@/features/language/detect";

export type FormatKind = NonNullable<LanguageInfo["formatKind"]>;

export interface FormatErrorInfo {
  line: number;
  column: number;
  message: string;
}

export interface FormatOutcome {
  ok: boolean;
  formatted?: string;
  usedFallbackFullDoc?: boolean;
  error?: FormatErrorInfo;
}

const SNIFFABLE_EXTENSIONS = new Set(["", "txt", "log", "out", "tmp", "dat", "text"]);

function offsetToLineCol(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  const clamped = Math.min(offset, text.length);
  for (let i = 0; i < clamped; i++) {
    if (text[i] === "\n") {
      line++;
      column = 1;
    } else {
      column++;
    }
  }
  return { line, column };
}

/**
 * F-FMT-10: Sniffs JSON or XML content for files with unknown / .txt / .log / no extension.
 */
export function sniffContentFormat(relPath: string, text: string): "json" | "xml" | null {
  if (text.length === 0 || text.length > 5 * 1024 * 1024) return null;
  const fileName = relPath.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  if (!SNIFFABLE_EXTENSIONS.has(ext)) return null;

  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const errors: ParseError[] = [];
    parseTree(trimmed, errors, { allowTrailingComma: false, disallowComments: true });
    if (errors.length === 0) {
      return "json";
    }
  }

  if (
    trimmed.startsWith("<?xml") ||
    (/^<[A-Za-z_][\w:.-]*[\s>]/.test(trimmed) &&
      (trimmed.endsWith("/>") || /<\/[A-Za-z_][\w:.-]*>$/.test(trimmed)))
  ) {
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(trimmed, "application/xml");
      if (!doc.querySelector("parsererror")) {
        return "xml";
      }
    }
  }

  return null;
}

/**
 * F-FMT-09: Detects whether a JSON or XML file appears minified / unformatted.
 * Spec 7.4: applies only to JSON/JSONC and XML (< 10 MB):
 *   (lines <= 3 && maxLine > 500) || avgLine > 300
 */
export function detectUnformatted(kind: FormatKind | null, text: string): boolean {
  if (!kind || (kind !== "json" && kind !== "jsonc" && kind !== "xml")) {
    return false;
  }
  if (text.length < 120 || text.length > 10 * 1024 * 1024) {
    return false;
  }
  const lines = text.split(/\r?\n/);
  const nonEmptyCount = Math.max(1, lines.length);
  let maxLen = 0;
  for (const line of lines) {
    if (line.length > maxLen) maxLen = line.length;
  }
  const avgLen = text.length / nonEmptyCount;
  if (lines.length <= 3 && maxLen > 500) return true;
  if (avgLen > 300) return true;
  return false;
}

export function validateSyntax(kind: FormatKind, text: string): FormatErrorInfo | null {
  if (kind === "json" || kind === "jsonc") {
    const errors: ParseError[] = [];
    parseTree(text, errors, {
      allowTrailingComma: kind === "jsonc",
      disallowComments: kind === "json",
    });
    if (errors.length > 0) {
      const first = errors[0];
      const pos = offsetToLineCol(text, first.offset);
      return {
        line: pos.line,
        column: pos.column,
        message: printParseErrorCode(first.error),
      };
    }
    return null;
  }

  if (kind === "xml" && typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    const errNode = doc.querySelector("parsererror");
    if (errNode) {
      const msg = errNode.textContent?.trim() ?? "XML 语法错误";
      const lineMatch = msg.match(/line\s+(\d+)/i);
      const colMatch = msg.match(/column\s+(\d+)/i);
      return {
        line: lineMatch ? Number(lineMatch[1]) : 1,
        column: colMatch ? Number(colMatch[1]) : 1,
        message: msg.split("\n")[0] ?? msg,
      };
    }
  }

  return null;
}

function extractPrettierError(err: unknown): FormatErrorInfo {
  const e = err as {
    loc?: { start?: { line?: number; column?: number } };
    message?: string;
  };
  const line = e?.loc?.start?.line ?? 1;
  const column = e?.loc?.start?.column ?? 1;
  const rawMsg = e?.message ?? String(err);
  const firstLine = rawMsg.split("\n")[0] ?? rawMsg;
  return { line, column, message: firstLine };
}

export async function formatDocument(params: {
  kind: FormatKind;
  text: string;
  tabSize?: number;
  selectionRange?: { start: number; end: number } | null;
}): Promise<FormatOutcome> {
  const { kind, text, tabSize = 2, selectionRange } = params;

  const preErr = validateSyntax(kind, text);
  if (preErr) {
    return { ok: false, error: preErr };
  }

  if (kind === "json") {
    try {
      const parsed = JSON.parse(text);
      return {
        ok: true,
        formatted: `${JSON.stringify(parsed, null, tabSize)}\n`,
        usedFallbackFullDoc: Boolean(selectionRange),
      };
    } catch (err) {
      return { ok: false, error: extractPrettierError(err) };
    }
  }

  if (kind === "toml") {
    try {
      const formatted = await api.formatToml(text, tabSize);
      return {
        ok: true,
        formatted,
        usedFallbackFullDoc: Boolean(selectionRange),
      };
    } catch (err) {
      const appErr = parseAppError(err);
      let line = 1;
      let column = 1;
      let msg = appErr.message;
      if (appErr.detail) {
        try {
          const parsed = JSON.parse(appErr.detail) as {
            line?: number;
            column?: number;
            message?: string;
          };
          line = parsed.line ?? 1;
          column = parsed.column ?? 1;
          msg = parsed.message ?? msg;
        } catch {
          // ignore
        }
      }
      return { ok: false, error: { line, column, message: msg } };
    }
  }

  const supportsRange =
    kind === "javascript" ||
    kind === "typescript" ||
    kind === "css" ||
    kind === "scss" ||
    kind === "less" ||
    kind === "html" ||
    kind === "markdown";

  const parserMap: Record<Exclude<FormatKind, "toml">, string> = {
    json: "json",
    jsonc: "jsonc",
    yaml: "yaml",
    xml: "xml",
    markdown: "markdown",
    html: "html",
    css: "css",
    scss: "scss",
    less: "less",
    javascript: "babel",
    typescript: "typescript",
  };

  try {
    const plugins: PrettierPlugin[] = [
      babelPlugin as unknown as PrettierPlugin,
      estreePlugin as unknown as PrettierPlugin,
      yamlPlugin as unknown as PrettierPlugin,
      markdownPlugin as unknown as PrettierPlugin,
      htmlPlugin as unknown as PrettierPlugin,
      postcssPlugin as unknown as PrettierPlugin,
      typescriptPlugin as unknown as PrettierPlugin,
      xmlPlugin as unknown as PrettierPlugin,
    ];

    const opts: Record<string, unknown> = {
      parser: parserMap[kind],
      plugins,
      tabWidth: tabSize,
      printWidth: 100,
    };

    if (kind === "xml") {
      opts.xmlWhitespaceSensitivity = "ignore";
    }

    let usedFallbackFullDoc = false;
    if (selectionRange && selectionRange.end > selectionRange.start) {
      if (supportsRange) {
        opts.rangeStart = selectionRange.start;
        opts.rangeEnd = selectionRange.end;
      } else {
        usedFallbackFullDoc = true;
      }
    }

    const formatted = await prettier.format(text, opts);
    return { ok: true, formatted, usedFallbackFullDoc };
  } catch (err) {
    return { ok: false, error: extractPrettierError(err) };
  }
}

export function minifyDocument(kind: FormatKind, text: string): FormatOutcome {
  const preErr = validateSyntax(kind, text);
  if (preErr) {
    return { ok: false, error: preErr };
  }
  if (kind === "json") {
    try {
      const parsed = JSON.parse(text);
      return { ok: true, formatted: JSON.stringify(parsed) };
    } catch (err) {
      return { ok: false, error: extractPrettierError(err) };
    }
  }
  if (kind === "xml") {
    const compact = text
      .replace(/>\s+</g, "><")
      .replace(/\r?\n/g, "")
      .trim();
    return { ok: true, formatted: compact };
  }
  return {
    ok: false,
    error: { line: 1, column: 1, message: "当前格式不支持压缩成一行" },
  };
}
