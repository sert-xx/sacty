import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Bundle, Context, GitDocument, GitLayer } from '@sacty/contracts/config';

import { compareDecisions, composeContext } from '../../src/context.js';
import { profile } from '../../src/load/context.js';

type Texts = Record<string, string>;

const allow = { mcp: ['lookup'], services: ['wiki'], environments: ['a', 'b', 'c'] };

function layer(name: string, fields: Partial<GitLayer> = {}): GitLayer {
  return { name, github: 'example/rules', ref: 'refs/heads/main', ...fields };
}

function fixed({ name, ref, stage, decisions }: GitLayer, files: Texts): GitDocument {
  return { version: { name, ref, stage, decisions, commit: 'a'.repeat(40), digest: 'd'.repeat(64) }, files };
}

/** Composes one layer per set of files. */
function compose(files: readonly Texts[], context: Context = {}, project?: string): Promise<Bundle> {
  const git = context.git ?? files.map((_, index) => layer(`layer${index + 1}`));
  const selected = profile({ contexts: { app: { allow, ...context, git } } }, 'app');
  const documents = selected.git.map((item, index) => fixed(item, files[index]));
  return composeContext(selected, documents, project);
}

test('every stage gets its own instructions and the shared rules', async () => {
  const bundle = await compose([
    {
      'README.md': ' 組織の規約\n',
      'instructions/common.md': '簡潔に回答する',
      'instructions/implementation.md': '境界を試験する',
      'instructions/review.md': '根拠を示す',
      'knowledge/constructor.md': '用語',
      'skills/group/search/SKILL.md': '一次資料に当たる',
    },
  ]);
  assert.deepEqual(Object.keys(bundle).sort(), ['decide', 'implement', 'plan', 'respond', 'review']);
  const texts = (stage: 'plan' | 'implement' | 'review') => bundle[stage]?.rules.map(({ text }) => text);
  assert.deepEqual(texts('plan'), ['組織の規約', '簡潔に回答する']);
  assert.deepEqual(texts('implement'), ['組織の規約', '簡潔に回答する', '境界を試験する']);
  assert.deepEqual(texts('review'), ['組織の規約', '簡潔に回答する', '根拠を示す']);
  assert.deepEqual(bundle.plan?.knowledge, {
    constructor: { source: 'layer1/knowledge/constructor.md', text: '用語', locked: false },
  });
  assert.deepEqual(Object.keys(bundle.plan?.skills ?? {}), ['search']);
  assert.equal(bundle.plan?.references, undefined);
});

test('a later layer replaces named material in place', async () => {
  const bundle = await compose([
    {
      'rules/first.md': '1',
      'rules/second.md': '2',
      'knowledge/guide.md': '旧',
      'skills/old/SKILL.md': '不要',
    },
    { 'rules/first.md': '新', 'knowledge/guide.md': '新', 'context.yaml': 'remove: {skills: [old, unknown]}' },
  ]);
  assert.deepEqual(bundle.review?.rules, [
    { name: 'first', source: 'layer2/rules/first.md', text: '新' },
    { name: 'second', source: 'layer1/rules/second.md', text: '2' },
  ]);
  assert.equal(bundle.review?.knowledge?.guide.text, '新');
  assert.deepEqual(bundle.review?.skills, {});
});

test('locked material cannot be replaced or removed', async () => {
  const base = {
    'rules/release.md': '承認する',
    'knowledge/guide.md': '用語',
    'skills/search/SKILL.md': '手順',
    'context.yaml': 'locked: {rules: [release], knowledge: [guide], skills: [search]}',
  };
  const bundle = await compose([base, { 'rules/style.md': '統一する' }]);
  assert.deepEqual(
    bundle.plan?.rules.map(({ locked }) => locked),
    [true, undefined],
  );
  const changes: Texts[] = [
    { 'rules/release.md': '承認しない' },
    { 'knowledge/guide.md': '別' },
    { 'skills/other/search/SKILL.md': '別' },
    { 'context.yaml': 'remove: {rules: [release]}' },
    { 'context.yaml': 'remove: {knowledge: [guide]}' },
    { 'context.yaml': 'remove: {skills: [search]}' },
  ];
  for (const change of changes) {
    await assert.rejects(compose([base, change]), /保護された/, JSON.stringify(change));
  }
  await assert.rejects(compose([{ 'context.yaml': 'locked: {rules: [missing]}' }]), /missing/);
});

test('a lock in the layer of one stage does not reach another stage', async () => {
  const git = [layer('team'), layer('gate', { stage: 'decide' }), layer('app')];
  const files: Texts[] = [
    { 'rules/style.md': '1' },
    { 'context.yaml': 'locked: {rules: [style]}' },
    { 'README.md': '3' },
  ];
  const bundle = await compose(files, { git });
  assert.equal(bundle.decide?.rules[0].locked, true);
  assert.equal(bundle.plan?.rules[0].locked, undefined);
});

test('documents only use references that the operator allowed', async () => {
  const bundle = await compose([
    {
      'context.yaml': 'references: {services: [wiki]}',
      'tools/mcp.yaml': 'mcp: [lookup]',
      'environments/references.yaml': 'environments: [c]\nprofiles: {a: {recipe: prebuilt}}',
    },
  ]);
  assert.deepEqual(bundle.plan?.references, { mcp: ['lookup'], services: ['wiki'], environments: ['c', 'a'] });
  const refused: Texts[] = [
    { 'context.yaml': 'references: {services: [other]}' },
    { 'tools/mcp.yaml': 'mcp: [other]' },
    { 'environments/references.yaml': 'profiles: {other: {}}' },
  ];
  for (const files of refused) {
    await assert.rejects(compose([files]), /許可されていない/, JSON.stringify(files));
  }
});

