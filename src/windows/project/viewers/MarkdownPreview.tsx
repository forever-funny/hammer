import React, { useEffect, useMemo, useRef, useState } from "react";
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
}) => {
  const themeSetting = useAppConfigStore((s) => s.settings?.theme);
  const themeMode = normalizeTheme(themeSetting);
  const containerRef = useRef<HTMLDivElement>(null);
  const syncingRef = useRef(false);
  const [resolvedHtml, setResolvedHtml] = useState("");

  const { entries: frontmatterEntries, body: markdownBody } = useMemo(
    () => parseMarkdownFrontmatter(text),
    [text],
  );

  const rawSanitized = useMemo(() => {
    const html = mdRenderer.render(markdownBody);
    return DOMPurify.sanitize(html, {
      ADD_ATTR: ["data-mermaid", "target"],
    });
  }, [markdownBody]);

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
            el.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true } });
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
    });
  }, [scrollFraction]);

  return (
    <div
      ref={containerRef}
      className="hm-markdown-preview"
      onClick={(e) => {
        const anchor = (e.target as HTMLElement).closest("a");
        if (!anchor) return;
        const href = anchor.getAttribute("href");
        if (href && (href.startsWith("http://") || href.startsWith("https://"))) {
          e.preventDefault();
          void openUrl(href);
        }
      }}
      onScroll={(e) => {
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
  );
};
