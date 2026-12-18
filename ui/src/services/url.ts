/**
 * Validate and normalize an external URL for safe use in `:href` bindings.
 *
 * - Rejects non-strings, empty/whitespace-only strings, and ASCII control chars.
 * - Strictly allows only `http:` and `https:` protocols.
 * - Requires a non-empty hostname and rejects embedded credentials.
 * - Returns the trimmed URL (preserving exact formatting without trailing-slash normalization).
 */
export function getSafeExternalUrl(url?: string | null): string | undefined {
  if (!url || typeof url !== "string") {
    return undefined;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return undefined;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return undefined;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    if (!parsed.hostname || parsed.username !== "" || parsed.password !== "") {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}
