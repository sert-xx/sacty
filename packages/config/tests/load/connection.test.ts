import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Context } from '@sacty/contracts/config';

import { validateBackend } from '../../src/load.js';
import type { BackendFields } from '../../src/load.js';
import { base, edit, parse, rejects, sample, withDefaults } from './support.js';

const image = 'worker:test';
const manager: BackendFields = { kind: 'manager', image, workspace: 'task' };
const cluster: BackendFields = { kind: 'kubernetes', image, namespace: 'workers', kube_context: 'demo' };
const http: BackendFields = { kind: 'http', image, base_url: 'https://run.example/v1', secret: 'env:TOKEN' };

test('every kind of backend accepts its own fields', () => {
  for (const backend of [
    { kind: 'docker', image },
    { kind: 'docker', image, network: 'none', memory_mib: 128, workspace: 'task' },
    { kind: 'docker', image: `registry.example.com/team/worker@sha256:${'a'.repeat(64)}` },
    { ...cluster, memory_mib: 4096 },
    { ...manager, base_url: 'http://127.0.0.1:4782' },
    { ...manager, base_url: 'http://[::1]:65535' },
    { ...manager, socket: '/run/sacty/api.sock' },
    http,
    { ...http, base_url: 'http://127.0.0.1:4781' },
  ] satisfies BackendFields[]) {
    assert.doesNotThrow(() => validateBackend(backend), JSON.stringify(backend));
  }
});

