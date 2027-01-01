/** Trims a text and cuts it to a number of visible characters, including the mark of the cut. */
export function shorten(text: string, limit: number): string {
  const characters = [...text.trim()];
  if (characters.length <= limit) return characters.join('');
  return `${characters.slice(0, limit - 1).join('')}…`;
}
