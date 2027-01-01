interface Heading {
  kind: 'heading';
  level: number;
  /** Empty if the heading spans several lines. */
  title: string;
}

/** A list is unordered, and each of its items is a single line of text. */
export type Block = Heading | { kind: 'list'; items: string[] } | { kind: 'other' };

interface Section {
  block: Block;
  /** The line after the block. */
  end: number;
}

interface Marker {
  /** Items with another sign belong to another list. */
  sign: string;
  /** Only for an ordered list. */
  number?: number;
  /** The column of the content. Lines indented as far belong to the item. */
  offset: number;
  text: string;
  /** The content is one line of text, not a nested block. */
  plain: boolean;
}

const other: Block = { kind: 'other' };

const markerPattern = /^( {0,3})([-*+]|(\d{1,9})([.)]))(?=[ \t]|$)(.*)$/s;
const quotePattern = /^ {0,3}>/;
const tagPattern = /^ {0,3}<\/?[a-z][a-z0-9-]*(?:[ \t/>]|$)/i;
/** HTML that does not end at a blank line. */
const rawPatterns = [
  { open: /^ {0,3}<(?:script|pre|style|textarea)(?:[ \t>]|$)/i, close: /<\/(?:script|pre|style|textarea)>/i },
  { open: /^ {0,3}<!--/, close: /-->/ },
  { open: /^ {0,3}<\?/, close: /\?>/ },
  { open: /^ {0,3}<!\[CDATA\[/, close: /\]\]>/ },
  { open: /^ {0,3}<![a-z]/i, close: />/ },
];

/**
 * Reads only the top level of a Markdown text. A heading inside a code example,
 * a quotation, a list or a comment is not a heading of the text. Returns nothing
 * if a line could be read both as such a heading and as a part of another block.
 */
export function readBlocks(body: string): Block[] | undefined {
  const lines = body.split(/\r\n|\n|\r/);
  const blocks: Block[] = [];
  let at = skip(lines, 0, blank);
  while (at < lines.length) {
    const section = readBlock(lines, at);
    if (section === undefined) return undefined;
    blocks.push(section.block);
    at = skip(lines, section.end, blank);
  }
  return blocks;
}

function readBlock(lines: readonly string[], start: number): Section | undefined {
  const line = lines[start];
  if (indentation(line) >= 4) {
    return { block: other, end: skip(lines, start, (next) => blank(next) || indentation(next) >= 4) };
  }
  const heading = readHeading(line);
  if (heading !== undefined) return { block: heading, end: start + 1 };
  const fence = openingFence(line);
  if (fence !== undefined) {
    return { block: other, end: skip(lines, start + 1, (next) => !closesFence(next, fence)) + 1 };
  }
  if (thematicBreak(line)) return { block: other, end: start + 1 };
  if (quotePattern.test(line)) return readQuote(lines, start);
  const marker = readMarker(line);
  if (marker !== undefined) return readList(lines, start, marker);
  const raw = rawPatterns.find(({ open }) => open.test(line));
  if (raw !== undefined) {
    return { block: other, end: skip(lines, start, (next) => !raw.close.test(next)) + 1 };
  }
  if (tagPattern.test(line)) {
    // Whether a tag hides the lines below it depends on its name and attributes.
    const end = skip(lines, start, (next) => !blank(next));
    const hidden = lines.slice(start, end).some((next) => readHeading(next) !== undefined);
    return hidden ? undefined : { block: other, end };
  }
  return readParagraph(lines, start);
}

function readParagraph(lines: readonly string[], start: number): Section {
  let at = start + 1;
  while (at < lines.length && !blank(lines[at])) {
    const level = underline(lines[at]);
    if (level > 0) {
      const title = at === start + 1 ? lines[start].trim() : '';
      return { block: { kind: 'heading', level, title }, end: at + 1 };
    }
    if (interrupts(lines[at])) break;
    at++;
  }
  return { block: other, end: at };
}

/** A quotation continues on the following lines of text, even without its sign. */
function readQuote(lines: readonly string[], start: number): Section | undefined {
  let at = start + 1;
  while (at < lines.length && !blank(lines[at])) {
    if (!quotePattern.test(lines[at])) {
      if (interrupts(lines[at])) break;
      if (underlined(lines, at)) return undefined;
    }
    at++;
  }
  return { block: other, end: at };
}

