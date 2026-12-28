import { describe, expect, it } from "vitest";
import {
  detectUnformatted,
  formatDocument,
  minifyDocument,
  sniffContentFormat,
  validateSyntax,
} from "./index";

describe("formatting, sniffing & unformatted detection (F-FMT-01..10)", () => {
  it("sniffs valid JSON and XML in .txt/.log/extensionless files", () => {
    expect(sniffContentFormat("response.txt", '{"ok":true,"items":[1,2]}')).toBe("json");
    expect(sniffContentFormat("payload", "<root><item>1</item></root>")).toBe("xml");
    expect(sniffContentFormat("notes.txt", "just plain text")).toBeNull();
    expect(sniffContentFormat("main.rs", '{"not_sniffed": true}')).toBeNull();
  });

  it("detects minified single-line JSON/XML but ignores YAML/TOML", () => {
    const bigOneLineJson = JSON.stringify({
      items: Array.from({ length: 40 }, (_, i) => ({ id: i, name: `item-${i}` })),
    });
    expect(detectUnformatted("json", bigOneLineJson)).toBe(true);
    expect(detectUnformatted("yaml", bigOneLineJson)).toBe(false);
    expect(detectUnformatted("json", '{\n  "a": 1,\n  "b": 2\n}')).toBe(false);
  });

  it("validates JSON syntax and reports line/col without modifying content", () => {
    const err = validateSyntax("json", '{\n  "a": 1,\n  "b": \n}');
    expect(err).not.toBeNull();
    expect(err?.line).toBeGreaterThanOrEqual(3);
  });

  it("formats JSON, preserves YAML comments, and formats XML", async () => {
    const jsonRes = await formatDocument({ kind: "json", text: '{"b":1,"a":[2,3]}', tabSize: 2 });
    expect(jsonRes.ok).toBe(true);
    expect(jsonRes.formatted).toContain('\n  "b": 1');

    const yamlInput = "# keep comment\nserver:\n  port:   8080\n";
    const yamlRes = await formatDocument({ kind: "yaml", text: yamlInput, tabSize: 2 });
    expect(yamlRes.ok).toBe(true);
    expect(yamlRes.formatted).toContain("# keep comment");
    expect(yamlRes.formatted).toContain("port: 8080");

    const xmlInput = "<!-- comment --><root><child>hello</child></root>";
    const xmlRes = await formatDocument({ kind: "xml", text: xmlInput, tabSize: 2 });
    expect(xmlRes.ok).toBe(true);
    expect(xmlRes.formatted).toContain("<!-- comment -->");
    expect(xmlRes.formatted).toContain("\n  <child>");
  });

  it("minifies JSON into a single line", () => {
    const res = minifyDocument("json", '{\n  "x": 1,\n  "y": [2, 3]\n}');
    expect(res.ok).toBe(true);
    expect(res.formatted).toBe('{"x":1,"y":[2,3]}');
  });
});
