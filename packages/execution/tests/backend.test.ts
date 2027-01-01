import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { openBackend, openPublisher } from '../src/backend.js';
import { systemRunner } from '../src/cli.js';
import { DockerBackend } from '../src/docker.js';
import { HttpBackend } from '../src/http.js';
import { KubernetesBackend } from '../src/kubernetes.js';
import { image } from './support.js';

const secrets = (): Promise<string> => Promise.reject(new Error('unexpected access to a secret'));
const cluster = { kind: 'kubernetes', image, namespace: 'demo', kube_context: 'explicit' } as const;
const manager = { kind: 'manager', image, workspace: 'task', base_url: 'http://127.0.0.1:4782' } as const;

test('the settings select the backend without resolving a secret', () => {
  assert.ok(openBackend({ kind: 'docker', image }, secrets) instanceof DockerBackend);
  assert.ok(openBackend(cluster, secrets) instanceof KubernetesBackend);
  assert.ok(openBackend(manager, secrets) instanceof HttpBackend);
  assert.throws(() => openBackend({ kind: 'docker', image, network: 'host' }, secrets));
  assert.throws(() => openBackend({ kind: 'docker', image: '--privileged' }, secrets));
});

test('only a target that hosts workspaces can publish', () => {
  assert.equal(typeof openPublisher({ kind: 'docker', image, workspace: 'task' }, secrets), 'function');
  assert.equal(typeof openPublisher({ ...cluster, workspace: 'task' }, secrets), 'function');
  assert.equal(typeof openPublisher(manager, secrets), 'function');
  assert.throws(() => openPublisher({ kind: 'docker', image }, secrets), { code: 'configuration' });
  assert.throws(() => openPublisher(cluster, secrets), { code: 'configuration' });
});

test('a program only sees the listed variables', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-execution-'));
  const { PATH: path } = process.env;
  t.after(async () => {
    process.env['PATH'] = path;
    delete process.env['SACTY_SYNTHETIC'];
    await rm(dir, { recursive: true, force: true });
  });
  process.env['PATH'] = dir;
  process.env['SACTY_SYNTHETIC'] = 'synthetic';
  await assert.rejects(systemRunner('kubectl', ['version']), { code: 'configuration' });

  const program = join(dir, 'docker');
  await writeFile(program, '#!/bin/sh\necho "$LC_ALL:$SACTY_SYNTHETIC:$1"\necho problem >&2\nexit 3\n');
  await chmod(program, 0o700);
  const { stdout, stderr, code } = await systemRunner('docker', ['info']);
  assert.deepEqual([stdout.toString(), stderr, code], ['C::info\n', 'problem', 3]);
});
