import { describe, expect, it } from "vitest";
import { findDuplicateCombos, GIT_ONLY_COMMANDS, matchKeyEvent } from "./registry";

describe("IDEA keymap registry", () => {
  it("has zero duplicate shortcut bindings", () => {
    expect(findDuplicateCombos()).toEqual([]);
  });

  it("matches M2/M3/M4 shortcuts including Ctrl+E and Alt+Backquote", () => {
    const eRecent = new KeyboardEvent("keydown", { key: "e", ctrlKey: true });
    expect(matchKeyEvent(eRecent)).toBe("recentFiles");

    const eVcs = new KeyboardEvent("keydown", { key: "`", altKey: true });
    expect(matchKeyEvent(eVcs)).toBe("vcsPopup");
    expect(GIT_ONLY_COMMANDS.has("vcsPopup")).toBe(true);
    expect(GIT_ONLY_COMMANDS.has("recentFiles")).toBe(false);
  });
});
