/** Folds case without moving any position. Only a dotted capital I would become longer. */
export function fold(text: string): string {
  return text.replaceAll('\u0130', 'i').toLowerCase();
}

/** Moves a position out of the middle of a surrogate pair. */
export function boundary(text: string, at: number): number {
  return (text.codePointAt(at - 1) ?? 0) > 0xffff ? at - 1 : at;
}

/** The text between two positions, which may lie outside of it. */
export function excerpt(text: string, start: number, end: number): string {
  return text.slice(boundary(text, Math.max(0, start)), boundary(text, end));
}

/**
 * Joins the entries after the offset. The entry that reaches the size in bytes
 * is still included, so every page makes progress.
 */
export function paginate(entries: Iterable<string>, offset: number, limit: number, maxBytes: number): string {
  const page: string[] = [];
  let bytes = 0;
  let position = 0;
  for (const entry of entries) {
    if (position >= offset) {
      if (page.length >= limit || bytes >= maxBytes) {
        page.push(`[more: offset=${position}]\n`);
        break;
      }
      page.push(`${entry}\n`);
      bytes += Buffer.byteLength(entry) + 1;
    }
    position++;
  }
  return page.length === 0 ? '[no matches]' : page.join('');
}
