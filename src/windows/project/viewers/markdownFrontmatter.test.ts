import { describe, expect, it } from "vitest";
import { parseMarkdownFrontmatter } from "./markdownFrontmatter";

describe("parseMarkdownFrontmatter", () => {
  it("extracts standard YAML frontmatter and strips it from markdown body", () => {
    const input = [
      "---",
      "title: Google Antigravity 5小时与周额度双层配额机制",
      "domain: tech",
      "tags: [ai-distill, antigravity, ai-agent, rate-limit]",
      "status: active",
      "created: 2026-12-12",
      "updated: 2026-12-12",
      'source: "Antigravity 对话沉淀"',
      "summary: 双层配额机制解析。",
      "---",
      "",
      "# Google Antigravity 5小时与周额度双层配额机制",
      "",
      "正文内容",
    ].join("\n");

    const result = parseMarkdownFrontmatter(input);
    expect(result.entries).toEqual([
      { key: "title", value: "Google Antigravity 5小时与周额度双层配额机制" },
      { key: "domain", value: "tech" },
      { key: "tags", value: ["ai-distill", "antigravity", "ai-agent", "rate-limit"] },
      { key: "status", value: "active" },
      { key: "created", value: "2026-12-12" },
      { key: "updated", value: "2026-12-12" },
      { key: "source", value: "Antigravity 对话沉淀" },
      { key: "summary", value: "双层配额机制解析。" },
    ]);
    expect(result.body.trimStart()).toMatch(/^# Google Antigravity/);
  });

  it("supports CRLF line endings, UTF-8 BOM, and multi-line YAML lists", () => {
    const input = "\uFEFF---\r\ntitle: 测试文档\r\ntags:\r\n  - alpha\r\n  - 'beta'\r\n---\r\n# 标题\r\n";
    const result = parseMarkdownFrontmatter(input);
    expect(result.entries).toEqual([
      { key: "title", value: "测试文档" },
      { key: "tags", value: ["alpha", "beta"] },
    ]);
    expect(result.body).toBe("# 标题\r\n");
  });

  it("does not strip normal markdown horizontal rules containing prose", () => {
    const input = "---\n\nThis is normal paragraph text.\n\n---\n\n# Heading\n";
    const result = parseMarkdownFrontmatter(input);
    expect(result.entries).toBeNull();
    expect(result.body).toBe(input);
  });

  it("returns original text unchanged when there is no frontmatter", () => {
    const input = "# Hello World\n\nBody text.\n";
    const result = parseMarkdownFrontmatter(input);
    expect(result.entries).toBeNull();
    expect(result.body).toBe(input);
  });
});
