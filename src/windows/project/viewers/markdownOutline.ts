import type MarkdownIt from "markdown-it";

export interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
  /** 1-based source line number in the full document (including frontmatter) */
  line: number;
}

export interface RenderedMarkdownWithOutline {
  html: string;
  headings: MarkdownHeading[];
}

export const MD_OUTLINE_OPEN_STORAGE_KEY = "hammer.markdownOutlineOpen";
export const MD_OUTLINE_WIDTH_STORAGE_KEY = "hammer.markdownOutlineWidth";
export const MD_OUTLINE_DEFAULT_WIDTH = 236;
export const MD_OUTLINE_MIN_WIDTH = 160;
export const MD_OUTLINE_MAX_WIDTH = 420;

export function clampOutlineWidth(width: number): number {
  if (!Number.isFinite(width)) return MD_OUTLINE_DEFAULT_WIDTH;
  return Math.min(MD_OUTLINE_MAX_WIDTH, Math.max(MD_OUTLINE_MIN_WIDTH, Math.round(width)));
}

export function loadMarkdownOutlineOpen(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(MD_OUTLINE_OPEN_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveMarkdownOutlineOpen(open: boolean): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(MD_OUTLINE_OPEN_STORAGE_KEY, open ? "true" : "false");
  } catch {
    // ignore storage errors
  }
}

export function loadMarkdownOutlineWidth(): number {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return MD_OUTLINE_DEFAULT_WIDTH;
    }
    const raw = window.localStorage.getItem(MD_OUTLINE_WIDTH_STORAGE_KEY);
    if (!raw) return MD_OUTLINE_DEFAULT_WIDTH;
    return clampOutlineWidth(Number(raw));
  } catch {
    return MD_OUTLINE_DEFAULT_WIDTH;
  }
}

export function saveMarkdownOutlineWidth(width: number): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(
      MD_OUTLINE_WIDTH_STORAGE_KEY,
      String(clampOutlineWidth(width)),
    );
  } catch {
    // ignore storage errors
  }
}

export function countLeadingLineOffset(fullText: string, body: string): number {
  if (fullText === body) return 0;
  const prefixLen = Math.max(0, fullText.length - body.length);
  if (prefixLen === 0) return 0;
  let count = 0;
  for (let i = 0; i < prefixLen; i++) {
    if (fullText.charCodeAt(i) === 10) count++;
  }
  return count;
}

export function slugifyHeading(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "heading";
}

interface InlineTokenLike {
  type: string;
  content: string;
  children?: InlineTokenLike[] | null;
}

function extractInlineText(tokens: InlineTokenLike[] | null | undefined): string {
  if (!tokens || tokens.length === 0) return "";
  let out = "";
  for (const tok of tokens) {
    if (tok.type === "text" || tok.type === "code_inline") {
      out += tok.content;
    } else if (tok.type === "softbreak" || tok.type === "hardbreak") {
      out += " ";
    } else if (tok.type === "image") {
      out += tok.children ? extractInlineText(tok.children) : tok.content;
    } else if (tok.children && tok.children.length > 0) {
      out += extractInlineText(tok.children);
    }
  }
  return out;
}

/**
 * Parses and renders Markdown with markdown-it while attaching deterministic
 * unique heading IDs (`id` + `data-heading-id`) and extracting the outline tree.
 */
export function renderMarkdownWithOutline(
  md: MarkdownIt,
  markdownBody: string,
  lineOffset = 0,
): RenderedMarkdownWithOutline {
  const env: Record<string, unknown> = {};
  const tokens = md.parse(markdownBody, env);
  const headings: MarkdownHeading[] = [];
  const usedCounts = new Map<string, number>();

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== "heading_open") continue;

    const level = Number(token.tag.slice(1));
    if (!Number.isInteger(level) || level < 1 || level > 6) continue;

    const inlineToken = tokens[i + 1];
    const rawText =
      inlineToken && inlineToken.type === "inline"
        ? extractInlineText(inlineToken.children) || inlineToken.content
        : "";
    const text = rawText.replace(/\s+/g, " ").trim();
    if (!text) continue;

    const baseSlug = slugifyHeading(text);
    const seen = usedCounts.get(baseSlug) ?? 0;
    usedCounts.set(baseSlug, seen + 1);
    const id = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;

    token.attrSet("id", id);
    token.attrSet("data-heading-id", id);

    const line = (token.map ? token.map[0] + 1 : 1) + lineOffset;
    headings.push({ id, level, text, line });
  }

  const html = md.renderer.render(tokens, md.options, env);
  return { html, headings };
}
