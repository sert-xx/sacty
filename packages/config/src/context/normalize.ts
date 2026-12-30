/** The limit of one file, in bytes. */
export const maxText = 48 * 1024;

/** Returns nothing for bytes that are not UTF-8. */
export function decodeText(data: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return undefined;
  }
}

/** The text as a worker receives it. Returns nothing if it is blank, binary or too large. */
export function normalizeText(text: string, limit = maxText): string | undefined {
  if (!text.isWellFormed() || text.includes('\0') || Buffer.byteLength(text) > limit) return undefined;
  const content = text.trim();
  return content === '' ? undefined : content;
}