function readList(lines: readonly string[], start: number, first: Marker): Section | undefined {
  const items: string[] = [];
  let plain = first.number === undefined;
  let at = start;
  let item: Marker | undefined = first;
  while (item?.sign === first.sign) {
    items.push(item.text);
    const end = itemEnd(lines, at, item);
    if (end === undefined) return undefined;
    plain &&= item.plain && end === at + 1;
    at = skip(lines, end, blank);
    item = at < lines.length ? readMarker(lines[at]) : undefined;
  }
  return { block: plain ? { kind: 'list', items } : other, end: at };
}

/** Returns the line after the last one that belongs to the item. */
function itemEnd(lines: readonly string[], start: number, { sign, offset, text }: Marker): number | undefined {
  let end = start + 1;
  for (;;) {
    const at = skip(lines, end, blank);
    if (at === lines.length) return end;
    const line = lines[at];
    // An item that starts with a blank line cannot continue after a second one.
    const hollow = text === '' && end === start + 1 && at > end;
    if (indentation(line) < offset || hollow) {
      if (at > end || interrupts(line) || readMarker(line)?.sign === sign) return end;
      if (underlined(lines, at)) return undefined;
    }
    end = at + 1;
  }
}

function readMarker(line: string): Marker | undefined {
  const found = markerPattern.exec(line);
  if (found === null || thematicBreak(line)) return undefined;
  const [, lead, sign, digits, delimiter, rest] = found;
  const text = rest.trim();
  const end = lead.length + sign.length;
  const gap = indentation(rest, end);
  // More than four columns make the content an indented code example.
  const code = gap > 4;
  return {
    sign: delimiter ?? sign,
    number: digits === undefined ? undefined : Number(digits),
    offset: text === '' || code ? end + 1 : end + gap,
    text,
    plain: text !== '' && !code && !opens(text),
  };
}

function readHeading(line: string): Heading | undefined {
  const found = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/s.exec(line);
  if (found === null) return undefined;
  const title = (found[2] ?? '').replace(/(?:^|[ \t])#+[ \t]*$/, '').trim();
  return { kind: 'heading', level: found[1].length, title };
}

/** Reports whether the line starts a block other than a paragraph or indented code. */
function opens(line: string): boolean {
  return (
    readHeading(line) !== undefined ||
    openingFence(line) !== undefined ||
    thematicBreak(line) ||
    quotePattern.test(line) ||
    // Reading the marker would recurse into every level of a nested list.
    markerPattern.test(line) ||
    rawPatterns.some(({ open }) => open.test(line)) ||
    tagPattern.test(line)
  );
}

/** Reports whether the line ends a paragraph without a blank line between them. */
function interrupts(line: string): boolean {
  const marker = readMarker(line);
  if (marker === undefined) return opens(line);
  return marker.text !== '' && (marker.number === undefined || marker.number === 1);
}

function openingFence(line: string): string | undefined {
  const found = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line);
  return found?.[1];
}

function closesFence(line: string, fence: string): boolean {
  const run = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1] ?? '';
  return run.startsWith(fence);
}

function thematicBreak(line: string): boolean {
  return indentation(line) < 4 && /^(?:\*{3,}|-{3,}|_{3,})$/.test(line.replace(/[ \t]/g, ''));
}

/** Returns the level of the heading that the line makes of the paragraph above it, or zero. */
function underline(line: string): number {
  const found = /^ {0,3}(?:(=+)|-+)[ \t]*$/.exec(line);
  if (found === null) return 0;
  return found[1] === undefined ? 2 : 1;
}

function underlined(lines: readonly string[], at: number): boolean {
  return at + 1 < lines.length && underline(lines[at + 1]) > 0;
}

function blank(line: string): boolean {
  return /^[ \t]*$/.test(line);
}

/** Counts the columns of the leading whitespace of a text that starts at `from`. */
function indentation(text: string, from = 0): number {
  let column = from;
  for (const character of text) {
    if (character === ' ') column++;
    else if (character === '\t') column += 4 - (column % 4);
    else break;
  }
  return column - from;
}

/** Returns the first line from `start` that does not pass, or the number of lines. */
function skip(lines: readonly string[], start: number, passes: (line: string) => boolean): number {
  let at = start;
  while (at < lines.length && passes(lines[at])) at++;
  return at;
}
