import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import hljs from "highlight.js";
import DOMPurify from "dompurify";
import mermaid from "mermaid";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, toAssetUrl } from "@/ipc/client";
import type { Scope } from "@/ipc/types";
import { normalizeTheme } from "@/theme/themeUtils";
import { useAppConfigStore } from "@/stores/appConfigStore";
import {
  parseMarkdownFrontmatter,
  type FrontmatterEntry,
} from "./markdownFrontmatter";
import {
  clampOutlineWidth,
  countLeadingLineOffset,
  loadMarkdownOutlineWidth,
  renderMarkdownWithOutline,
  saveMarkdownOutlineWidth,
  slugifyHeading,
  type MarkdownHeading,
} from "./markdownOutline";
import { sanitizeMermaidSvg } from "./mermaidSanitize";

function createMarkdownRenderer(): MarkdownIt {
  const md: MarkdownIt = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    highlight(str, lang) {
      if (lang === "mermaid") {
        const encoded = encodeURIComponent(str);
        return `<div class="mermaid-block" data-mermaid="${encoded}"></div>`;
      }
      if (lang && hljs.getLanguage(lang)) {
        try {
          return `<pre class="hljs"><code>${hljs.highlight(str, { language: lang, ignoreIllegals: true }).value}</code></pre>`;
        } catch {
          // fallback
        }
      }
      return `<pre class="hljs"><code>${md.utils.escapeHtml(str)}</code></pre>`;
    },
  });
  md.use(taskLists, { enabled: true });
  return md;
}

const mdRenderer = createMarkdownRenderer();

interface Props {
  scope: Scope;
  relPath: string;
  text: string;
  scrollFraction?: number;
  onScrollFractionChange?: (fraction: number) => void;
  outlineOpen?: boolean;
  onCloseOutline?: () => void;
  onSelectHeadingLine?: (line: number) => void;
}

function resolveRelativePath(baseFileRel: string, imgSrc: string): string {
  const dirParts = baseFileRel.replace(/\\/g, "/").split("/");
  dirParts.pop();
  const srcParts = imgSrc.replace(/\\/g, "/").split("/");
  for (const seg of srcParts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") dirParts.pop();
    else dirParts.push(seg);
  }
  return dirParts.join("/");
}

const FrontmatterBlock: React.FC<{ entries: FrontmatterEntry[] }> = ({ entries }) => (
  <details className="hm-md-frontmatter">
    <summary>
      <span>文档属性</span>
      <span className="hm-md-frontmatter-count">{entries.length}</span>
    </summary>
    <div className="hm-md-frontmatter-grid">
      {entries.map((entry, idx) => (
        <React.Fragment key={`${entry.key}-${idx}`}>
          <div className="hm-md-frontmatter-key">{entry.key}</div>
          <div className="hm-md-frontmatter-val">
            {Array.isArray(entry.value) ? (
              <div className="hm-md-frontmatter-tags">
                {entry.value.map((item, i) => (
                  <span key={`${item}-${i}`} className="hm-md-frontmatter-tag">
                    {item}
                  </span>
                ))}
              </div>
            ) : (
              entry.value
            )}
          </div>
        </React.Fragment>
      ))}
    </div>
  </details>
);

