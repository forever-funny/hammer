const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

function isEditableElement(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) {
    return !el.disabled;
  }
  if (el instanceof HTMLInputElement) {
    if (el.disabled) return false;
    return TEXT_INPUT_TYPES.has(el.type.toLowerCase());
  }
  if (el instanceof HTMLElement && el.isContentEditable) {
    return true;
  }
  let current: Element | null = el;
  while (current) {
    const attr = current.getAttribute("contenteditable");
    if (attr !== null) {
      const normalized = attr.toLowerCase();
      return normalized === "" || normalized === "true" || normalized === "plaintext-only";
    }
    current = current.parentElement;
  }
  return false;
}

/**
 * Allows the browser/WebView native context menu only on editable text controls
 * (for cut/copy/paste/select-all) so Chromium items like Save As, Print, and More Tools
 * do not appear elsewhere in the desktop UI.
 */
export function shouldAllowNativeContextMenu(target: EventTarget | null): boolean {
  if (!target) return false;
  let element: Element | null = null;
  if (target instanceof Element) {
    element = target;
  } else if (typeof Node !== "undefined" && target instanceof Node) {
    element = target.parentElement;
  }
  if (!element) return false;
  return isEditableElement(element);
}

/**
 * Installs a window-level bubble listener that suppresses WebView's default
 * context menu outside editable text controls. Custom React menus and Monaco
 * already call preventDefault() or stopPropagation() before reaching window.
 */
export function installNativeContextMenuGuard(): () => void {
  const onContextMenu = (ev: MouseEvent) => {
    if (ev.defaultPrevented) return;
    if (!shouldAllowNativeContextMenu(ev.target)) {
      ev.preventDefault();
    }
  };
  window.addEventListener("contextmenu", onContextMenu);
  return () => {
    window.removeEventListener("contextmenu", onContextMenu);
  };
}
