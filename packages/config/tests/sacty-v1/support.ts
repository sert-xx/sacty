import assert from 'node:assert/strict';

import type { Material } from '@sacty/contracts/config';
import type { ContextWarning } from '@sacty/contracts/task';
import { createFile } from '@sacty/system/worktree/files';

import type { Composition, Layer, LayerEntry } from '../../src/sacty-v1.js';

export type Texts = Record<string, string>;

/** A layer of text files, together with entries that are not plain texts. */
export function layer(source: string, texts: Texts, others: Record<string, LayerEntry> = {}): Layer {
  const files = Object.entries(texts).map(([path, text]): [string, LayerEntry] => [
    path,
    createFile(Buffer.from(text)),
  ]);
  return { source, entries: { ...Object.fromEntries(files), ...others } };
}

export function skill(description: string, text = '手順'): string {
  return `---\ndescription: ${description}\n---\n${text}\n`;
}

/** The guidance of one stage. All stages are compared in a test of their own. */
export function material({ stages }: Composition): Material {
  assert.ok(stages.plan);
  return stages.plan;
}

export function warned({ record }: Composition, pattern: RegExp): ContextWarning[] {
  return record.warnings.filter(({ message }) => pattern.test(message));
}