export const MarkdownPreview: React.FC<Props> = ({
  scope,
  relPath,
  text,
  scrollFraction,
  onScrollFractionChange,
  outlineOpen = false,
  onCloseOutline,
  onSelectHeadingLine,
}) => {
  const { t } = useTranslation();
  const themeSetting = useAppConfigStore((s) => s.settings?.theme);
  const themeMode = normalizeTheme(themeSetting);
  const containerRef = useRef<HTMLDivElement>(null);
  const outlineItemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const syncingRef = useRef(false);
  const clickLockUntilRef = useRef(0);
  const scrollSpyRafRef = useRef<number | null>(null);
  const [resolvedHtml, setResolvedHtml] = useState("");
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [outlineWidth, setOutlineWidth] = useState<number>(() =>
    loadMarkdownOutlineWidth(),
  );
  const [resizingOutline, setResizingOutline] = useState(false);

  const { entries: frontmatterEntries, body: markdownBody } = useMemo(
    () => parseMarkdownFrontmatter(text),
    [text],
  );

  const bodyLineOffset = useMemo(
    () => countLeadingLineOffset(text, markdownBody),
    [text, markdownBody],
  );

  const { rawSanitized, headings } = useMemo(() => {
    const { html, headings: extracted } = renderMarkdownWithOutline(
      mdRenderer,
      markdownBody,
      bodyLineOffset,
    );
    const sanitized = DOMPurify.sanitize(html, {
      ADD_ATTR: ["data-mermaid", "data-heading-id", "target"],
    });
    return { rawSanitized: sanitized, headings: extracted };
  }, [markdownBody, bodyLineOffset]);

  const minHeadingLevel = useMemo(() => {
    if (headings.length === 0) return 1;
    return headings.reduce((min, h) => Math.min(min, h.level), 6);
  }, [headings]);

  // Rewrite local relative image URLs to Tauri asset URLs safely
  useEffect(() => {
    let cancelled = false;
    const rewriteImages = async () => {
      const parser = new DOMParser();
      const doc = parser.parseFromString(rawSanitized, "text/html");
      const imgs = Array.from(doc.querySelectorAll("img"));
      for (const img of imgs) {
        const src = img.getAttribute("src");
        if (
          !src ||
          src.startsWith("http://") ||
          src.startsWith("https://") ||
          src.startsWith("data:") ||
          src.startsWith("asset:")
        ) {
          continue;
        }
        try {
          const decoded = decodeURIComponent(src);
          const targetRel =
            "file" in scope
              ? decoded.replace(/^\.\//, "")
              : resolveRelativePath(relPath, decoded);
          const abs = await api.fsAbsPath(scope, targetRel);
          img.setAttribute("src", toAssetUrl(abs));
        } catch {
          // leave broken src untouched
        }
      }
      if (!cancelled) {
        setResolvedHtml(doc.body.innerHTML);
      }
    };
    void rewriteImages();
    return () => {
      cancelled = true;
    };
  }, [rawSanitized, relPath, scope]);

  // Render Mermaid blocks matching active Light/Dark theme
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block[data-mermaid]"));
    if (blocks.length === 0) return;

    mermaid.initialize({
      startOnLoad: false,
      theme: themeMode === "dark" ? "dark" : "default",
      securityLevel: "strict",
    });

    let cancelled = false;
    const renderAll = async () => {
      for (let i = 0; i < blocks.length; i++) {
        if (cancelled) return;
        const el = blocks[i];
        const code = decodeURIComponent(el.dataset.mermaid ?? "");
        const id = `mmd-${themeMode}-${Date.now()}-${i}`;
        try {
          const { svg } = await mermaid.render(id, code);
          if (!cancelled) {
            el.innerHTML = sanitizeMermaidSvg(svg);
          }
        } catch (err) {
          if (!cancelled) {
            el.textContent = `Mermaid 渲染失败: ${String(err)}`;
          }
        }
      }
    };
    void renderAll();
    return () => {
      cancelled = true;
    };
  }, [resolvedHtml, themeMode]);

  const updateActiveHeadingFromScroll = useCallback(() => {
    if (Date.now() < clickLockUntilRef.current) return;
    const container = containerRef.current;
    if (!container) return;
    const headingEls = Array.from(
      container.querySelectorAll<HTMLElement>("[data-heading-id]"),
    );
    if (headingEls.length === 0) {
      setActiveHeadingId(null);
      return;
    }

    const containerTop = container.getBoundingClientRect().top;
    let currentId = headingEls[0].dataset.headingId ?? null;
    for (const el of headingEls) {
      const offsetTop = el.getBoundingClientRect().top - containerTop;
      if (offsetTop <= 32) {
        currentId = el.dataset.headingId ?? currentId;
      } else {
        break;
      }
    }
    setActiveHeadingId(currentId);
  }, []);

  // Re-sync active heading whenever content or outline visibility changes
  useEffect(() => {
    if (headings.length === 0) {
      setActiveHeadingId(null);
      return;
    }
    if (!outlineOpen) return;
    updateActiveHeadingFromScroll();
  }, [headings, resolvedHtml, outlineOpen, updateActiveHeadingFromScroll]);

  // Keep the active outline item visible inside long outline lists
  useEffect(() => {
    if (!outlineOpen || !activeHeadingId) return;
    const btn = outlineItemRefs.current.get(activeHeadingId);
    btn?.scrollIntoView?.({ block: "nearest" });
  }, [activeHeadingId, outlineOpen]);

  useEffect(() => {
    return () => {
      if (scrollSpyRafRef.current !== null) {
        cancelAnimationFrame(scrollSpyRafRef.current);
      }
    };
  }, []);

  const scrollToHeadingById = useCallback(
    (headingId: string, line?: number) => {
      const container = containerRef.current;
      if (!container) return false;

      const headingEls = Array.from(
        container.querySelectorAll<HTMLElement>("[data-heading-id]"),
      );
      const target = headingEls.find((el) => el.dataset.headingId === headingId);
      if (!target) return false;

      const top = Math.max(
        0,
        container.scrollTop +
          (target.getBoundingClientRect().top -
            container.getBoundingClientRect().top) -
          14,
      );
      clickLockUntilRef.current = Date.now() + 450;
      setActiveHeadingId(headingId);
      if (typeof container.scrollTo === "function") {
        container.scrollTo({ top, behavior: "smooth" });
      } else {
        container.scrollTop = top;
      }
      if (line !== undefined) {
        onSelectHeadingLine?.(line);
      }
      return true;
    },
    [onSelectHeadingLine],
  );

  const handleOutlineClick = useCallback(
    (heading: MarkdownHeading) => {
      scrollToHeadingById(heading.id, heading.line);
    },
    [scrollToHeadingById],
  );

  const handleStartResizeOutline = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = outlineWidth;
      let latestWidth = startWidth;
      setResizingOutline(true);

      const onMove = (moveEvent: MouseEvent) => {
        latestWidth = clampOutlineWidth(startWidth + (moveEvent.clientX - startX));
        setOutlineWidth(latestWidth);
      };

      const onUp = () => {
        setResizingOutline(false);
        saveMarkdownOutlineWidth(latestWidth);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [outlineWidth],
  );

  // Sync scroll from source editor
  useEffect(() => {
    const el = containerRef.current;
    if (!el || scrollFraction === undefined) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) return;
    syncingRef.current = true;
    el.scrollTop = maxScroll * scrollFraction;
    requestAnimationFrame(() => {
      syncingRef.current = false;
      if (outlineOpen) updateActiveHeadingFromScroll();
    });
  }, [scrollFraction, outlineOpen, updateActiveHeadingFromScroll]);

  return (
    <div className="hm-markdown-container">
      {outlineOpen && (
        <aside
          data-testid="md-outline-panel"
          className="hm-md-outline"
          style={{ width: outlineWidth }}
          aria-label={t("editor.mdOutlineTitle")}
        >
          <div className="hm-md-outline-header">
            <span className="hm-md-outline-title">
              <span>{t("editor.mdOutlineTitle")}</span>
              {headings.length > 0 && (
                <span className="hm-md-outline-count">{headings.length}</span>
              )}
            </span>
            {onCloseOutline && (
              <button
                type="button"
                data-testid="md-outline-close"
                className="hm-icon-btn"
                style={{ width: 22, height: 22 }}
                title={t("editor.mdOutlineClose")}
                aria-label={t("editor.mdOutlineClose")}
                onClick={onCloseOutline}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <nav className="hm-md-outline-list">
            {headings.length === 0 ? (
              <div className="hm-md-outline-empty" data-testid="md-outline-empty">
                {t("editor.mdOutlineEmpty")}
              </div>
            ) : (
              headings.map((h) => {
                const isActive = h.id === activeHeadingId;
                const indent = 10 + Math.max(0, h.level - minHeadingLevel) * 14;
                return (
                  <button
                    key={h.id}
                    ref={(el) => {
                      if (el) outlineItemRefs.current.set(h.id, el);
                      else outlineItemRefs.current.delete(h.id);
                    }}
                    type="button"
                    data-testid={`md-outline-item-${h.id}`}
                    data-active={isActive ? "true" : "false"}
                    data-level={h.level}
                    className={`hm-md-outline-item${isActive ? " active" : ""}`}
                    style={{ paddingLeft: indent }}
                    title={h.text}
                    onClick={() => handleOutlineClick(h)}
                  >
                    {h.text}
                  </button>
                );
              })
            )}
          </nav>

          <div
            data-testid="md-outline-resizer"
            className={`hm-md-outline-resizer${resizingOutline ? " dragging" : ""}`}
            onMouseDown={handleStartResizeOutline}
          />
        </aside>
      )}

      <div
        ref={containerRef}
        className="hm-markdown-preview"
        onClick={(e) => {
          const anchor = (e.target as HTMLElement).closest("a");
          if (!anchor) return;
          const href = anchor.getAttribute("href");
          if (!href) return;
          if (href.startsWith("#")) {
            e.preventDefault();
            const rawHash = href.slice(1);
            let decoded = rawHash;
            try {
              decoded = decodeURIComponent(rawHash);
            } catch {
              // keep raw hash
            }
            const matched =
              headings.find((h) => h.id === decoded) ??
              headings.find((h) => h.id === slugifyHeading(decoded));
            if (matched) {
              scrollToHeadingById(matched.id, matched.line);
            }
            return;
          }
          if (href.startsWith("http://") || href.startsWith("https://")) {
            e.preventDefault();
            void openUrl(href);
          }
        }}
        onScroll={(e) => {
          if (outlineOpen && scrollSpyRafRef.current === null) {
            scrollSpyRafRef.current = requestAnimationFrame(() => {
              scrollSpyRafRef.current = null;
              updateActiveHeadingFromScroll();
            });
          }
          if (syncingRef.current || !onScrollFractionChange) return;
          const el = e.currentTarget;
          const max = el.scrollHeight - el.clientHeight;
          if (max > 0) {
            onScrollFractionChange(el.scrollTop / max);
          }
        }}
      >
        {frontmatterEntries && <FrontmatterBlock entries={frontmatterEntries} />}
        <div
          className="hm-markdown-body"
          dangerouslySetInnerHTML={{ __html: resolvedHtml }}
        />
      </div>
    </div>
  );
};
