import { isUtf8 } from 'node:buffer';
import { once } from 'node:events';
import { open, readFile, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';

import type { Request } from '@sacty/contracts/job';
import { fileData } from '@sacty/system/worktree/files';

import { knowledgeGuidePath, skillGuidePath } from './prompt/guide.js';
import { replies } from './sources/protocol.js';
import { type Collection, isLookup, isRecord } from './sources/query.js';

export { isLookup, lookupCandidates, lookupDiscovery, lookupSources } from './sources/query.js';
export type { LookupMode } from './sources/query.js';

/** Left free for the files that the agent itself needs to start and answer. */
const minFree = 8 * 1024 * 1024;

/**
 * Freezes the selected text for the lookup and returns the path of the copy, or
 * an empty string without any text. Leaves no partial copy behind if it fails.
 */
export async function sourceIndex(request: Request, home: string): Promise<string> {
  const texts = selectedTexts(request);
  if (texts.size === 0) return '';
  const path = join(home, 'sources.json');
  const file = await open(path, 'wx', 0o400);
  try {
    try {
      await file.writeFile(JSON.stringify(Object.fromEntries(texts)));
    } finally {
      await file.close();
    }
    // A consultation has no other access to the text. Elsewhere the copy is
    // optional and must not take the space that the agent needs.
    if (request.stage !== 'respond') {
      const { bavail, bsize } = await statfs(home);
      if (bavail * bsize < minFree) throw new Error('空き容量が不足しています');
    }
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  return path;
}

/** Answers lookups on the standard streams until the input ends. */
export async function serveSources(mode: string, index: string): Promise<void> {
  if (!isLookup(mode)) throw new Error('資料の検索方法が不正です');
  const collection = parseCollection(await readFile(index, 'utf8'));
  for await (const reply of replies(process.stdin, collection, mode)) {
    if (!process.stdout.write(reply)) await once(process.stdout, 'drain');
  }
}

/** Binary files are left out. Guides are only needed where no tool can open them. */
function selectedTexts({ context, files, stage }: Request): Map<string, string> {
  const texts = new Map<string, string>();
  for (const [path, file] of Object.entries(files)) {
    const data = fileData(file);
    if (isUtf8(data) && !data.includes(0)) texts.set(path, data.toString());
  }
  if (stage !== 'respond') return texts;
  for (const [name, note] of Object.entries(context.knowledge ?? {})) {
    texts.set(`/guide/${knowledgeGuidePath(name)}`, note.text);
  }
  for (const [name, skill] of Object.entries(context.skills)) {
    texts.set(`/guide/${skillGuidePath(name)}`, skill.text);
  }
  return texts;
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
