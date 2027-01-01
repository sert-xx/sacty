import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Backend, Config, Environment } from '@sacty/contracts/config';
import type { Delta } from '@sacty/contracts/worktree';

import {
  applyEnvironment,
  demoImage,
  dependencyEdits,
  formatter,
  incompatibility,
  isImmutable,
  matchesPreparation,
  resolveEnvironment,
  runningSettings,
  sameEnvironment,
  unprepared,
  unpreparedProblem,
} from '../../src/project.js';
import { accepted, candidate, check, imageId } from './support.js';

const file = { data: '' };

test('an environment adds its checks behind those of the project', () => {
  const project = { checks: [['node', '--test'], ['types']], branch: 'main' };
  const checks = [['lint'], ['node', '--test'], ['types', '-v'], ['lint']];
  assert.deepEqual(applyEnvironment(project, { checks }), {
    checks: [['node', '--test'], ['types'], ['lint'], ['types', '-v']],
    branch: 'main',
  });
  assert.equal(project.checks.length, 2);
  assert.deepEqual(applyEnvironment(project, {}), project);
});

test('a remote backend needs an image that names its content', () => {
  const digest = `registry.example/web@${imageId}`;
  const kinds: Backend['kind'][] = ['kubernetes', 'manager', 'http'];
  for (const kind of kinds) {
    assert.equal(incompatibility({ kind }, { image: digest }), undefined);
    for (const image of ['web:stable', imageId, `@${imageId}`, `${digest}0`, `web@sha256:${'A'.repeat(64)}`]) {
      assert.match(incompatibility({ kind }, { image }) ?? '', /@sha256/, image);
    }
  }
  assert.equal(incompatibility({ kind: 'docker' }, { image: 'web:stable' }), undefined);
  assert.equal(isImmutable({ id: imageId }), true);
  assert.equal(isImmutable({ id: digest }), true);
  assert.equal(isImmutable({ id: 'web:stable' }), false);
  assert.equal(demoImage('registry.example/sacty-v2-demo:dev'), true);
  assert.equal(demoImage('web:stable'), false);
});

test('one name gives the settings for one backend, or the reason against it', () => {
  const digest = `registry.example/web@${imageId}`;
  const tools = { node: '24' };
  const environments: Record<string, Environment> = {
    web: { image: 'web:stable', images: { cluster: digest }, tools, checks: [['lint']] },
    remote: { image: '', images: { cluster: digest } },
  };
  const config: Pick<Config, 'backends' | 'environments'> = {
    environments,
    backends: {
      local: { kind: 'docker', image: 'worker:dev' },
      cluster: { kind: 'kubernetes', image: digest },
      manager: { kind: 'manager', image: 'worker:dev' },
    },
  };
  const usable: [name: string, backend: string, expected: Environment][] = [
    ['web', 'local', { image: 'web:stable', tools, checks: [['lint']] }],
    ['web', 'cluster', { image: digest, tools, checks: [['lint']] }],
    ['remote', 'cluster', { image: digest }],
    // Every backend has a base environment without a registration.
    ['sacty-base', 'local', { image: 'worker:dev' }],
    ['sacty-base', 'cluster', { image: digest }],
  ];
  for (const [name, backend, environment] of usable) {
    assert.deepEqual(resolveEnvironment(config, name, backend), { environment }, `${name} on ${backend}`);
  }

  const refused: [name: string, backend: string, reason: RegExp][] = [
    ['web', 'manager', /@sha256/],
    ['sacty-base', 'manager', /@sha256/],
    ['remote', 'local', /local 用のイメージ/],
    ['missing', 'local', /environments に登録されていません/],
    ['constructor', 'local', /environments に登録されていません/],
    ['web', 'missing', /backends に登録されていません/],
    ['web', 'constructor', /backends に登録されていません/],
  ];
  for (const [name, backend, reason] of refused) {
    const { environment, problem } = resolveEnvironment(config, name, backend);
    assert.equal(environment, undefined, `${name} on ${backend}`);
    assert.match(problem ?? '', reason, `${name} on ${backend}`);
  }

  environments['sacty-base'] = { image: 'base:stable' };
  assert.equal(resolveEnvironment(config, 'sacty-base', 'local').environment?.image, 'base:stable');
  assert.equal(resolveEnvironment({}, 'web', 'local').environment, undefined);
});

