import { describe, expect, it } from "vitest";
import {
  extractUnhandledRejectionMessage,
  isBenignUnhandledRejection,
} from "./unhandledRejection";

describe("unhandledRejection filter", () => {
  it("ignores Monaco Canceled CancellationError and AbortError rejections", () => {
    const monacoErr = new Error("Canceled");
    monacoErr.name = "Canceled";
    expect(isBenignUnhandledRejection(monacoErr)).toBe(true);
    expect(extractUnhandledRejectionMessage(monacoErr)).toBeNull();

    expect(isBenignUnhandledRejection(new Error("Canceled"))).toBe(true);
    expect(isBenignUnhandledRejection("Canceled")).toBe(true);
    expect(isBenignUnhandledRejection({ type: "cancelation", msg: "operation is manually canceled" })).toBe(true);

    const abortErr = new Error("The operation was aborted.");
    abortErr.name = "AbortError";
    expect(isBenignUnhandledRejection(abortErr)).toBe(true);
    expect(extractUnhandledRejectionMessage(abortErr)).toBeNull();
  });

  it("ignores ResizeObserver messages", () => {
    expect(
      extractUnhandledRejectionMessage(
        new Error("ResizeObserver loop completed with undelivered notifications."),
      ),
    ).toBeNull();
  });

  it("preserves real error messages for user notification", () => {
    expect(extractUnhandledRejectionMessage(new Error("Disk full"))).toBe("Disk full");
    expect(extractUnhandledRejectionMessage("Unexpected IPC failure")).toBe(
      "Unexpected IPC failure",
    );
  });
});
