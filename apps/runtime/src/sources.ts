import { isUtf8 } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Request } from '@sacty/contracts/job';
import type { File, Files } from '@sacty/contracts/worktree';
import { guideSource } from '@sacty/domain/job';
import { fileData } from '@sacty/system/worktree/files';

import { knowledgeGuidePath, skillGuidePath } from './prompt/guide.js';
import { minFree, writeFrozen } from './sources/frozen.js';
import { replies, send } from './sources/protocol.js';
import { type Collection, isLookup, isRecord } from './sources/query.js';
import { lookupTool } from './sources/tool.js';

export { isLookup, lookupCandidates, lookupDiscovery, lookupSources } from './sources/query.js';
export type { LookupMode } from './sources/query.js';

const binaryNotice = '[binary file. Its content cannot be shown here]';

/**
 * Freezes the selected text for the lookup and returns the path of the copy, or
 * an empty string without any text. `pack` holds the files of the packed skills.
 */
export async function sourceIndex(request: Request, home: string, pack: Files = {}): Promise<string> {
  const texts = selectedTexts(request, pack);
  if (texts.size === 0) return '';
  const path = join(home, 'sources.json');
  // A consultation has no other access to the text. Elsewhere the copy is
  // optional and must not take the space that the agent needs.
  await writeFrozen(path, Object.fromEntries(texts), request.stage === 'respond' ? 0 : minFree);
  return path;
}

/** Answers lookups on the standard streams until the input ends. */
export async function serveSources(mode: string, index: string): Promise<void> {
  if (!isLookup(mode)) throw new Error('資料の検索方法が不正です');
  const collection = parseCollection(await readFile(index, 'utf8'));
  for await (const reply of replies(process.stdin, lookupTool(collection, mode))) {
    await send(process.stdout, reply);
  }
}

/** Binary files are left out. Guides are only needed where no tool can open them. */
function selectedTexts({ context, files, stage }: Request, pack: Files): Map<string, string> {
  const texts = new Map<string, string>();
  for (const [path, file] of Object.entries(files)) {
    const text = fileText(file);
    if (text !== undefined) texts.set(path, text);
  }
  if (stage !== 'respond') return texts;
  for (const [name, note] of Object.entries(context.knowledge ?? {})) {
    texts.set(`/guide/${knowledgeGuidePath(name)}`, note.text);
  }
  for (const [name, skill] of Object.entries(context.skills)) {
    if (skill.packed !== true) texts.set(`/guide/${skillGuidePath(name)}`, skill.text);
  }
  // Listed under the name that a citation needs. A skill can refer to any of its
  // files, so one that cannot be shown is still named.
  for (const [path, file] of Object.entries(pack)) {
    texts.set(guideSource(path), fileText(file) ?? binaryNotice);
  }
  return texts;
}

function fileText(file: File): string | undefined {
  const data = fileData(file);
  return isUtf8(data) && !data.includes(0) ? data.toString() : undefined;
}

function parseCollection(text: string): Collection {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error('検索する資料の形式が不正です');
  const texts = new Map<string, string>();
  for (const [path, content] of Object.entries(value)) {
    if (typeof content !== 'string') throw new Error('検索する資料の形式が不正です');
    texts.set(path, content);
  }
  return texts;
}
