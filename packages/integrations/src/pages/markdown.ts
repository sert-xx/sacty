import type { Page } from '@sacty/contracts/policy';

import { editionLabel } from './service.js';

const emoji = /:[a-zA-Z0-9_+-]+:/;

/** Uses paragraphs and second-level headings only. The text itself is never markup. */
export function renderMarkdown({ intro, sections }: Page, edition: string): string {
  const blocks = [plain(intro)];
  for (const { heading, paragraphs } of sections) {
    blocks.push(`## ${plain(heading)}`, ...paragraphs.map(plain));
  }
  return [...blocks, editionLabel(edition)].join('\n\n');
}

/**
 * Accepts a different spelling of harmless punctuation. A difference that could
 * be a heading, an attribute, a link, a mention or an embed is never accepted.
 */
export function sameMarkdown(got: string, want: string): boolean {
  const found = got.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  const expected = want.split('\n');
  return (
    found.length === expected.length &&
    found.every((line, i) => line === expected[i] || inert(line) === inert(expected[i] ?? ''))
  );
}

function plain(text: string): string {
  return text
    .replace(/[\\`*_~$[\]<>|&^:#{}]/g, '\\$&')
    .replace(/^[+=-]/, '\\$&')
    .replace(/^([0-9]+)([.)])/, '$1\\$2');
}

function inert(line: string): string {
  const colons = line.replaceAll('\\:', ':');
  const text = emoji.test(colons) || colons.includes('://') ? line : colons;
  // A # after other text and before a word cannot start a heading.
  return text.replace(/(?<=[^\\])\\(?=#[^ ])/g, '');
}
