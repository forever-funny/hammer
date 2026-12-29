import * as monaco from "monaco-editor";
import { openUrl } from "@tauri-apps/plugin-opener";

const ALLOWED_EXTERNAL_LINK_SCHEMES = new Set(["http", "https"]);

export async function openMonacoExternalLink(
  resource: Pick<monaco.Uri, "scheme" | "toString">,
): Promise<boolean> {
  const scheme = resource.scheme.toLowerCase();
  if (!ALLOWED_EXTERNAL_LINK_SCHEMES.has(scheme)) {
    return false;
  }
  try {
    const href = encodeURI(resource.toString(true));
    await openUrl(href);
  } catch (err) {
    console.warn("[hammer] Failed to open editor link:", err);
  }
  return true;
}

export function registerMonacoLinkOpener(): monaco.IDisposable {
  return monaco.editor.registerLinkOpener({
    open: openMonacoExternalLink,
  });
}
