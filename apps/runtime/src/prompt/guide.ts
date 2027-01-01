import { join } from 'node:path';

import type { Check, Request } from '@sacty/contracts/job';
import type { File, Files } from '@sacty/contracts/worktree';
import { createFile } from '@sacty/system/worktree/files';

import { smallInventory } from './inventory.js';
import { inlineChangesLimit, inlinePatchLimit } from './limits.js';

/** A leading dot cannot collide with the name of a skill. */
export const patchFilename = '.changes.patch';
export const changesFilename = '.test-changes.txt';

/** Shorter logs, or a smaller saving, are not worth another file. In bytes. */
const minLog = 2048;
const minSaving = 1024;

// Only known progress lines of passing files or packages. Diagnostics, totals,
// skips and unknown formats never match. Only a newline starts a line here.
const successfulFile =
  /(?<![^\n])[ \t]*(?:✓ [^\r\n]+ \([0-9]+ tests?\) [0-9.]+m?s|ok[ \t]+\S+[ \t]+(?:[0-9.]+s|\(cached\)))\r?\n/g;

export interface RecordedChecks {
  /** The checks to show. A shortened log refers to its file. */
  checks: Check[];
  /** The exact recorded logs, by their name in the guide directory. */
  files: Files;
}

/** Collapses the progress of passing tests. The recorded log stays available. */
export function checkLogs(request: Request, guide: string): RecordedChecks {
  const checks = request.input.evidence ?? [];
  if (
    checks.length === 0 ||
    request.stage === 'respond' ||
    request.stage === 'choose' ||
    // Such a worker has no tool to open the recorded log.
    smallInventory(request).complete
  ) {
    return { checks, files: {} };
  }
  const files: [string, File][] = [];
  const shown = checks.map((check, index) => {
    const size = Buffer.byteLength(check.output);
    if (check.exit !== 0 || size < minLog) return check;
    const inline = check.output.replace(successfulFile, '');
    if (size - Buffer.byteLength(inline) < minSaving) return check;
    const name = `.check-${index + 1}.log`;
    files.push([name, textFile(check.output)]);
    const source = check.truncated ? '元の記録にも中略があります。保存した範囲' : '記録全文';
    return {
      ...check,
      output: `成功したテストの進捗行を省略（${source} ${join(guide, name)}）。\n${inline}`,
    };
  });
  return { checks: shown, files: Object.fromEntries(files) };
}

/**
 * A packed skill keeps the layout of its pack, so that its references to other
 * files and to other skills still lead to them. Any other skill named knowledge
 * would overwrite a note named SKILL.
 */
export function skillGuidePath(name: string, packed = false): string {
  return packed || name.toLowerCase() === 'knowledge' ? `skills/${name}/SKILL.md` : `${name}/SKILL.md`;
}

export function knowledgeGuidePath(name: string): string {
  return `knowledge/${name}.md`;
}

/**
 * Whether the prompt refers to the guide directory at all. Unlike the files, it
 * can be told from the request alone.
 */
export function usesGuide(request: Request): boolean {
  return request.context.pack !== undefined || Object.keys(guideFiles(request)).length > 0;
}

/**
 * Everything that the prompt refers to by its path in the guide directory.
 * `pack` holds the files of the packed skills. They are passed on unchanged, and
 * the caller has to compare them with the request. Without them, a packed skill
 * is left out instead of being replaced by an empty text.
 */
export function guideFiles(request: Request, pack: Files = {}): Files {
  const { context, input } = request;
  const files = new Map(Object.entries(checkLogs(request, '').files));
  for (const [name, note] of Object.entries(context.knowledge ?? {})) {
    files.set(knowledgeGuidePath(name), textFile(note.text));
  }
  for (const [name, skill] of Object.entries(context.skills)) {
    if (skill.packed !== true) files.set(skillGuidePath(name), textFile(skill.text));
  }
  for (const [path, file] of Object.entries(pack)) files.set(path, file);
  const { patch = '', test_changes: changes = '' } = input;
  if (Buffer.byteLength(patch) > inlinePatchLimit) files.set(patchFilename, textFile(patch));
  if (Buffer.byteLength(changes) > inlineChangesLimit) files.set(changesFilename, textFile(changes));
  return Object.fromEntries(files);
}

function textFile(text: string): File {
  return createFile(Buffer.from(text));
}