test('the remote backends in the example can be uncommented and name a digest', async () => {
  const text = await readFile(new URL('../../../../examples/sacty-v2.yaml', import.meta.url), 'utf8');
  const { backends = {} } = parse(text.replace(/^ {2}# (?=(?:cluster|private):$| {2}[a-z_]+: \S+$)/gm, '  '));
  assert.deepEqual(Object.keys(backends), ['local', 'cluster', 'private']);
  for (const { image: used, kind } of Object.values(backends)) {
    assert.equal(/^[^@]+@sha256:/.test(used), kind !== 'docker', kind);
  }
});

test('a misplaced or unsafe field of a backend is rejected', () => {
  for (const backend of [
    { kind: '', image },
    { kind: 'podman', image },
    { kind: 'docker', image: '' },
    { kind: 'docker', image: '--privileged' },
    { kind: 'docker', image, network: 'host' },
    { kind: 'docker', image, memory_mib: 127 },
    { kind: 'docker', image, memory_mib: 128.5 },
    { kind: 'docker', image, workspace: 'shared' },
    { kind: 'docker', image, secret: 'env:TOKEN' },
    { kind: 'docker', image, namespace: 'workers' },
    { kind: 'docker', image, socket: '/run/sacty/api.sock' },
    { ...cluster, network: 'none' },
    { ...cluster, kube_context: '' },
    { ...cluster, kube_context: '--kubeconfig' },
    { ...cluster, namespace: 'Workers' },
    manager,
    { kind: 'manager', image, base_url: 'http://127.0.0.1:4782' },
    { ...manager, base_url: 'http://127.0.0.1:4782', socket: '/run/sacty/api.sock' },
    { ...manager, base_url: 'http://127.0.0.1:4782/' },
    { ...manager, base_url: 'http://localhost:4782' },
    { ...manager, base_url: 'http://127.0.0.1:65536' },
    { ...manager, base_url: 'http://127.0.0.1' },
    { ...manager, base_url: 'http://127.0.0.1:4782', memory_mib: 256 },
    { ...manager, socket: 'api.sock' },
    { ...manager, socket: '/run/../api.sock' },
    { ...manager, socket: '/run/api' },
    { ...http, workspace: 'task' },
    { ...http, secret: '' },
    { ...http, base_url: 'http://run.example' },
  ] satisfies BackendFields[]) {
    assert.throws(() => validateBackend(backend), Error, JSON.stringify(backend));
  }
});

test('the length of a socket is measured in bytes', () => {
  const socket = `${'あ'.repeat(32)}x.sock`;
  validateBackend({ ...manager, socket: `/${socket}` });
  assert.throws(() => validateBackend({ ...manager, socket: `/x${socket}` }), /103 バイト/);
});

test('a socket starts at the file and an error names the backend', () => {
  const text = edit(
    sample,
    'local: {kind: docker, image: worker:test}',
    'local: {kind: manager, workspace: task, image: worker:test, socket: ../run/api.sock}',
  );
  assert.equal(parse(text).backends?.['local']?.socket, '/srv/run/api.sock');
  rejects(edit(sample, 'kind: docker', 'kind: kubernetes'), /backends\.local: namespace/);
});

const withContexts = (contexts: string): string =>
  `${withDefaults('context: team')}contexts:\n  team:\n    ${contexts}\n`;

function team(contexts: string): Context {
  const context = parse(withContexts(contexts)).contexts?.['team'];
  assert.ok(context);
  return context;
}

test('directories and Git layers are written out in full', () => {
  assert.deepEqual(team('layers: [shared, /etc/rules]\n    stages: {review: [./review]}'), {
    layers: [`${base}/shared`, '/etc/rules'],
    stages: { review: [`${base}/review`] },
  });
  const layer = (fields: string) => team(`git: [{name: app, ${fields}}]`).git?.[0];
  assert.deepEqual(layer('path: target, directory: .sacty, ref: main, write: direct'), {
    name: 'app',
    path: `${base}/target`,
    directory: '.sacty',
    ref: 'refs/heads/main',
    write: 'direct',
  });
  assert.deepEqual(layer('github: example/org, directory: ., write: pull_request'), {
    name: 'app',
    github: 'example/org',
    ref: 'refs/heads/main',
    write: 'pull_request',
  });
  // The place that docs/context.md recommends.
  assert.equal(layer('path: target, directory: .sacty/v2')?.directory, '.sacty/v2');
  // YAML reads a commit without letters as a number.
  assert.equal(layer(`path: target, ref: ${'1'.repeat(40)}`)?.ref, '1'.repeat(40));
  assert.equal(layer('path: target, ref: refs/tags/1.0')?.ref, 'refs/tags/1.0');
});

test('unsafe contexts are rejected', () => {
  for (const fields of [
    'extends: [team]',
    'extends: [missing]',
    'layers: [.ssh]',
    `layers: [${Array(13).fill('rules').join()}]`,
    'stages: {verify: [rules]}',
    'allow: {services: [bad name]}',
    'git: [{name: app}]',
    'git: [{path: target}]',
    'git: [{name: app, path: target, github: example/org}]',
    'git: [{name: app, github: /other/repo}]',
    'git: [{name: app, path: target, stage: verify}]',
    'git: [{name: app, path: target, directory: .sacty/../other}]',
    'git: [{name: app, path: target, directory: .sacty-v2}]',
    'git: [{name: app, path: target, ref: --upload-pack}]',
    'git: [{name: app, path: target, ref: refs/pull/27/head}]',
    'git: [{name: app, path: target, ref: refs/tags/1.0, write: direct}]',
    'git: [{name: app, path: target, write: pull_request}]',
    'git: [{name: app, path: target}, {name: app, path: other}]',
    'extends: [parent]\n    layers: [rules]\n  parent:\n    git: [{name: app, path: target}]',
  ]) {
    rejects(withContexts(fields), /contexts/);
  }
});

test('decisions of a project cannot become common rules', async (t) => {
  const shared = (owner: string, other: string, directory: string): string =>
    withContexts(
      `git: [{name: base, ${owner}, directory: .sacty, decisions: true}]\n  other:\n    git: [{name: alias, ${other}, directory: ${directory}}]`,
    );
  const [owner, other] = ['github: Example/product', 'github: example/Product.git'];
  for (const directory of ['.sacty/decisions', '.sacty/decisions/app', '.sacty/decisions/app/child']) {
    rejects(shared(owner, other, directory), /層 alias/);
  }
  assert.ok(parse(shared(owner, other, '.sacty/decisions-old')));
  assert.ok(parse(shared(owner, 'github: example/other', '.sacty/decisions')));

  const dir = await mkdtemp(join(tmpdir(), 'sacty-contexts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const place = (name: string): string => `path: ${JSON.stringify(join(dir, name))}`;
  await mkdir(join(dir, 'product'));
  await mkdir(join(dir, 'separate'));
  await symlink(join(dir, 'product'), join(dir, 'link'));
  rejects(shared(place('product'), place('link'), '.sacty/decisions'), /層 alias/);
  assert.ok(parse(shared(place('product'), place('separate'), '.sacty/decisions')));
});
