/**
 * Copies text to the clipboard.
 * Tries the modern Navigator Clipboard API first (available in secure contexts).
 * Falls back to document.execCommand('copy') via a temporary off-screen textarea
 * when navigator.clipboard is unavailable (e.g. non-secure HTTP contexts, LAN IPs) or fails.
 *
 * @param text The text to copy
 * @returns Promise<boolean> true if copying succeeded, false otherwise
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  const content = text === null || text === undefined ? "" : String(text);

  // 1. Try modern navigator.clipboard API if available
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch {
      // Failed (e.g. NotAllowedError, not focused, or permissions issue); fallback below
    }
  }

  // 2. Fallback to document.execCommand('copy')
  if (typeof document !== "undefined") {
    try {
      const textArea = document.createElement("textarea");
      textArea.value = content;

      // Ensure the textarea is off-screen and invisible to avoid UI flickering/scrolling
      textArea.style.position = "fixed";
      textArea.style.left = "-999999px";
      textArea.style.top = "-999999px";
      textArea.setAttribute("readonly", "");
      textArea.style.opacity = "0";

      document.body.appendChild(textArea);
      try {
        textArea.focus();
        textArea.select();
        textArea.setSelectionRange(0, textArea.value.length);
        return document.execCommand("copy");
      } finally {
        if (textArea.parentNode) {
          textArea.parentNode.removeChild(textArea);
        }
      }
    } catch {
      return false;
    }
  }

  return false;
}

export interface NotifyEventBus {
  emit: (event: string, ...args: unknown[]) => void;
}

/**
 * Copies a value to the clipboard and emits a toast notification on the event bus.
 * Objects are pretty-printed as JSON; null/undefined become an empty string.
 *
 * @param eventBus Event bus instance (optional, safely ignored if undefined)
 * @param label Human-readable label for default success/failure messages
 * @param value Value to copy
 * @param successMessage Optional custom success message
 * @param successLevel Optional toast level on success (defaults to snackbar default)
 * @returns Promise<boolean> true if copying succeeded, false otherwise
 */
export async function copyAndNotify(
  eventBus: NotifyEventBus | null | undefined,
  label: string,
  value: unknown,
  successMessage?: string,
  successLevel?: string,
): Promise<boolean> {
  const textToCopy =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : String(value);
  const copied = await copyToClipboard(textToCopy);
  if (copied) {
    const message = successMessage ?? `${label} copied to clipboard`;
    if (successLevel) {
      eventBus?.emit("notify", message, successLevel);
    } else {
      eventBus?.emit("notify", message);
    }
  } else {
    const failureMessage = label
      ? `Unable to copy ${label} to clipboard`
      : "Unable to copy to clipboard";
    eventBus?.emit("notify", failureMessage, "warning");
  }
  return copied;
}

