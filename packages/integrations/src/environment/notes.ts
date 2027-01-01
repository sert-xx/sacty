import { maxNoteLength, maxPlaceNotes, type PlaceNote } from '@sacty/contracts/job';
import { shorten } from '@sacty/domain/task';

import { parseObject } from './package.js';
import type { DefinitionReader } from './reader.js';

const maxReadme = 64 * 1024;

export interface PlaceNotes {
  /** By path. A place that nothing describes is left out. */
  notes: Record<string, PlaceNote[]>;
  /** The file that could have described more places, if it could not be read. */
  unread?: string;
}

type Describe = (text: string) => string | undefined;

/** The definitions that have a field for a short description, by file name. */
const described: readonly [name: string, describe: Describe][] = [
  ['package.json', packageDescription],
  ['pyproject.toml', (text) => tomlDescription(text, ['project', 'tool.poetry'])],
  ['Cargo.toml', (text) => tomlDescription(text, ['package'])],
];

// The texts come from the project. No pattern scans the same part more than a few
// times, so that no content can keep one of them busy.
const invisible = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}\s]+/gu;
/** Nobody who reads the page sees it. One without an end hides the rest. */
const comment = /<!--[^]*?(?:-->|$)/g;
const credentials: readonly RegExp[] = [
  /:\/\/[^\s/@]*@/,
  /(?:password|passwd|secret|token|api[_-]?key|credential)s?["'`]? ?[:=] ?["'`]?[!-~]{8}/i,
  // As long as a key, and longer than most words.
  /[A-Za-z0-9_]{32}/,
];

/**
 * Finds short lines that tell the places of a project apart. The definitions
 * that the survey has opened anyway come first. Only if they leave a place
 * without a description, the README at the root is read as well, which takes at
 * most one call. The lines are copied and never interpreted. Without them, a
 * request is only less clear, so a file that cannot be read is no failure.
 */
export async function describePlaces(
  places: readonly string[],
  names: readonly string[],
  reader: DefinitionReader,
  signal?: AbortSignal,
): Promise<PlaceNotes> {
  const notes = new Map(places.map((place) => [place, definitionNotes(place, reader)]));
  const complete = [...notes.values()].every((found) => found.length > 0);
  const readme = complete ? undefined : findReadme(names);
  const text = readme === undefined ? '' : await readExtra(readme, reader, signal);
  if (readme !== undefined && text !== undefined) {
    const lines = text.replace(comment, '').split('\n');
    for (const [place, found] of notes) found.push(...mentions(lines, place, readme));
  }
  const kept = [...notes].map(([place, found]) => [place, found.slice(0, maxPlaceNotes)] as const);
  return {
    notes: Object.fromEntries(kept.filter(([, found]) => found.length > 0)),
    ...(text === undefined && { unread: readme }),
  };
}

/** Only what is directly in the place. A package below it describes itself. */
function definitionNotes(place: string, reader: DefinitionReader): PlaceNote[] {
  return described.flatMap(([name, describe]) => {
    const source = `${place}/${name}`;
    const text = excerpt(describe(reader.text(source) ?? '') ?? '');
    return text === undefined ? [] : [{ text, source }];
  });
}

function findReadme(names: readonly string[]): string | undefined {
  const found = names.filter((name) => /^readme(?:\.(?:md|markdown|rst|txt))?$/i.test(name));
  return found.find((name) => /\.md$/i.test(name)) ?? found.at(0);
}

async function readExtra(
  path: string,
  reader: DefinitionReader,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  try {
    return (await reader.openExtra(path, maxReadme)) ? reader.text(path) : undefined;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

/** The first lines that name the place and say something else about it. */
function mentions(lines: readonly string[], place: string, source: string): PlaceNote[] {
  const found: PlaceNote[] = [];
  for (const line of lines) {
    const at = findPath(line, place);
    if (at < 0 || !/[\p{L}\p{N}]/u.test(line.replaceAll(place, ''))) continue;
    const text = excerpt(line, at);
    if (text !== undefined) found.push({ text, source });
    if (found.length === maxPlaceNotes) break;
  }
  return found;
}

/**
 * Where a line names exactly this path, or -1. The path is not part of another
 * one, such as "apps/web" in "apps/web-admin" or in the address of a website. A
 * single name can be an ordinary word, so that it has to be marked as a path.
 */
function findPath(line: string, path: string): number {
  for (let at = line.indexOf(path); at >= 0; at = line.indexOf(path, at + 1)) {
    const before = line.slice(Math.max(0, at - 3), at);
    const end = at + path.length;
    const after = line.slice(end, end + 12);
    const whole =
      /(?:^|[^\w.@+/-])(?:\.?\/)?$/.test(before) && /^\/?(?:readme\.md)?(?![\w@+/-]|\.\w)/i.test(after);
    const marked = /(?:\]\(|\.\/)$/.test(before) || (before.endsWith('`') && /^\/?`/.test(after));
    if (whole && (marked || path.includes('/'))) return at;
  }
  return -1;
}

/** One visible line, or undefined if nothing is left or a credential could be in it. */
function excerpt(text: string, at = 0): string | undefined {
  if (credentials.some((pattern) => pattern.test(text))) return undefined;
  const line = text.replace(invisible, ' ').trim();
  if (line === '') return undefined;
  // In a long paragraph, the part from the path on is the most likely one to be about it.
  if (at === 0 || line.length <= maxNoteLength) return shorten(line, maxNoteLength);
  return shorten(`…${text.slice(at).replace(invisible, ' ')}`, maxNoteLength);
}

function packageDescription(text: string): string | undefined {
  const description = parseObject(text)?.['description'];
  return typeof description === 'string' ? description : undefined;
}

/** Finds a text on one line of the given tables. Nothing else of the format is interpreted. */
function tomlDescription(text: string, tables: readonly string[]): string | undefined {
  let table = '';
  for (const line of text.split('\n')) {
    table = /^\s*\[+([^[\]]{1,100})\]/.exec(line)?.[1].trim() ?? table;
    if (!tables.includes(table)) continue;
    const literal = /^\s*description[ \t]*=[ \t]*'([^']*)'/.exec(line)?.[1];
    const basic = /^\s*description[ \t]*=[ \t]*("(?:[^"\\]|\\.)*")/.exec(line)?.[1];
    if (literal !== undefined) return literal;
    if (basic !== undefined) return unquote(basic);
  }
  return undefined;
}

/** A text on one line has the same escapes as in JSON, except for rare ones. */
function unquote(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}
