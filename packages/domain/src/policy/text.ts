const unsafe = /[\p{Cc}\p{Bidi_Control}\p{Surrogate}\u2028\u2029]/u;

/** The length that a person sees, unlike the number of UTF-16 units. */
export function codePoints(text: string): number {
  return [...text].length;
}

/** One line of visible text that cannot disguise its content. */
export function short(text: string, limit: number): boolean {
  // A code point has at most two units, so a huge text is never split.
  if (text.length > limit * 2 || text.trim() === '') return false;
  return !unsafe.test(text) && codePoints(text) <= limit;
}
