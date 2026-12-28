import { describe, expect, it } from "vitest";
import { detectLanguageByPath, isMarkdownPath } from "./detect";
import { findDuplicateCombos } from "@/keymap/registry";

describe("language detection & keymap integrity", () => {
  it("detects common developer file formats accurately", () => {
    expect(detectLanguageByPath("Cargo.toml").formatKind).toBe("toml");
    expect(detectLanguageByPath("pom.xml").formatKind).toBe("xml");
    expect(detectLanguageByPath("application.properties").id).toBe("properties");
    expect(detectLanguageByPath("tsconfig.json").formatKind).toBe("jsonc");
    expect(detectLanguageByPath("config/app.yaml").formatKind).toBe("yaml");
    expect(detectLanguageByPath("Dockerfile").id).toBe("dockerfile");
    expect(isMarkdownPath("docs/README.md")).toBe(true);
  });

  it("has no duplicate shortcuts in IDEA keymap", () => {
    expect(findDuplicateCombos()).toEqual([]);
  });
});
