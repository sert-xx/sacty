import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';

import { parseConfig } from '../src/load.js';

const read = (path: string): Promise<string> => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** Every provider that can receive the work of a new task, in the order to try them. */
function recipients(text: string): ProviderName[] {
  const { agents, alternates } = parseConfig(text, '/sample/examples');
  return [agents, alternates].flatMap((roles) => roles?.['lead']?.provider ?? []);
}

test('an example for real services sends the work to one provider only', async () => {
  for (const name of ['sacty-v2.yaml', 'cloud/sacty-v2.yaml', 'git-project/sacty-v2.yaml']) {
    assert.deepEqual(recipients(await read(`examples/${name}`)), ['codex'], name);
  }
});

test('the other provider in the example only has to be uncommented', async () => {
  const text = await read('examples/sacty-v2.yaml');
  const both = text.replace(/^ {2}# (?=claude:| {2}auth:| {4}(?:mode|secret):)/gm, '  ');
  assert.deepEqual(recipients(both), ['codex', 'claude']);
  const other = both.replace(/^ {2}codex:\n(?: {4}.*\n)+/m, '');
  assert.deepEqual(recipients(other), ['claude']);
});

test('the guide shows one provider and both with the recipients that it names', async () => {
  const guide = await read('docs/configuration.md');
  const [, section = ''] = guide.split('\n### 送る相手を決める\n');
  const [own = ''] = section.split('\n### ');
  const blocks = [...own.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)].map(([, text = '']) => text);
  assert.deepEqual(
    blocks.map((text) => recipients(`version: 1\n${text}`)),
    [['claude'], ['codex', 'claude']],
  );
});
