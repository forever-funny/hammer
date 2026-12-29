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

function shiftErrorPosition(
  err: FormatErrorInfo,
  prefixText: string,
): FormatErrorInfo {
  if (!prefixText) return err;
  const prefixPos = offsetToLineCol(prefixText, prefixText.length);
  if (err.line <= 1) {
    return {
      line: prefixPos.line,
      column: prefixPos.column + err.column - 1,
      message: err.message,
    };
  }
  return {
    line: prefixPos.line + err.line - 1,
    column: err.column,
    message: err.message,
  };
}

function splitOuterWhitespace(text: string): {
  leadingWs: string;
  trimmed: string;
  trailingWs: string;
} {
  const leadMatch = text.match(/^\s*/);
  const leadingWs = leadMatch ? leadMatch[0] : "";
  const rest = text.slice(leadingWs.length);
  const trailMatch = rest.match(/\s*$/);
  const trailingWs = trailMatch ? trailMatch[0] : "";
  const trimmed = rest.slice(0, rest.length - trailingWs.length);
  return { leadingWs, trimmed, trailingWs };
}

function computeLineIndent(leadingWs: string, baseIndent: string): string {
  const lastNl = leadingWs.lastIndexOf("\n");
  if (lastNl >= 0) {
    const afterNl = leadingWs.slice(lastNl + 1);
    const wsMatch = afterNl.match(/^[ \t]*/);
    return wsMatch ? wsMatch[0] : "";
  }
  return `${baseIndent}${leadingWs}`;
}

function indentSubsequentLines(text: string, indent: string): string {
  if (!indent) return text;
  const lines = text.split("\n");
  if (lines.length <= 1) return text;
  return lines
    .map((line, idx) => (idx === 0 || line.length === 0 ? line : `${indent}${line}`))
    .join("\n");
}

export function looksLikeJsonSnippet(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

export function looksLikeXmlSnippet(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.startsWith("<?xml") ||
    (/^<[A-Za-z_][\w:.-]*[\s>]/.test(trimmed) &&
      (trimmed.endsWith("/>") || /<\/[A-Za-z_][\w:.-]*>$/.test(trimmed)))
  );
}

/**
 * Sniffs whether an arbitrary text snippet is valid standalone JSON or XML.
 */