test('layers can narrow and explain an environment but not define one', async () => {
  const file = 'environments/references.yaml';
  const first = { [file]: 'profiles: {b: {recipe: prebuilt, requires: [foo]}, a: {}}' };
  const second = { [file]: 'environments: [c]\nprofiles: {b: {description: 用途, requires: [bar, foo]}}' };
  const bundle = await compose([first, second]);
  assert.deepEqual(bundle.implement?.references, { environments: ['b'] });
  assert.deepEqual(bundle.implement?.profiles?.b, {
    recipe: 'prebuilt',
    requires: ['foo', 'bar'],
    description: '用途',
  });
  await assert.rejects(compose([first, { [file]: 'environments: [c]' }]), /共通して使用できる作業環境/);
  for (const text of [
    'profiles: {a: {recipe: arbitrary}}',
    'profiles: {a: {requires: [../bad]}}',
    'profiles: {a: {command: install}}',
    'profiles: {a: {image: other}}',
  ]) {
    await assert.rejects(compose([{ [file]: text }]), Error, text);
  }
  const git = [layer('team', { stage: 'plan' })];
  await assert.rejects(compose([{ [file]: 'environments: [a]' }], { git }), /全工程に共通/);
});

test('a manifest with an unknown field or two documents is rejected with its place', async () => {
  for (const text of [
    'lock: {rules: [a]}',
    'locked: {rule: [a]}',
    'locked: [a]',
    '{}\n---\n{}',
    'a: [',
    '# 空',
  ]) {
    await assert.rejects(compose([{ 'context.yaml': text }]), /^Error: layer1: context\.yaml/, text);
  }
});

test('documents have to match the layers and their limits', async () => {
  const selected = profile({ contexts: { app: { git: [layer('team', { stage: 'plan' })] } } }, 'app');
  await assert.rejects(composeContext(selected, []), /揃っていません/);
  await assert.rejects(composeContext(selected, [fixed(layer('other', { stage: 'plan' }), {})]), /順序/);
  await assert.rejects(composeContext(selected, [fixed(layer('team'), {})]), /順序/);

  const refused: Texts[] = [
    { 'tools/run.sh': 'x' },
    { 'rules/empty.md': ' \n' },
    { 'rules/binary.md': 'a\0b' },
    { 'rules/broken.md': '\ud800' },
    { 'knowledge/huge.md': 'x'.repeat(48 * 1024 + 1) },
    { 'context.yaml': `# ${'x'.repeat(16 * 1024)}` },
  ];
  for (const files of refused) {
    await assert.rejects(compose([files]), /ファイル名、形式、容量/, Object.keys(files)[0]);
  }
  // The limits count bytes, and a character here has three of them.
  const text = 'あ'.repeat(12 * 1024);
  await assert.rejects(compose([{ 'rules/large.md': text }]), /32 KiB/);
});

test('decisions only reach their own project', async () => {
  const git = [layer('team', { decisions: true }), layer('gate', { stage: 'decide' })];
  const files: Texts[] = [
    {
      'rules/common.md': '共通の規約',
      'knowledge/guide.md': '共通の参考',
      'decisions/app/price.md': ' 定率 ',
      'decisions/App/price.md': '定額',
      'decisions/app2/other.md': '別の資料',
    },
    { 'decisions/app/notice.md': '未許可' },
  ];
  const expected: [string | undefined, string | undefined][] = [
    ['app', '定率'],
    ['App', '定額'],
    ['other', undefined],
    [undefined, undefined],
  ];
  for (const [project, price] of expected) {
    const bundle = await compose(files, { git }, project);
    for (const material of Object.values(bundle)) {
      assert.deepEqual(material.rules, [
        { name: 'common', source: 'team/rules/common.md', text: '共通の規約' },
      ]);
      assert.equal(material.knowledge?.price?.text, price);
      assert.deepEqual(Object.keys(material.knowledge ?? {}), price ? ['guide', 'price'] : ['guide']);
    }
  }
  await assert.rejects(compose(files, { git }, '../app'), /プロジェクトが不正/);
});

test('a decision can neither hide shared material nor block another project', async () => {
  const git = [layer('team', { decisions: true })];
  const manifests: Texts[] = [{}, { 'context.yaml': 'locked: {knowledge: [guide]}' }];
  for (const manifest of manifests) {
    const files = [{ 'knowledge/guide.md': '共通', 'decisions/app/guide.md': '上書き', ...manifest }];
    await assert.rejects(compose(files, { git }, 'app'), /guide/);
    assert.equal((await compose(files, { git }, 'other')).plan?.knowledge?.guide.text, '共通');
  }
});

test('decisions are compared by text and stage, not by commit', async () => {
  const git = [layer('team', { decisions: true })];
  const shared = { 'rules/a.md': '1', 'decisions/app/same.md': '同じ', 'decisions/other/x.md': '別' };
  const before = await compose(
    [{ ...shared, 'decisions/app/edit.md': '旧', 'decisions/app/old.md': '撤回' }],
    { git },
    'app',
  );
  const files = { ...shared, 'rules/a.md': '2', 'decisions/app/edit.md': '新', 'decisions/app/new.md': '追加' };
  const after = await compose([files], { git }, 'app');
  assert.deepEqual(compareDecisions(before, after, 'app'), {
    added: ['team/decisions/app/new.md'],
    changed: ['team/decisions/app/edit.md'],
    removed: ['team/decisions/app/old.md'],
  });
  const staged = await compose([files], { git: [layer('team', { decisions: true, stage: 'plan' })] }, 'app');
  assert.equal(compareDecisions(after, staged, 'app').changed.length, 3);
  assert.deepEqual(compareDecisions(after, after, 'app'), { added: [], changed: [], removed: [] });
});
