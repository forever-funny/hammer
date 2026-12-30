import { describe, expect, it } from "vitest";
import { sanitizeMermaidSvg } from "./mermaidSanitize";

describe("sanitizeMermaidSvg", () => {
  it("preserves foreignObject HTML labels inside Mermaid flowchart SVGs", () => {
    const svg = [
      '<svg id="mmd-1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120">',
      "  <style>#mmd-1 .node rect { fill: #ECECFF; }</style>",
      '  <g class="node">',
      '    <rect width="120" height="44"></rect>',
      '    <g class="label">',
      '      <foreignObject width="100" height="24">',
      '        <div xmlns="http://www.w3.org/1999/xhtml" style="display: table-cell; white-space: nowrap;">',
      '          <span class="nodeLabel"><p>节点 A<br/>第二行</p></span>',
      "        </div>",
      "      </foreignObject>",
      "    </g>",
      "  </g>",
      '  <text dominant-baseline="central">SVG 标签</text>',
      "</svg>",
    ].join("\n");

    const sanitized = sanitizeMermaidSvg(svg);

    expect(sanitized).toContain("<foreignObject");
    expect(sanitized).toContain("节点 A");
    expect(sanitized).toContain("第二行");
    expect(sanitized).toContain('dominant-baseline="central"');
    expect(sanitized).toContain("SVG 标签");
  });

  it("strips XSS payloads inside foreignObject and SVG elements", () => {
    const dirtySvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">',
      '  <g class="label">',
      '    <foreignObject width="100" height="40">',
      '      <div xmlns="http://www.w3.org/1999/xhtml">',
      '        <span class="nodeLabel" onclick="alert(2)">安全文本</span>',
      "        <script>alert(3)</script>",
      '        <img src="x" onerror="alert(4)" />',
      '        <a href="javascript:alert(5)">链接</a>',
      "      </div>",
      "    </foreignObject>",
      "  </g>",
      "</svg>",
    ].join("\n");

    const sanitized = sanitizeMermaidSvg(dirtySvg);

    expect(sanitized).toContain("安全文本");
    expect(sanitized).not.toContain("<script");
    expect(sanitized).not.toContain("onload");
    expect(sanitized).not.toContain("onclick");
    expect(sanitized).not.toContain("onerror");
    expect(sanitized).not.toContain("javascript:");
  });
});
