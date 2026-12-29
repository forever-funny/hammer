import { beforeEach, describe, expect, it, vi } from "vitest";

const { openUrlMock, registerLinkOpenerMock } = vi.hoisted(() => ({
  openUrlMock: vi.fn().mockResolvedValue(undefined),
  registerLinkOpenerMock: vi.fn(() => ({ dispose: vi.fn() })),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: openUrlMock,
}));

vi.mock("monaco-editor", () => ({
  editor: {
    registerLinkOpener: registerLinkOpenerMock,
  },
}));

import {
  openMonacoExternalLink,
  registerMonacoLinkOpener,
} from "./monacoLinkOpener";

function makeUri(scheme: string, unencoded: string, encoded = unencoded) {
  return {
    scheme,
    toString(skipEncoding?: boolean) {
      return skipEncoding ? unencoded : encoded;
    },
  };
}

describe("monacoLinkOpener", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens http and https links via Tauri opener and preserves query strings", async () => {
    const httpsHandled = await openMonacoExternalLink(
      makeUri(
        "https",
        "https://example.com/path?a=1&b=2#frag",
        "https://example.com/path?a%3D1%26b%3D2#frag",
      ),
    );
    expect(httpsHandled).toBe(true);
    expect(openUrlMock).toHaveBeenCalledWith(
      "https://example.com/path?a=1&b=2#frag",
    );

    const httpHandled = await openMonacoExternalLink(
      makeUri("HTTP", "http://127.0.0.1:8080/chat"),
    );
    expect(httpHandled).toBe(true);
    expect(openUrlMock).toHaveBeenCalledWith("http://127.0.0.1:8080/chat");
  });

  it("percent-encodes non-ASCII URLs before passing to openUrl", async () => {
    const handled = await openMonacoExternalLink(
      makeUri("https", "https://example.com/文档?q=测试"),
    );
    expect(handled).toBe(true);
    expect(openUrlMock).toHaveBeenCalledWith(
      "https://example.com/%E6%96%87%E6%A1%A3?q=%E6%B5%8B%E8%AF%95",
    );
  });

  it("ignores non-http(s) schemes and returns false", async () => {
    expect(
      await openMonacoExternalLink(makeUri("file", "file:///C:/demo/test.txt")),
    ).toBe(false);
    expect(
      await openMonacoExternalLink(makeUri("javascript", "javascript:alert(1)")),
    ).toBe(false);
    expect(
      await openMonacoExternalLink(makeUri("command", "command:editor.action")),
    ).toBe(false);
    expect(openUrlMock).not.toHaveBeenCalled();
  });

  it("catches opener errors without falling back to window.open", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    openUrlMock.mockRejectedValueOnce(new Error("failed"));

    const handled = await openMonacoExternalLink(
      makeUri("https", "https://example.com"),
    );

    expect(handled).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("registers the link opener with Monaco", () => {
    registerMonacoLinkOpener();

    expect(registerLinkOpenerMock).toHaveBeenCalledTimes(1);
    expect(registerLinkOpenerMock).toHaveBeenCalledWith({
      open: openMonacoExternalLink,
    });
  });
});
