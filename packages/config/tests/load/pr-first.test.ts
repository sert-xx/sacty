import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateNewInput } from '@sacty/domain/input';

import { readDefinition } from '../../src/definition.js';
import { standardConfig } from '../../src/load.js';
import { parse, rejects, sample, withDefaults, withProject } from './support.js';

const permit = (value: string): string => `${sample}pr_first:${value}\n`;

test('nothing is published before an approval unless the operator lists the repository', () => {
  assert.equal('pr_first' in parse(sample), false);
  assert.equal('pr_first' in standardConfig(), false);
  // A project on GitHub or a permission to read it does not imply this one.
  const related = `${withProject('github: example/shop')}git_access:\n  repositories: [https://github.com/example/]\n  proposals: [https://github.com/example/shop]\n`;
  assert.equal('pr_first' in parse(related), false);
});

test('the listed repositories are kept as they were written', () => {
  assert.deepEqual(parse(permit(' [example/shop, Example/web.app]')).pr_first, [
    'example/shop',
    'Example/web.app',
  ]);
  // Somebody has withdrawn every permission on purpose.
  assert.deepEqual(parse(permit(' []')).pr_first, []);
});

test('a blank or differently typed list is an error', () => {
  for (const blank of ['', ' null', ' ~', " ''"]) {
    rejects(permit(blank), /^Error: pr_first の値がありません/);
  }
  for (const value of [' true', ' example/shop', ' {example/shop: true}']) {
    rejects(permit(value), /pr_first には一覧/);
  }
  for (const entry of ['null', '[example/shop]', '{repo: example/shop}']) {
    rejects(permit(` [example/web, ${entry}]`), /pr_first\[2\] には文字列/);
  }
});

test('an entry names exactly one repository', () => {
  for (const entry of [
    '',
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
    'example/shop.git',
    'example/shop.GIT',
    ' example/shop',
    'example/shop\\n',
    'github.com/example/shop',
    'https://github.com/example/shop',
    'git@github.com:example/shop',
  ]) {
    rejects(permit(` [example/web, "${entry}"]`), /pr_first の 2 件目: .*owner\/repo/);
  }
});

test('two spellings of one repository are not both accepted', () => {
  for (const entry of ['example/shop', 'Example/Shop']) {
    rejects(permit(` [example/shop, example/web, ${entry}]`), /pr_first の 3 件目: 同じリポジトリ/);
  }
});

test('an error never repeats an entry that could hold a token', () => {
  assert.throws(
    () => parse(permit(' ["https://synthetic@github.com/example/shop"]')),
    (error) => error instanceof Error && !`${error.stack} ${String(error.cause)}`.includes('synthetic'),
  );
});

test('neither a project, its definition in Git nor a request can state the permission', () => {
  for (const value of ['true', '[example/shop]']) {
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
