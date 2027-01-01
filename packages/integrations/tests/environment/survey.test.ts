import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Environment } from '@sacty/contracts/config';
import type { Survey } from '@sacty/contracts/task';

import { inspectProject } from '../../src/environment.js';
import type { RemoteSource } from '../../src/environment.js';
import { git, project, remoteFiles, repository } from './support.js';

const commit = 'a'.repeat(40);

const shop = project({ source: 'github', github: 'example/shop' });

async function surveyPackage(content: unknown, others: readonly string[] = []): Promise<Survey> {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const files = Object.fromEntries(others.map((name) => [name, '{}']));
  const { remote } = remoteFiles({ 'package.json': text, ...files });
  return (await inspectProject(shop, commit, undefined, remote)).report;
}

test('a survey opens only small definitions and reports facts and choices', async () => {
  const { remote, calls } = remoteFiles({
    '.github/workflows/ci.yml': 'test',
    'AGENTS.md': 'guide',
    Dockerfile: 'never opened',
    'apps/shop/index.js': 'code',
    'apps/shop/package.json': '{"name":"shop"}',
    'apps/shop/test/cart.test.ts': 'tests',
    'other/fixture/package.json': '{"name":"unrelated"}',
    'package-lock.json': '{}',
    'package.json': '{"workspaces":["apps/*"],"scripts":{"test":"do-not-run","start":"do-not-run"}}',
    'private/.env': 'excluded',
    'private/internal.key': 'excluded',
  });
  const environments: Record<string, Environment> = {
    web: { image: 'web:dev', requires: ['package.json', 'package-lock.json'] },
    api: { image: 'api:dev', requires: ['go.mod', 'package.json', 'go.mod'] },
    any: { image: 'any:dev' },
  };
  const target = { ...shop, environments: ['api', 'web', 'any'] };
  const { report, missing } = await inspectProject(target, commit, environments, remote);
  assert.deepEqual(report, {
    commit,
    files: 9,
    bytes: 145,
    languages: ['JavaScript', 'TypeScript'],
    manifests: [
      'Dockerfile',
      'apps/shop/package.json',
      'other/fixture/package.json',
      'package-lock.json',
      'package.json',
    ],
    tests: 1,
    ci: ['.github/workflows/ci.yml'],
    guides: ['AGENTS.md'],
    scripts: ['test'],
    workspaces: ['apps/shop'],
    needs: [{ tool: 'node', source: 'package.json' }],
    candidates: ['web', 'any'],
    missing: { api: ['go.mod'] },
    unknown: { web: ['node（package.json）'], any: ['node（package.json）'] },
  });
  assert.deepEqual(calls, [
    `list example/shop ${commit}`,
    'read example/shop package.json',
    'read example/shop apps/shop/package.json',
    'read example/shop .github/workflows/ci.yml',
  ]);
  assert.deepEqual(missing(['AGENTS.md', 'tsconfig.json', 'private/.env', 'tsconfig.json']), [
    'tsconfig.json',
    'private/.env',
  ]);

  // Files outside the sources neither count nor satisfy a requirement.
  calls.length = 0;
  const narrow = { ...target, source_paths: ['apps/shop'] };
  const scoped = await inspectProject(narrow, commit, environments, remote);
  assert.equal(scoped.report.files, 3);
  assert.deepEqual(scoped.report.candidates, ['any']);
  assert.deepEqual(calls, [`list example/shop ${commit}`, 'read example/shop apps/shop/package.json']);
});

test('workspace patterns match whole directory names on one level', async () => {
  const directories = ['a', 'apps/web', 'apps/web/x', 'libs/ui-kit'];
  const files = directories.map((directory) => `${directory}/package.json`);
  const cases: [patterns: unknown, expected: string[]][] = [
    [['./apps/*/'], ['apps/web']],
    [{ packages: ['libs/ui-*', 'a'] }, ['a', 'libs/ui-kit']],
    [['libs/*i*k*t', 'libs/ui-kit*kit'], ['libs/ui-kit']],
    [['libs/ui-kit*kit', 'app', 'apps', 'a*s/w'], []],
    [[1, 'a'], ['a']],
    ['apps/*', []],
    [null, []],
  ];
  for (const [workspaces, expected] of cases) {
    const report = await surveyPackage({ workspaces }, files);
    assert.deepEqual(report.workspaces, expected, JSON.stringify(workspaces));
  }
});

test('an unusable manifest leaves only its details out', async () => {
  for (const content of ['not json', '[]', 'null', { scripts: ['test'], workspaces: 1 }]) {
    const report = await surveyPackage(content);
    assert.deepEqual([report.files, report.scripts, report.workspaces], [1, [], []]);
  }
  const { remote, calls } = remoteFiles({ 'package.json': ' '.repeat(256 * 1024 + 1) });
  await inspectProject(shop, commit, undefined, remote);
  assert.equal(calls.length, 1);
});

test('incomplete information is an error', async () => {
  await assert.rejects(surveyPackage(''), /package\.json が空です/);
  await assert.rejects(inspectProject(shop, commit, {}), /GitHub/);
  const { remote } = remoteFiles({ 'package.json': '{}' });
  const short: RemoteSource = { ...remote, manifestFile: () => Promise.resolve(Buffer.from('{')) };
  await assert.rejects(inspectProject(shop, commit, {}, short), /サイズが一致しません/);
});

test('an unregistered environment only counts against itself', async () => {
  const { remote } = remoteFiles({ 'package.json': '{}' });
  const target = { ...shop, environments: ['web', 'constructor', 'any'] };
  const { report } = await inspectProject(target, commit, { any: { image: 'any:dev' } }, remote);
  assert.deepEqual(report.candidates, ['any']);
  assert.deepEqual(Object.keys(report.missing ?? {}), ['web', 'constructor']);
  assert.match(report.missing?.web[0] ?? '', /登録されていません/);
});

test('a local project is surveyed at the commit and not in the checkout', async (t) => {
  const dir = await repository(t);
  await writeFile(join(dir, 'package.json'), '{"scripts":{"lint":"do-not-run"}}');
  git(dir, 'add', 'package.json');
  git(dir, 'commit', '-qm', 'first');
  const first = git(dir, 'rev-parse', 'HEAD');
  await writeFile(join(dir, 'package.json'), '{"scripts":{"build":"do-not-run"}}');
  await writeFile(join(dir, 'go.mod'), 'module example');
  git(dir, 'add', 'package.json', 'go.mod');
  git(dir, 'commit', '-qm', 'second');
  await writeFile(join(dir, 'package.json'), 'changed');

  const environments = { api: { image: 'api:dev', requires: ['go.mod'] } };
  const target = project({ path: dir, environments: ['api'] });
  const old = await inspectProject(target, first, environments);
  assert.deepEqual([old.report.commit, old.report.files, old.report.scripts], [first, 1, ['lint']]);
  assert.deepEqual(old.report.missing, { api: ['go.mod'] });

  const { report } = await inspectProject(target, git(dir, 'rev-parse', 'HEAD'), environments);
  assert.deepEqual([report.scripts, report.candidates, report.missing], [['build'], ['api'], {}]);
  const cancelled = inspectProject(target, first, environments, undefined, AbortSignal.abort());
  await assert.rejects(cancelled);
});
