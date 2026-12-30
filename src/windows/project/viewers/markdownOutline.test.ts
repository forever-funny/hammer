import { beforeEach, describe, expect, it } from "vitest";
import MarkdownIt from "markdown-it";
import {
  clampOutlineWidth,
  countLeadingLineOffset,
  loadMarkdownOutlineOpen,
  loadMarkdownOutlineWidth,
  MD_OUTLINE_DEFAULT_WIDTH,
  MD_OUTLINE_OPEN_STORAGE_KEY,
  MD_OUTLINE_WIDTH_STORAGE_KEY,
  renderMarkdownWithOutline,
  saveMarkdownOutlineOpen,
  saveMarkdownOutlineWidth,
  slugifyHeading,
} from "./markdownOutline";
import { parseMarkdownFrontmatter } from "./markdownFrontmatter";

describe("markdownOutline", () => {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: true });

  beforeEach(() => {
    window.localStorage.clear();
  });

  it("extracts headings across levels while ignoring fenced code blocks", () => {
    const src = [
      "# 文档总览",
      "",
      "```bash",
      "# 这不是标题",
      "## 也不是标题",
      "```",
      "",
      "## 1. `app` 与 **核心实体** [说明](https://example.com)",
      "",
      "### 1.1 子章节",
      "",
      "#### 细节",
    ].join("\n");

    const { html, headings } = renderMarkdownWithOutline(md, src);
    expect(headings).toEqual([
      { id: "文档总览", level: 1, text: "文档总览", line: 1 },
      {
        id: "1-app-与-核心实体-说明",
        level: 2,
        text: "1. app 与 核心实体 说明",
        line: 8,
      },
      { id: "11-子章节", level: 3, text: "1.1 子章节", line: 10 },
      { id: "细节", level: 4, text: "细节", line: 12 },
    ]);

    expect(html).toContain('id="文档总览"');
    expect(html).toContain('data-heading-id="11-子章节"');
    expect(html).not.toContain('data-heading-id="这不是标题"');
  });

  it("deduplicates repeated heading slugs deterministically", () => {
    const src = "## 配置\n\n### 配置\n\n## 配置\n";
    const { headings } = renderMarkdownWithOutline(md, src);
    expect(headings.map((h) => h.id)).toEqual(["配置", "配置-1", "配置-2"]);
  });

  it("computes accurate source line numbers after stripping YAML frontmatter", () => {
    const full = [
      "---",
      "title: Demo",
      "tags: [a, b]",
      "---",
      "",
      "# 第一章",
      "",
      "## 第二章",
    ].join("\n");

    const { body } = parseMarkdownFrontmatter(full);
    const offset = countLeadingLineOffset(full, body);
    const { headings } = renderMarkdownWithOutline(md, body, offset);

    expect(offset).toBe(4);
    expect(headings).toEqual([
      { id: "第一章", level: 1, text: "第一章", line: 6 },
      { id: "第二章", level: 2, text: "第二章", line: 8 },
    ]);
  });

  it("handles empty headings and fallback slugification safely", () => {
    expect(slugifyHeading("!!!")).toBe("heading");
    expect(slugifyHeading("  Hello, World!  ")).toBe("hello-world");

    const { headings } = renderMarkdownWithOutline(md, "##   \n\n# 正常标题\n");
    expect(headings).toHaveLength(1);
    expect(headings[0].text).toBe("正常标题");
  });

  it("defaults outline to collapsed and remembers last toggled state and width", () => {
    expect(loadMarkdownOutlineOpen()).toBe(false);
    expect(loadMarkdownOutlineWidth()).toBe(MD_OUTLINE_DEFAULT_WIDTH);

    saveMarkdownOutlineOpen(true);
    expect(window.localStorage.getItem(MD_OUTLINE_OPEN_STORAGE_KEY)).toBe("true");
    expect(loadMarkdownOutlineOpen()).toBe(true);

    saveMarkdownOutlineOpen(false);
    expect(loadMarkdownOutlineOpen()).toBe(false);

    saveMarkdownOutlineWidth(280);
    expect(window.localStorage.getItem(MD_OUTLINE_WIDTH_STORAGE_KEY)).toBe("280");
    expect(loadMarkdownOutlineWidth()).toBe(280);

    expect(clampOutlineWidth(50)).toBe(160);
    expect(clampOutlineWidth(999)).toBe(420);
  });
});
