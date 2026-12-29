import { describe, expect, it } from "vitest";
import {
  detectUnformatted,
  formatDocument,
  formatSelectionSnippet,
  minifyDocument,
  minifySelectionSnippet,
  sniffContentFormat,
  sniffSnippetFormat,
  urlDecodeText,
  urlEncodeText,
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

  it("sniffs, formats, and minifies a selected JSON snippet inside a multi-packet plain text file", async () => {
    const packet1 = '{"v":"2.7.7","id":1}';
    const packet2 = '{"v":"2.7.7","id":2,"items":["a","b"]}';
    const docText = `${packet1}\n\n${packet2}\n`;

    // Whole file is not a single JSON document
    expect(sniffContentFormat("packets.txt", docText)).toBeNull();
    // Selected packet is valid JSON
    expect(sniffSnippetFormat(packet2)).toBe("json");

    const fmtRes = await formatSelectionSnippet({
      kind: "json",
      selectedText: packet2,
      tabSize: 2,
    });
    expect(fmtRes.ok).toBe(true);
    expect(fmtRes.formatted).toBe('{\n  "v": "2.7.7",\n  "id": 2,\n  "items": [\n    "a",\n    "b"\n  ]\n}');

    const minRes = minifySelectionSnippet({
      kind: "json",
      selectedText: `${fmtRes.formatted}\n`,
    });
    expect(minRes.ok).toBe(true);
    expect(minRes.formatted).toBe(`${packet2}\n`);
  });

  it("formats a standalone JSON selection in place via formatDocument without rewriting surrounding lines", async () => {
    const docText = '{"first":1}\n\n  {"second":[1,2]}\n';
    const start = docText.indexOf('{"second"');
    const end = start + '{"second":[1,2]}'.length;

    const res = await formatDocument({
      kind: "json",
      text: docText,
      tabSize: 2,
      selectionRange: { start, end },
    });
    expect(res.ok).toBe(true);
    expect(res.usedFallbackFullDoc).toBe(false);
    expect(res.formatted).toContain('{"first":1}\n\n  {\n    "second": [\n      1,\n      2\n    ]\n  }\n');
  });

  it("matches urlencoder.io and urldecoder.io rules (UTF-8 encodeURIComponent/decodeURIComponent)", () => {
    const enc = urlEncodeText("a b+c/d?e=f&g=你好!*'()~-_.\r\nline2");
    expect(enc).toEqual({
      ok: true,
      result: "a%20b%2Bc%2Fd%3Fe%3Df%26g%3D%E4%BD%A0%E5%A5%BD!*'()~-_.%0Aline2",
    });

    const dec = urlDecodeText("a+b%20c%2Bd%2F%E4%BD%A0%E5%A5%BD");
    expect(dec).toEqual({
      ok: true,
      result: "a+b c+d/你好",
    });

    // Malformed percent sequence or truncated UTF-8 fails cleanly
    expect(urlDecodeText("100%20ok%2Gtest%")).toEqual({ ok: false });
    expect(urlDecodeText("abc%E4%BD")).toEqual({ ok: false });
  });
});
