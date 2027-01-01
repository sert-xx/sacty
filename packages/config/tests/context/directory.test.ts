import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Bundle, Context } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';

import { composeContext } from '../../src/context.js';
import { profile } from '../../src/load/context.js';

const examples = fileURLToPath(new URL('../../../../examples/contexts', import.meta.url));

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-context-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

function compose(context: Context): Promise<Bundle> {
  return composeContext(profile({ contexts: { app: context } }, 'app'), []);
}

test('local layers apply in order and a stage adds its own', async (t) => {
  const dir = await tempDir(t);
  await put(dir, {
    'base/rules/20-style.md': 'style',
    'base/rules/10-goal.md': 'goal\n',
    'base/rules/notes.txt': 'ignored',
    'base/skills/test/SKILL.md': 'common',
    'base/skills/test/reference.md': 'ignored',
    'base/skills/group/fixed/SKILL.md': 'keep',
    'base/context.yaml': 'locked:\n  skills: [fixed]',
    'product/rules.md': 'product',
    'product/skills/test/SKILL.md': 'override',
    'extra/context.yaml': 'remove:\n  skills: [test]',
    'extra/rules.md': 'check',
  });
  const context = {
    layers: [join(dir, 'base'), join(dir, 'product')],
    stages: { review: [join(dir, 'extra')] },
  };
  const bundle = await compose(context);
  assert.deepEqual(bundle.implement?.rules, [
    { source: '1/base/rules/10-goal.md', text: 'goal' },
    { source: '1/base/rules/20-style.md', text: 'style' },
    { source: '2/product/rules.md', text: 'product' },
  ]);
  assert.equal(bundle.implement?.skills.test.text, 'override');
  assert.equal(bundle.implement?.skills.fixed.locked, true);
  assert.deepEqual(Object.keys(bundle.review?.skills ?? {}), ['fixed']);
  assert.equal(bundle.review?.rules.at(-1)?.source, 'review/1/extra/rules.md');

  const original = digest(bundle);
  await put(dir, { 'product/rules.md': 'updated' });
  assert.notEqual(digest(await compose(context)), original);
  assert.equal(digest(bundle), original);

  await put(dir, { 'extra/skills/fixed/SKILL.md': 'rewrite' });
  await assert.rejects(compose(context), /保護された資料 fixed/);
});

test('links and unreadable files stop the composition', async (t) => {
  const dir = await tempDir(t);
  await put(dir, { 'base/rules.md': 'rule', 'outside.md': 'outside', '.ssh/rules.md': 'protected' });
  await symlink(join(dir, 'base'), join(dir, 'alias'));
  for (const name of ['alias', 'missing', 'outside.md', '.ssh']) {
    await assert.rejects(compose({ layers: [join(dir, name)] }), /開けません/, name);
  }

  const cases: [string, (layer: string) => Promise<void>][] = [
    ['linked file', (layer) => symlink(join(dir, 'outside.md'), join(layer, 'rules.md'))],
    ['linked directory', (layer) => symlink(join(dir, 'base'), join(layer, 'skills'))],
    ['blank', (layer) => put(layer, { 'rules.md': ' \n' })],
    ['large', (layer) => put(layer, { 'rules.md': 'x'.repeat(48 * 1024 + 1) })],
    ['protected', (layer) => put(layer, { 'skills/a/.env': 'synthetic' })],
    ['unnamed skill', (layer) => put(layer, { 'skills/SKILL.md': 'x' })],
    ['repeated skill', (layer) => put(layer, { 'skills/a/x/SKILL.md': '1', 'skills/b/x/SKILL.md': '2' })],
    ['rules for Git', (layer) => put(layer, { 'context.yaml': 'locked: {rules: [a]}' })],
  ];
  for (const [index, [name, prepare]] of cases.entries()) {
    const layer = join(dir, `case${index}`);
    await mkdir(layer);
    await prepare(layer);
    await assert.rejects(compose({ layers: [layer] }), Error, name);
  }
});

test('the bundled examples compose', async () => {
  const bundle = await compose({
    layers: [join(examples, 'shared'), join(examples, 'stock')],
    stages: { review: [join(examples, 'review')] },
  });
  assert.deepEqual(
    bundle.plan?.rules.map(({ source }) => source),
    ['1/shared/rules.md', '2/stock/rules.md'],
  );
  assert.equal(bundle.plan?.skills.boundary.locked, true);
  assert.equal(bundle.review?.rules.at(-1)?.source, 'review/1/review/rules.md');
});
