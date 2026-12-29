/**
 * Identifies benign cancellation rejections (primarily Monaco Editor's internal
 * `CancellationError("Canceled")` thrown by `Delayer` / cancelable worker tasks
 * when switching models, blurring the editor, or disposing widgets) as well as
 * noisy `ResizeObserver` notifications so they do not surface as unhandled error toasts.
 */
export function isBenignUnhandledRejection(reason: unknown): boolean {
  if (!reason) return false;
  if (reason instanceof Error) {
    if (
      reason.name === "Canceled" ||
      reason.message === "Canceled" ||
      reason.name === "AbortError"
    ) {
      return true;
    }
    return reason.message.includes("ResizeObserver");
  }
  if (typeof reason === "string") {
    return reason === "Canceled" || reason.includes("ResizeObserver");
  }
  if (typeof reason === "object") {
    const rec = reason as { name?: unknown; message?: unknown; type?: unknown };
    if (
      rec.name === "Canceled" ||
      rec.message === "Canceled" ||
      rec.name === "AbortError" ||
      rec.type === "cancelation"
    ) {
      return true;
    }
    if (typeof rec.message === "string" && rec.message.includes("ResizeObserver")) {
      return true;
    }
  }
  return false;
}

export function extractUnhandledRejectionMessage(reason: unknown): string | null {
  if (isBenignUnhandledRejection(reason)) {
    return null;
  }
  if (reason instanceof Error) {
    return reason.message || reason.name || null;
  }
  if (typeof reason === "string") {
    return reason || null;
  }
  return null;
}