export function sniffSnippetFormat(text: string): "json" | "xml" | null {
  if (text.length === 0 || text.length > 5 * 1024 * 1024) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const errors: ParseError[] = [];
    parseTree(trimmed, errors, { allowTrailingComma: false, disallowComments: true });
    if (errors.length === 0) {
      return "json";
    }
  }

  if (looksLikeXmlSnippet(trimmed)) {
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
 * F-FMT-10: Sniffs JSON or XML content for files with unknown / .txt / .log / no extension.
 */
export function sniffContentFormat(relPath: string, text: string): "json" | "xml" | null {
  if (text.length === 0 || text.length > 5 * 1024 * 1024) return null;
  const fileName = relPath.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  if (!SNIFFABLE_EXTENSIONS.has(ext)) return null;

  return sniffSnippetFormat(text);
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

function getPrettierPlugins(): PrettierPlugin[] {
  return [
    babelPlugin as unknown as PrettierPlugin,
    estreePlugin as unknown as PrettierPlugin,
    yamlPlugin as unknown as PrettierPlugin,
    markdownPlugin as unknown as PrettierPlugin,
    htmlPlugin as unknown as PrettierPlugin,
    postcssPlugin as unknown as PrettierPlugin,
    typescriptPlugin as unknown as PrettierPlugin,
    xmlPlugin as unknown as PrettierPlugin,
  ];
}

/**
 * Formats a standalone JSON, JSONC, or XML selection snippet in place while
 * preserving surrounding whitespace and base line indentation.
 */
export async function formatSelectionSnippet(params: {
  kind: "json" | "jsonc" | "xml";
  selectedText: string;
  tabSize?: number;
  baseIndent?: string;
}): Promise<FormatOutcome> {
  const { kind, selectedText, tabSize = 2, baseIndent = "" } = params;
  const { leadingWs, trimmed, trailingWs } = splitOuterWhitespace(selectedText);
  if (!trimmed) {
    return { ok: false };
  }

  const preErr = validateSyntax(kind, trimmed);
  if (preErr) {
    return { ok: false, error: shiftErrorPosition(preErr, leadingWs) };
  }

  const lineIndent = computeLineIndent(leadingWs, baseIndent);

  if (kind === "json") {
    try {
      const parsed = JSON.parse(trimmed);
      const pretty = JSON.stringify(parsed, null, tabSize);
      return {
        ok: true,
        formatted: `${leadingWs}${indentSubsequentLines(pretty, lineIndent)}${trailingWs}`,
      };
    } catch (err) {
      return {
        ok: false,
        error: shiftErrorPosition(extractPrettierError(err), leadingWs),
      };
    }
  }

  try {
    const opts: Record<string, unknown> = {
      parser: kind,
      plugins: getPrettierPlugins(),
      tabWidth: tabSize,
      printWidth: 100,
    };
    if (kind === "xml") {
      opts.xmlWhitespaceSensitivity = "ignore";
    }
    const raw = (await prettier.format(trimmed, opts)).replace(/\r?\n$/, "");
    return {
      ok: true,
      formatted: `${leadingWs}${indentSubsequentLines(raw, lineIndent)}${trailingWs}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: shiftErrorPosition(extractPrettierError(err), leadingWs),
    };
  }
}

/**
 * Minifies a standalone JSON or XML selection snippet in place while preserving
 * surrounding leading/trailing whitespace.
 */
export function minifySelectionSnippet(params: {
  kind: "json" | "xml";
  selectedText: string;
}): FormatOutcome {
  const { kind, selectedText } = params;
  const { leadingWs, trimmed, trailingWs } = splitOuterWhitespace(selectedText);
  if (!trimmed) {
    return { ok: false };
  }

  const preErr = validateSyntax(kind, trimmed);
  if (preErr) {
    return { ok: false, error: shiftErrorPosition(preErr, leadingWs) };
  }

  if (kind === "json") {
    try {
      const parsed = JSON.parse(trimmed);
      return {
        ok: true,
        formatted: `${leadingWs}${JSON.stringify(parsed)}${trailingWs}`,
      };
    } catch (err) {
      return {
        ok: false,
        error: shiftErrorPosition(extractPrettierError(err), leadingWs),
      };
    }
  }

  const compact = trimmed
    .replace(/>\s+</g, "><")
    .replace(/\r?\n/g, "")
    .trim();
  return {
    ok: true,
    formatted: `${leadingWs}${compact}${trailingWs}`,
  };
}

export async function formatDocument(params: {
  kind: FormatKind;
  text: string;
  tabSize?: number;
  selectionRange?: { start: number; end: number } | null;
}): Promise<FormatOutcome> {
  const { kind, text, tabSize = 2, selectionRange } = params;

  const hasValidRange = Boolean(
    selectionRange &&
      selectionRange.start >= 0 &&
      selectionRange.end > selectionRange.start &&
      selectionRange.end <= text.length,
  );

  // Support true in-place selection formatting for standalone JSON/JSONC/XML snippets
  if (hasValidRange && selectionRange && (kind === "json" || kind === "jsonc" || kind === "xml")) {
    const selectedText = text.slice(selectionRange.start, selectionRange.end);
    const lineStart = text.lastIndexOf("\n", Math.max(0, selectionRange.start - 1)) + 1;
    const beforeOnLine = text.slice(lineStart, selectionRange.start);
    const baseIndentMatch = beforeOnLine.match(/^[ \t]*/);
    const baseIndent = baseIndentMatch ? baseIndentMatch[0] : "";

    const snippetOutcome = await formatSelectionSnippet({
      kind,
      selectedText,
      tabSize,
      baseIndent,
    });
    if (snippetOutcome.ok && snippetOutcome.formatted !== undefined) {
      return {
        ok: true,
        formatted: `${text.slice(0, selectionRange.start)}${snippetOutcome.formatted}${text.slice(selectionRange.end)}`,
        usedFallbackFullDoc: false,
      };
    }
  }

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
        usedFallbackFullDoc: hasValidRange,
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
        usedFallbackFullDoc: hasValidRange,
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
    const opts: Record<string, unknown> = {
      parser: parserMap[kind],
      plugins: getPrettierPlugins(),
      tabWidth: tabSize,
      printWidth: 100,
    };

    if (kind === "xml") {
      opts.xmlWhitespaceSensitivity = "ignore";
    }

    let usedFallbackFullDoc = false;
    if (hasValidRange && selectionRange) {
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

export interface UrlTransformOutcome {
  ok: boolean;
  result?: string;
}

/**
 * Matches https://www.urlencoder.io/ behavior:
 * UTF-8 `encodeURIComponent` with CRLF/CR normalized to LF (`%0A`),
 * space -> `%20`, `+` -> `%2B`, and `! ' ( ) * ~ - _ .` kept unencoded.
 */
export function urlEncodeText(text: string): UrlTransformOutcome {
  try {
    const normalized = text.replace(/\r\n?/g, "\n");
    return { ok: true, result: encodeURIComponent(normalized) };
  } catch {
    return { ok: false };
  }
}

/**
 * Matches https://www.urldecoder.io/ behavior:
 * Strict UTF-8 `decodeURIComponent` (`+` stays literal `+`, `%20` -> space),
 * failing cleanly on malformed `%` or incomplete UTF-8 sequences.
 */
export function urlDecodeText(text: string): UrlTransformOutcome {
  try {
    return { ok: true, result: decodeURIComponent(text) };
  } catch {
    return { ok: false };
  }
}
