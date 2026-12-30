import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Environment, Project } from '@sacty/contracts/config';
import type { Survey } from '@sacty/contracts/task';

import { inspectProject } from '../../src/environment.js';
import type { RemoteSource } from '../../src/environment.js';

const commit = 'a'.repeat(40);

function project(fields: Partial<Project>): Project {
  return { path: '', branch: 'main', checks: [], max_files: 0, max_lines: 0, ...fields };
}

const shop = project({ source: 'github', github: 'example/shop' });

function remoteFiles(files: Record<string, string>): { remote: RemoteSource; calls: string[] } {
  const calls: string[] = [];
  const remote: RemoteSource = {
    inventory: (repository, version) => {
      calls.push(`list ${repository} ${version}`);
      const entries = Object.entries(files).map(([path, text]) => ({
        path,
        oid: 'b'.repeat(40),
        size: Buffer.byteLength(text),
      }));
      return Promise.resolve(entries);
    },
    manifestFile: (repository, { path }) => {
      calls.push(`read ${repository} ${path}`);
      return Promise.resolve(Buffer.from(files[path] ?? ''));
    },
  };
  return { remote, calls };
}

async function surveyPackage(content: unknown, others: readonly string[] = []): Promise<Survey> {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const files = Object.fromEntries(others.map((name) => [name, '{}']));
  const { remote } = remoteFiles({ 'package.json': text, ...files });
  return (await inspectProject(shop, commit, undefined, remote)).report;
}

test('a survey opens only the root manifest and reports facts and choices', async () => {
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
    candidates: ['web', 'any'],
    missing: { api: ['go.mod'] },
  });
  assert.deepEqual(calls, [`list example/shop ${commit}`, 'read example/shop package.json']);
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
  assert.deepEqual(calls, [`list example/shop ${commit}`]);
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
  for (const name of ['web', 'constructor']) {
    const target = { ...shop, environments: [name] };
    await assert.rejects(inspectProject(target, commit, {}, remote), /未登録/);
  }
});

function git(dir: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  const env = { PATH: process.env['PATH'], GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const output = execFileSync('git', [...identity, ...args], { cwd: dir, env });
  return output.toString().trim();
}

async function repository(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '--initial-branch=main', '--template=');
  return dir;
}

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