test('only what a task relies on has to stay registered', () => {
  const fixed: Environment = { image: 'web:stable', description: '画面', checks: [['lint']] };
  const cases: Record<string, [Partial<Environment>, boolean]> = {
    unchanged: [{}, true],
    description: [{ description: '別の説明' }, true],
    tools: [{ tools: { node: '24' } }, true],
    'another check to select': [{ selectable_checks: [['e2e']] }, true],
    image: [{ image: 'web:next' }, false],
    check: [{ checks: [['lint', '--fix']] }, false],
    'required file': [{ requires: ['package.json'] }, false],
    context: [{ context: 'team' }, false],
    formatter: [{ format: 'biome' }, false],
  };
  for (const [name, [changes, expected]] of Object.entries(cases)) {
    assert.equal(sameEnvironment({ ...fixed, ...changes }, fixed), expected, name);
  }
});

test('the fixed base image runs wherever no environment has been chosen', () => {
  const { task, pinned } = accepted();
  const base_image = { reference: 'worker:dev', id: imageId };
  const settings = { ...pinned, backend: { ...pinned.backend, image: 'worker:dev' } };
  const before = structuredClone(settings);
  const image = (changes: Partial<typeof task>): string =>
    runningSettings({ ...task, base_image, ...changes }, settings).backend.image;

  assert.equal(image({ environment: undefined, stage: 'respond' }), imageId);
  assert.equal(image({ stage: 'choose' }), imageId);
  // The image of an environment is already part of the fixed settings.
  assert.equal(image({}), 'worker:dev');
  // An earlier record only has the reference.
  assert.equal(image({ environment: undefined, base_image: undefined }), 'worker:dev');
  assert.deepEqual(settings, before);
});

test('a preparation is bound to the base, the choice and the image', () => {
  const { task, pinned } = accepted();
  assert.equal(matchesPreparation(task, pinned), true);
  assert.equal(matchesPreparation({ ...task, base: 'e'.repeat(40) }, pinned), false);
  assert.equal(matchesPreparation({ ...task, environment: undefined }, pinned), false);
  assert.equal(matchesPreparation({ ...task, input: { ...task.input, environment: 'other' } }, pinned), false);
  assert.equal(matchesPreparation(task, { ...pinned, environment: undefined }), false);
  const backend: Backend = { ...pinned.backend, image: 'web:next' };
  assert.equal(matchesPreparation(task, { ...pinned, backend }), false);
});

test('the formatter leaves a version alone that changes its rules', () => {
  const { pinned } = accepted();
  assert.equal(formatter(pinned, {}), undefined);
  const formatted = { ...pinned, environment: { image: 'web:stable', format: 'biome' as const } };
  assert.equal(formatter(formatted, { 'src/a.ts': file }), 'biome');
  assert.equal(formatter(formatted, { 'src/a.ts': file, 'web/biome.json': null }), undefined);
  assert.equal(formatter({ ...pinned, environment: undefined }, {}), undefined);
});

test('only the exit code of the wrapper reports an outdated image', () => {
  const cases: [string[], number, boolean][] = [
    [['sacty-npm', 'npm', 'run', 'typecheck'], 78, true],
    [['sacty-playwright', 'sacty-npm', 'playwright', 'test'], 78, true],
    [['sh', '-c', 'sacty-npm vitest run'], 78, true],
    [['sacty-npm', 'vitest', 'run'], 1, false],
    [['sacty-npm', 'vitest', 'run'], 0, false],
    [['node', '--test'], 78, false],
  ];
  for (const [command, exit, expected] of cases) {
    assert.equal(unprepared([check(['true']), check(command, exit)]), expected, command.join(' '));
  }
  assert.equal(unprepared([]), false);
});

test('the wrapper that the image installs is the one that is recognized', async (t) => {
  const docker = join(import.meta.dirname, '../../../../docker');
  const recipe = await readFile(join(docker, 'Dockerfile.npm'), 'utf8');
  const installed = /^COPY --chmod=0755 (\S+) \/usr\/local\/bin\/(\S+)$/m.exec(recipe);
  assert.ok(installed);
  const [, source, command] = installed;
  // A directory without package files differs from every image.
  const empty = await mkdtemp(join(tmpdir(), 'sacty-domain-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const { status } = spawnSync(process.execPath, [join(docker, source), 'true'], { cwd: empty });
  assert.equal(unprepared([check([command, 'true'], status ?? 0)]), true, `${command}: ${status}`);
});

test('the advice for an outdated image depends on who changed the packages', () => {
  const before = unpreparedProblem({});
  assert.equal(before.code, 'environment');
  assert.match(before.message, /source_paths/);
  assert.deepEqual(unpreparedProblem({ candidate: candidate('src/a.ts', 'docs/package.json.md') }), before);
  for (const path of ['package.json', 'package-lock.json', 'web/package.json']) {
    assert.match(unpreparedProblem({ candidate: candidate('src/a.ts', path) }).message, /対象ブランチ/, path);
  }
  const delta: Delta = { 'src/a.ts': file, 'package.json': file, 'web/package.json': null };
  assert.deepEqual(dependencyEdits(delta), { 'package.json': file, 'web/package.json': null });
});
