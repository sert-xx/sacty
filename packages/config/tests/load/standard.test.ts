import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { ToolNeed } from '@sacty/contracts/job';
import { decideEnvironment, matchTools } from '@sacty/domain/project';
import { commandTools } from '@sacty/domain/project/tools';

import { findConfig, standardConfig } from '../../src/load.js';
import { matchEnvironments } from '../../src/permit.js';
import { edit, parse, rejects, sample } from './support.js';

const codex = 'providers: {codex: {auth: {mode: subscription}}}\n';
const repository = 'https://github.com/example/warehouse.git';

test('without a file, the Docker of this host is ready but no AI is connected', () => {
  const config = standardConfig();
  assert.deepEqual([config.projects, config.providers, config.agents], [{}, {}, {}]);
  assert.deepEqual(config.backends, {
    local: { kind: 'docker', workspace: 'task', image: 'sacty-base:dev' },
  });
  assert.deepEqual([config.defaults.backend, config.defaults.context], ['local', 'default']);
  assert.deepEqual([config.git_access, config.database], [undefined, undefined]);
  // Nobody can change the table for the next caller.
  config.environments?.['nodejs'].selectable_checks?.pop();
  assert.equal(standardConfig().environments?.['nodejs'].selectable_checks?.length, 2);
});

test('a definition can select from the standard environments', () => {
  const { environments } = standardConfig();
  const target = { repository, environments: ['nodejs', 'nodejs-playwright'], checks: [['node', '--test']] };
  assert.deepEqual(matchEnvironments(target, environments).environments, target.environments);
  // A check never runs only because it is offered.
  assert.equal(matchEnvironments({ repository }, environments).fault?.code, 'forbidden');
  assert.equal(
    matchEnvironments({ ...target, checks: [['npm', 'publish']] }, environments).fault?.code,
    'forbidden',
  );
});

test('the stated tools are those that the Dockerfiles install', async () => {
  const read = (name: string): Promise<string> =>
    readFile(new URL(`../../../../docker/${name}`, import.meta.url), 'utf8');
  const [worker, languages] = await Promise.all([read('Dockerfile'), read('images/Dockerfile')]);
  const find = (text: string, pattern: RegExp): string => {
    const [, version] = pattern.exec(text) ?? [];
    assert.ok(version, String(pattern));
    return version;
  };
  // The default image is pinned, but a custom parent can use a newer 26.x.
  const node = find(worker, /^ARG BASE_IMAGE=node:(\d+)[.-]/m);
  const go = find(languages, /^ARG GO_IMAGE=golang:([\d.]+)/m);
  const python = find(languages, /^ARG PYTHON_IMAGE=python:([\d.]+)/m);
  const maven = find(languages, /^ARG JAVA_IMAGE=maven:([\d.]+)-/m);
  const java = find(languages, /^ARG JAVA_IMAGE=maven:[\d.]+-eclipse-temurin-(\d+)@/m);
  const playwright = find(languages, /^ARG PLAYWRIGHT_VERSION=([\d.]+)/m);
  const stated = Object.entries(standardConfig().environments ?? {}).map(([name, { tools }]) => [name, tools]);
  assert.deepEqual(Object.fromEntries(stated), {
    nodejs: { node, make: '' },
    'sacty-base': { node },
    'nodejs-playwright': { node, make: '', playwright },
    go: { go, make: '', node },
    python: { python, node },
    java: { java, maven, node },
  });
  // The browser image inherits from the one for Node.js.
  const stages = languages.split(/^FROM /m).filter((stage) => /apt-get install[^&]* make\b/.test(stage));
  assert.deepEqual(
    stages.map((stage) => find(stage, /^\S+ AS (\S+)/)),
    ['nodejs', 'go'],
  );
});

