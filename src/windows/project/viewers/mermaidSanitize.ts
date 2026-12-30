import DOMPurify from "dompurify";

/**
 * Sanitizes Mermaid-rendered SVG while preserving `<foreignObject>` HTML labels.
 * Mermaid v11 renders node, subgraph, and edge labels inside `<foreignObject>`
 * by default (`htmlLabels: true`); without `HTML_INTEGRATION_POINTS`, DOMPurify
 * strips `<foreignObject>` and its children, leaving diagram boxes empty.
 */
export function sanitizeMermaidSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ["foreignObject"],
    ADD_ATTR: ["dominant-baseline"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
  });
}
