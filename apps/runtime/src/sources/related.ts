import { guideSource } from '@sacty/domain/job';

import { type Collection, LookupError, type Query } from './query.js';
import { excerpt, fold, paginate } from './text.js';

const maxTerms = 16;
const defaultFiles = 8;
const maxBytes = 6400;
/** Longer lines are shortened to the text around their first term. */
const maxLine = 360;

/** A word, and whether a call, an assignment or a type follows it. */
const word = /[\p{L}\p{Nd}_$]+(?=([ \t]*[(:=])?)/gu;
const declaration = new Set([
  'class',
  'interface',
  'function',
  'type',
  'def',
  'func',
  'var',
  'const',
  'struct',
]);

interface Candidate {
  name: string;
  text: string;
  score: number;
}

interface Passage {
  line: number;
  text: string;
  score: number;
}

/**
 * Ranks files by the terms they contain. A match is evidence that a term occurs,
 * not that two symbols are identical.
 */
export function related(collection: Collection, query: Query, limit = defaultFiles): string {
  const { path, pattern, offset } = query;
  // Sorted, so that neither order nor repetition changes the result.
  const terms = [...new Set(fold(pattern).split(/\s+/u))].filter((term) => term !== '').sort();
  if (terms.length === 0 || terms.length > maxTerms) {
    throw new LookupError(`related expects 1-${maxTerms} space-separated literal terms`);
  }
  const files: Candidate[] = [];
  for (const [name, text] of collection) {
    if (!isGuide(name) && (path === '' || path === name)) files.push({ name, text, score: 0 });
  }
  if (path !== '' && files.length === 0) throw new LookupError('path not found in selected text');

  const weights = rank(files, terms, ({ text }) => text, 1);
  rank(files, terms, shapes, 0.7);
  const found = files.filter((file) => file.score > 0);
  found.sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : 1));
  return paginate(describe(found, terms, weights), offset, limit, maxBytes);
}

/** Guides are read on purpose. They are not examples of existing code. */
function isGuide(name: string): boolean {
  return name.startsWith('/') || name.startsWith(guideSource(''));
}

/**
 * Collects the name, possible calls, declarations and fields. This lexical hint
 * also works on incomplete code. The original line remains authoritative.
 */
function shapes({ name, text }: Candidate): string {
  const found = [name, name];
  let declared = false;
  for (const [token, marker] of text.matchAll(word)) {
    if (declared || marker !== undefined) found.push(token);
    declared = declaration.has(token);
  }
  return found.join(' ');
}

/**
 * Adds a BM25-style score to each file and returns the weight of each term.
 * Repetition saturates quickly. Rare terms and short files count for more.
 */
function rank(
  files: readonly Candidate[],
  terms: readonly string[],
  read: (file: Candidate) => string,
  factor: number,
): number[] {
  const documents = files.map((file) => {
    const text = fold(read(file));
    return { file, length: text.length, hits: terms.map((term) => count(text, term)) };
  });
  const total = documents.reduce((sum, { length }) => sum + length, 0);
  const average = Math.max(total, 1) / Math.max(files.length, 1);
  const weights = terms.map((_, index) => {
    const matching = documents.filter(({ hits }) => (hits[index] ?? 0) > 0).length;
    return Math.log((1 + files.length) / (0.5 + matching));
  });
  for (const { file, length, hits } of documents) {
    const norm = 0.6 + (0.6 * length) / average;
    for (const [index, weight] of weights.entries()) {
      const n = hits[index] ?? 0;
      file.score += (factor * weight * n) / (n + norm);
    }
  }
  return weights;
}

function count(text: string, term: string): number {
  let n = 0;
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + term.length)) n++;
  return n;
}

/** One entry per file, so that an offset counts files. */
function* describe(
  files: readonly Candidate[],
  terms: readonly string[],
  weights: readonly number[],
): Generator<string> {
  for (const { name, text } of files) {
    const lines = passages(text, terms, weights).map((hit) => `${name}:${hit.line}: ${hit.text}`);
    yield lines.length === 0 ? `${name} [path only]` : lines.join('\n');
  }
}

/** The two lines with the most telling terms. The earlier line wins a tie. */
function passages(text: string, terms: readonly string[], weights: readonly number[]): Passage[] {
  let best: Passage[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const folded = fold(line);
    let first = line.length;
    let score = 0;
    for (const [at, term] of terms.entries()) {
      const position = folded.indexOf(term);
      if (position < 0) continue;
      score += weights[at] ?? 0;
      first = Math.min(first, position);
    }
    if (score <= (best[1]?.score ?? 0)) continue;
    const shown = line.length > maxLine ? excerpt(line, first - 70, first + 250) : line;
    // The sort is stable, so an equal score stays behind the earlier line.
    best = [...best, { line: index + 1, text: shown, score }].sort((a, b) => b.score - a.score).slice(0, 2);
  }
  return best;
}