test('a rule finds the lightest standard environment for the selected checks', () => {
  interface Project {
    /** What "npm test" starts. */
    script?: string;
    likely?: ToolNeed[];
    wanted?: string[];
  }
  const { environments = {} } = standardConfig();
  const decide = (
    checks: string[][],
    { script = 'node --test', likely = [], wanted }: Project = {},
  ): string | undefined => {
    const target = { repository, checks, ...(wanted !== undefined && { environments: wanted }) };
    const tools = new Set(checks.flatMap((command) => commandTools(command, () => script).tools));
    const required = [...tools].map((tool) => ({ tool, source: '検証' }));
    const names = (matchEnvironments(target, environments).environments ?? []).filter(
      (name) => matchTools(environments[name].tools, required).lacking.length === 0,
    );
    const options = names.map((name) => ({ name, context: 'stock' }));
    return decideEnvironment(options, environments, { required, likely, open: [] }).name;
  };
  const node = ['node', '--test'];
  const go = ['go', 'test', './...'];
  const python = ['python3', '-m', 'unittest'];
  const maven = ['mvn', '--batch-mode', '--offline', 'test'];
  assert.equal(decide([node]), 'nodejs');
  assert.equal(decide([['npm', 'test']]), 'nodejs');
  assert.equal(decide([go]), 'go');
  assert.equal(decide([python]), 'python');
  assert.equal(decide([maven]), 'java');

  // A browser or a second language is the only reason for a heavier one.
  assert.equal(decide([['npm', 'test']], { script: 'playwright test' }), 'nodejs-playwright');
  assert.equal(decide([['sacty-playwright', 'npm', 'test']]), 'nodejs-playwright');
  assert.equal(decide([node, go]), 'go');
  assert.equal(decide([node, python]), 'python');
  assert.equal(decide([node, maven]), 'java');
  assert.equal(decide([node], { likely: [{ tool: 'go', version: '>=1.25', source: 'go.mod' }] }), 'go');

  // The order of a definition comes first.
  assert.equal(decide([node], { wanted: ['sacty-base', 'nodejs'] }), 'sacty-base');
});

test('Java offers the one use of Maven that its image is checked with', async () => {
  const { environments } = standardConfig();
  const maven = ['mvn', '--batch-mode', '--offline', 'test'];
  assert.deepEqual(matchEnvironments({ repository, checks: [maven] }, environments).environments, ['java']);
  const script = new URL('../../../../docker/images/check.sh', import.meta.url);
  const lines = (await readFile(script, 'utf8')).split('\n').map((line) => line.trim());
  assert.ok(lines.includes(maven.join(' ')));

  // The image has neither other plugins nor another build tool. The network of the standard
  // backend is open, so without --offline a check could download what is missing and pass.
  for (const other of [
    ['mvn', '--batch-mode', 'test'],
    ['mvn', '--batch-mode', '--offline', 'verify'],
    ['./mvnw', 'test'],
    ['gradle', 'test'],
  ]) {
    const { fault } = matchEnvironments({ repository, checks: [other] }, environments);
    assert.equal(fault?.code, 'forbidden', other.join(' '));
  }
});

test('a file without projects only has to name what differs', () => {
  const connected = parse(`version: 1\n${codex}`);
  assert.equal(connected.agents['lead']?.provider, 'codex');
  assert.deepEqual(connected.backends, standardConfig().backends);
  assert.deepEqual(connected.environments, standardConfig().environments);

  const own = parse('version: 1\nenvironments: {web: {image: web:test}}\n');
  assert.deepEqual(Object.keys(own.environments ?? {}), ['web']);
  assert.deepEqual(Object.keys(own.backends ?? {}), ['local']);

  // With a backend of its own, nothing of the standard one is added.
  const text =
    'version: 1\ndefaults: {backend: other}\nbackends: {other: {kind: docker, image: worker:test}}\n';
  const other = parse(text);
  assert.deepEqual([Object.keys(other.backends ?? {}), other.environments], [['other'], undefined]);
  rejects(edit(text, 'defaults: {backend: other}\n', ''), /既定の実行先/);
  rejects('version: 1\ndefaults: {backend: other}\n', /既定の実行先/);
  rejects('defaults: {concurrency: 2}\n', /version: 1/);
});

test('a file with projects still has to be complete', () => {
  assert.equal(parse(sample).environments, undefined);
  rejects(edit(sample, 'backends:\n  local: {kind: docker, image: worker:test}\n', ''), /backends も/);
  rejects(edit(sample, 'providers:\n  codex:\n    auth: {mode: subscription}\n', ''), /接続が必要です/);
});

test('only a place where nothing exists counts as missing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-standard-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'sacty-v2.yaml');
  assert.equal(await findConfig(file), undefined);
  assert.equal(await findConfig(join(dir, 'missing/sacty-v2.yaml')), undefined);

  await symlink(join(dir, 'missing.yaml'), file);
  await assert.rejects(findConfig(file), /読み取れません/);
  await rm(file);
  await writeFile(file, 'version: 1\nunexpected: field\n');
  await assert.rejects(findConfig(file), /unexpected は未定義の項目/);
  await writeFile(file, sample);
  assert.deepEqual(Object.keys((await findConfig(file))?.projects ?? {}), ['example']);
});
