/** A terminal shows these characters in two columns. */
const wide =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;

/** Aligns every column but the last one, which can have any length. */
export function table(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const cells of rows) {
    for (const [i, cell] of cells.entries()) widths[i] = Math.max(widths[i] ?? 0, displayWidth(cell));
  }
  return rows.map((cells) =>
    cells
      .map((cell, i) => {
        const last = i === cells.length - 1;
        return last ? cell : cell + ' '.repeat((widths[i] ?? 0) - displayWidth(cell));
      })
      .join('  '),
  );
}

function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) width += wide.test(character) ? 2 : 1;
  return width;
}
