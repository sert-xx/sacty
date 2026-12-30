import { criteriaProblem } from '../policy/brief.js';
import { plain } from './fields.js';
import { readBlocks, type Block } from './markdown.js';

const titles: ReadonlySet<string> = new Set(['acceptance criteria', '受け入れ条件', '受入条件']);

/**
 * Returns the acceptance criteria of an issue. Only a single, unambiguous
 * section can replace the proposal, so any doubt gives an empty list.
 */
export function issueCriteria(body: string): string[] {
  if (!plain(body, 16_000)) return [];
  const items = checklist(readBlocks(body) ?? []);
  return criteriaProblem(items) === undefined ? items : [];
}

function checklist(blocks: readonly Block[]): string[] {
  let found: string[] = [];
  for (const [i, block] of blocks.entries()) {
    if (block.kind !== 'heading' || !titles.has(block.title.toLowerCase())) continue;
    const content = blocks.at(i + 1);
    const next = blocks.at(i + 2);
    if (found.length > 0 || content?.kind !== 'list') return [];
    // Do not discard a qualification, a continuation or a subsection.
    if (next !== undefined && (next.kind !== 'heading' || next.level > block.level)) return [];
    if (content.items.some((item) => item.includes('<!--'))) return [];
    found = content.items.map((item) => item.replace(/^\[[ xX]\]/, '').trim());
  }
  return found;
}
