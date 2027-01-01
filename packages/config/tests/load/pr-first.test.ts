import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateNewInput } from '@sacty/domain/input';

import { readDefinition } from '../../src/definition.js';
import { standardConfig } from '../../src/load.js';
import { example, parse, rejects, sample, withDefaults, withProject } from './support.js';

const listed = (value: string): string => `${sample}pr_first:${value}\n`;

test('the retired list stops the start whatever it says', () => {
  const retired = /^Error: pr_first は廃止しました。この項目を削除してください。.*ドラフト PR/;
  for (const value of [
    // Ignoring one of these would publish where the operator had not permitted it.
    ' []',
    ' [example/other]',
    ' [example/shop]',
    '',
    ' null',
    ' ~',
    " ''",
    ' true',
    ' example/shop',
    ' {example/shop: true}',
    ' [example/*]',
  ]) {
    rejects(listed(value), retired);
    rejects(`${withProject('github: example/shop')}pr_first:${value}\n`, retired);
  }
  rejects(`${sample}<<: {pr_first: null}\n`, retired);
});

test('an error never repeats an entry that could hold a token', () => {
  const token = '"https://synthetic@github.com/example/shop"';
  for (const text of [listed(` [${token}]`), withProject(`github: ${token}`)]) {
    assert.throws(
      () => parse(text),
      (error) => error instanceof Error && !`${error.stack} ${String(error.cause)}`.includes('synthetic'),
    );
  }
});

test('only a written repository gives a project a destination on GitHub', () => {
  const text = withProject('github: example/shop');
  assert.equal(example(text).github, 'example/shop');
  assert.equal(example(withProject('github: Example/web.app')).github, 'Example/web.app');
  // The settings have no second place that permits or prevents the draft.
  for (const config of [parse(sample), parse(text), standardConfig()]) {
    assert.equal('pr_first' in config, false);
  }
  for (const blank of ['', ' null', ' ~', " ''"]) {
    assert.equal('github' in example(withProject(`github:${blank}`)), false);
  }
  // Neither reading a repository nor changing its definition makes it a destination.
  const related = `${sample}git_access:\n  repositories: [https://github.com/example/]\n  proposals: [https://github.com/example/shop]\n`;
  assert.equal('github' in example(related), false);
});

test('a destination names exactly one repository', () => {
  for (const entry of [
    'example',
    'example/',
    '/shop',
    'example/*',
    '*/*',
    '*',
    'example/shop/',
    'example/shop/tree',
    'example/..',
    'example/.',
    ' example/shop',
    'example/shop\\n',
    'github.com/example/shop',
    'https://github.com/example/shop',
    'git@github.com:example/shop',
  ]) {
    rejects(withProject(`github: "${entry}"`), /projects\.example: github は owner\/repo/);
  }
  rejects(withProject('github: [example/shop, example/web]'), /projects\.example\.github には文字列/);
});

test('neither a project, its definition in Git nor a request can state the method', () => {
  for (const value of ['true', 'false', '[example/shop]']) {
    rejects(withProject(`pr_first: ${value}`), /projects\.example\.pr_first は未定義の項目/);
    rejects(withDefaults(`pr_first: ${value}`), /defaults\.pr_first は未定義の項目/);
    rejects(`${sample}git_access: {pr_first: ${value}}\n`, /git_access\.pr_first は未定義の項目/);

    const project = 'version: 1\nname: shop\ncontext: {format: sacty-v1, path: .}\n';
    const whole = readDefinition('shop', {
      project: Buffer.from(`${project}pr_first: ${value}\n`),
      repositories: undefined,
    });
    assert.match(whole.fault?.message ?? '', /pr_first は未定義の項目/);
    const target = `{repository: "https://github.com/example/shop", pr_first: ${value}}`;
    const { definition } = readDefinition('shop', {
      project: Buffer.from(project),
      repositories: Buffer.from(`repositories: {web: ${target}}\n`),
    });
    assert.ok(definition);
    assert.deepEqual(definition.targets, {});
    assert.match(definition.faults?.['web']?.message ?? '', /web\.pr_first は未定義の項目/);
  }

  const request = { project: 'example', title: '在庫を表示する' };
  assert.deepEqual(validateNewInput(request), request);
  for (const field of [{ pr_first: true }, { pr_first: ['example/shop'] }, { pr_status: 'merged' }]) {
    assert.throws(() => validateNewInput({ ...request, ...field }), /項目と値/);
  }
});
