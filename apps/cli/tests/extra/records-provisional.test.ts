import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Journal } from '@sacty/contracts/task';

import { id, run, wire } from './support.js';

const commit = 'd'.repeat(40);
const digest = 'c'.repeat(64);
const journal: Journal = {
  id,
  project: 'app',
  base: 'b'.repeat(40),
  revision: 1,
  context: 'base',
  context_digest: digest,
  context_versions: [{ name: 'team', ref: commit, commit, digest: 'e' }],
  backend: 'local',
  environment: 'web',
  entries: [{ ref: 'request', kind: 'request', title: '出庫', revision: 1, text: '在庫を直す' }],
};

async function open(parts: Partial<Journal>, json = false): Promise<string> {
  const recall = () => Promise.resolve({ ...journal, ...parts });
  return (await run({ recall }, ['recall', id, '-ref', 'request'], { json })).output;
}

test('an opened record does not show the first candidate as the chosen environment', async () => {
  const output = await open({ provisional: ['environment', 'context'] });
  for (const line of [
    '実行先　local　作業環境　未選択（仮の候補 web）\n',
    `規約\u3000base（仮）\u3000${digest}\n`,
    `team（仮）\u3000${commit}\n`,
  ]) {
    assert.ok(output.includes(line), `${line}\n${output}`);
  }
});

test('the rules of a registered project are not called provisional', async () => {
  const output = await open({ provisional: ['environment'] });
  assert.ok(output.includes('作業環境　未選択（仮の候補 web）\n'), output);
  assert.ok(output.includes(`規約\u3000base\u3000${digest}\nteam\u3000${commit}\n`), output);
});

test('a settled record, or one from an earlier service, looks as before', async () => {
  const output = await open({});
  const settings = '実行先　local　作業環境　web\n';
  const rules = `規約\u3000base\u3000${digest}\nteam\u3000${commit}\n`;
  assert.ok(output.includes(settings + rules), output);
  assert.ok(!output.includes('仮') && !output.includes('未選択'), output);
});

test('JSON keeps the values and names those that can still change', async () => {
  const provisional: Journal['provisional'] = ['environment', 'context'];
  assert.deepEqual(JSON.parse(await open({ provisional }, true)), wire({ ...journal, provisional }));
});
