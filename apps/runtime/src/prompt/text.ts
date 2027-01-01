/**
 * Encodes data as one line of JSON. Markup characters are escaped, so quoted
 * source cannot pass for a tag. Size limits apply to the escaped text.
 */
export function encode(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Prefixes each line with its one-based number, for citations. */
export function numbered(text: string): string {
  return text
    .split('\n')
    .map((line, index) => `${index + 1}|${line}`)
    .join('\n');
}
