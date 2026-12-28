import { afterEach, describe, expect, it } from "vitest";
import {
  installNativeContextMenuGuard,
  shouldAllowNativeContextMenu,
} from "./nativeContextMenu";

describe("nativeContextMenu", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("blocks native context menu on non-editable UI elements", () => {
    const div = document.createElement("div");
    const button = document.createElement("button");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const range = document.createElement("input");
    range.type = "range";
    document.body.append(div, button, checkbox, range);

    expect(shouldAllowNativeContextMenu(null)).toBe(false);
    expect(shouldAllowNativeContextMenu(div)).toBe(false);
    expect(shouldAllowNativeContextMenu(button)).toBe(false);
    expect(shouldAllowNativeContextMenu(checkbox)).toBe(false);
    expect(shouldAllowNativeContextMenu(range)).toBe(false);
  });

  it("allows native context menu on enabled text inputs and textareas", () => {
    const textInput = document.createElement("input");
    textInput.type = "text";
    const defaultInput = document.createElement("input");
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    const readOnlyInput = document.createElement("input");
    readOnlyInput.readOnly = true;
    const disabledInput = document.createElement("input");
    disabledInput.disabled = true;
    const textarea = document.createElement("textarea");
    const disabledTextarea = document.createElement("textarea");
    disabledTextarea.disabled = true;
    document.body.append(
      textInput,
      defaultInput,
      searchInput,
      readOnlyInput,
      disabledInput,
      textarea,
      disabledTextarea,
    );

    expect(shouldAllowNativeContextMenu(textInput)).toBe(true);
    expect(shouldAllowNativeContextMenu(defaultInput)).toBe(true);
    expect(shouldAllowNativeContextMenu(searchInput)).toBe(true);
    expect(shouldAllowNativeContextMenu(readOnlyInput)).toBe(true);
    expect(shouldAllowNativeContextMenu(disabledInput)).toBe(false);
    expect(shouldAllowNativeContextMenu(textarea)).toBe(true);
    expect(shouldAllowNativeContextMenu(disabledTextarea)).toBe(false);
  });

  it("respects contenteditable ancestry including text nodes", () => {
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const innerSpan = document.createElement("span");
    const textNode = document.createTextNode("hello");
    innerSpan.appendChild(textNode);
    const nonEditable = document.createElement("div");
    nonEditable.setAttribute("contenteditable", "false");
    const blockedSpan = document.createElement("span");
    nonEditable.appendChild(blockedSpan);
    editable.append(innerSpan, nonEditable);
    document.body.appendChild(editable);

    expect(shouldAllowNativeContextMenu(editable)).toBe(true);
    expect(shouldAllowNativeContextMenu(innerSpan)).toBe(true);
    expect(shouldAllowNativeContextMenu(textNode)).toBe(true);
    expect(shouldAllowNativeContextMenu(blockedSpan)).toBe(false);
  });

  it("prevents default on contextmenu for non-editable targets and leaves editable ones alone", () => {
    const dispose = installNativeContextMenuGuard();
    try {
      const div = document.createElement("div");
      const input = document.createElement("input");
      document.body.append(div, input);

      const divEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      div.dispatchEvent(divEvent);
      expect(divEvent.defaultPrevented).toBe(true);

      const inputEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      input.dispatchEvent(inputEvent);
      expect(inputEvent.defaultPrevented).toBe(false);
    } finally {
      dispose();
    }
  });
});
