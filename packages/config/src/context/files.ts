import { posix } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import type { GitDocument, GitLayer, Skill } from '@sacty/contracts/config';
import { safePath } from '@sacty/system/worktree/paths';

import { contextStages } from '../load/context.js';
import { maxText, normalizeText } from './normalize.js';

export type ContextStage = (typeof contextStages)[number];

export const commitPattern = /^[a-f0-9]{40}$/;

/** The limits of one Git layer. Sizes are in bytes. */
export const maxLayer = 256 * 1024;
export const maxLayerFiles = 256;
export const maxManifest = 16 * 1024;

const manifests: ReadonlySet<string> = new Set([
  'context.yaml',
  'tools/mcp.yaml',
  'environments/references.yaml',
]);
const instructions: ReadonlySet<string> = new Set(['common', 'implementation', ...contextStages]);

/**
 * An allowlist, checked before any content is read. A repository that only
 * holds rules can consist of a single Markdown file.
 */
export function contextFile(name: string): boolean {
  if (!safePath(name)) return false;
  if (manifests.has(name)) return true;
  const parts = name.split('/');
  const last = parts.at(-1) ?? '';
  if (parts[0] === 'skills' && parts.length > 1) {
    const parents = parts.slice(1, -1);
    const depth = parents.length >= 1 && parents.length <= 6;
    return last === 'SKILL.md' && depth && parents.every((part) => namePattern.test(part));
  }
  const key = posix.basename(last, '.md');
  if (!last.endsWith('.md') || !namePattern.test(key)) return false;
  if (parts.length === 1) return true;
  if (parts[0] === 'decisions') return parts.length === 3 && namePattern.test(parts[1] ?? '');
  if (parts.length !== 2) return false;
  if (parts[0] === 'instructions') return instructions.has(key);
  return parts[0] === 'rules' || parts[0] === 'knowledge';
}

/**
 * The exact project that a file of a layer belongs to. An ordinary knowledge
 * document never gets this meaning from its title.
 */
export function decisionProject(file: string): string | undefined {
  return file.startsWith('decisions/') && contextFile(file) ? file.split('/')[1] : undefined;
}

/** The project whose decision was added to the knowledge, if the document is one. */
export function skillProject({ source }: Skill): string | undefined {
  return decisionProject(source.slice(source.indexOf('/') + 1));
}

/**
 * Decisions in an ordinary layer are not even read. The files may have existed
 * before the operator enabled them.
 */
export function layerIncludes(layer: GitLayer, file: string): boolean {
  return contextFile(file) && (layer.decisions === true || !file.startsWith('decisions/'));
}

export function validateDocument({ version, files }: GitDocument): void {
  const entries = Object.entries(files);
  if (entries.length > maxLayerFiles) throw new Error('規約のファイル数が多すぎます');
  let total = 0;
  for (const [name, text] of entries) {
    const limit = name.endsWith('.yaml') ? maxManifest : maxText;
    if (!contextFile(name) || normalizeText(text, limit) === undefined) {
      throw new Error(`規約のファイル名、形式、容量を確認してください（${version.name}）`);
    }
    total += Buffer.byteLength(text);
  }
  if (total > maxLayer) throw new Error('規約の層が256 KiBを超えています');
}
