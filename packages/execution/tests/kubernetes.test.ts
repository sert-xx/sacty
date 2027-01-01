import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Publication } from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Spec } from '@sacty/contracts/job';

import { KubernetesBackend } from '../src/kubernetes.js';
import { podManifest, publisherTarget, taskTarget } from '../src/pod.js';
import type { Target } from '../src/pod.js';
import { request } from './http/support.js';
import {
  attempt,
  attemptId,
  commit,
  fakeRunner,
  image,
  inputJson,
  runtimeId,
  token,
  workspace,
} from './support.js';
import type { Call } from './support.js';

const single: BackendConfig = { kind: 'kubernetes', image, namespace: 'demo', kube_context: 'explicit' };
const shared: BackendConfig = { ...single, workspace: 'task' };
const head = 'b'.repeat(40);

interface Observed {
  uid?: string;
  deletionTimestamp?: string;
  phase?: string;
  containerStatuses?: object[];
}

/** The answer of the cluster for a Pod that was created from the manifest. */
function pod(target: Target, { uid = 'uid-1', deletionTimestamp, ...status }: Observed = {}): object {
  const created = podManifest(target, 'demo', 2048) as { metadata: object };
  return { ...created, metadata: { ...created.metadata, uid, deletionTimestamp }, status };
}

function command({ args }: Call): string {
  return args[args.indexOf('--request-timeout=140s') + 1] ?? '';
}

test('a Pod has no cluster access and is never restarted', () => {
  const text = JSON.stringify(podManifest(taskTarget(attempt), 'demo', 4096));
  for (const part of [
    '"restartPolicy":"Never"',
    '"activeDeadlineSeconds":90',
    '"automountServiceAccountToken":false',
    '"allowPrivilegeEscalation":false',
    '"readOnlyRootFilesystem":true',
    '"runAsNonRoot":true',
    '"drop":["ALL"]',
    '"memory":"4096Mi"',
    `"args":["serve","${attemptId}","verify","90"]`,
  ]) {
    assert.ok(text.includes(part), part);
  }
  assert.doesNotMatch(text, /hostPath|GH_TOKEN|GITHUB_TOKEN|secret/);
  const remote = JSON.stringify(podManifest(taskTarget({ ...workspace, remote: true }), 'demo', 2048));
  assert.ok(remote.includes(`"args":["runtime","${runtimeId}","github-stdin","900"]`));
  assert.throws(() => new KubernetesBackend({ kind: 'kubernetes', image, namespace: 'demo' }), {
    code: 'configuration',
  });
});

test('ensure accepts a concurrent creation and reports known causes only', async () => {
  let created = false;
  const { run, calls } = fakeRunner((call) => {
    if (command(call) === 'get') return { stdout: created ? JSON.stringify(pod(taskTarget(attempt))) : '' };
    created = true;
    return { code: 1, stderr: 'Error from server (AlreadyExists): pods already exists' };
  });
  await new KubernetesBackend(single, run).ensure(attempt);
  assert.deepEqual(calls.map(command), ['get', 'create', 'get']);
  assert.ok(calls.every(({ line }) => line.startsWith('kubectl --context explicit --namespace demo ')));

  for (const [stderr, code] of [
    ['connection refused', 'unavailable'],
    ['Error from server (Forbidden): pods is forbidden', 'access'],
    ['error: context "explicit" does not exist', 'configuration'],
  ] as const) {
    const failing = fakeRunner(() => ({ code: 1, stderr: `${stderr} ${token}` }));
    await assert.rejects(new KubernetesBackend(single, failing.run).ensure(attempt), (error: Error) => {
      assert.ok('code' in error && error.code === code, stderr);
      assert.doesNotMatch(error.message, /synthetic/);
      return true;
    });
  }
});

test('the state of a Pod explains why an attempt does not run', async () => {
  const waiting = (reason: string): Observed => ({
    phase: 'Pending',
    containerStatuses: [{ name: 'worker', state: { waiting: { reason } } }],
  });
  const ended = (name: string): Observed => ({
    phase: 'Failed',
    containerStatuses: [{ name, state: { terminated: { reason: 'OOMKilled' } } }],
  });
  const inspect = (observed?: Observed): Promise<unknown> => {
    const stdout = observed === undefined ? '' : JSON.stringify(pod(taskTarget(attempt), observed));
    return new KubernetesBackend(single, fakeRunner(() => ({ stdout })).run).inspect(attempt);
  };
  const id = attemptId;
  assert.deepEqual(await inspect(), { id, phase: 'missing' });
  assert.deepEqual(await inspect(waiting('ContainerCreating')), { id, phase: 'starting' });
  assert.deepEqual(await inspect(ended('worker')), { id, phase: 'lost', observed_reason: 'oom' });
  assert.deepEqual(await inspect(ended('other')), { id, phase: 'lost' });
  const deleting = { phase: 'Running', deletionTimestamp: '2030-01-01T00:00:00Z' };
  assert.deepEqual(await inspect(deleting), { id, phase: 'lost' });
  await assert.rejects(inspect(waiting('ImagePullBackOff')), { code: 'image' });
  await assert.rejects(inspect(waiting('CreateContainerConfigError')), { code: 'configuration' });
});

test('a running Pod adds its identity, and a successor is never used', async () => {
  const id = attemptId;
  const replies = [
    { code: 1, stderr: 'error: container not found ("worker")' },
    { stdout: JSON.stringify({ status: { id, phase: 'ready' } }) },
    { stdout: JSON.stringify({ status: { id, phase: 'running' } }) },
  ];
  let phase = 'Pending';
  const { run, calls } = fakeRunner((call) =>
    command(call) === 'exec'
      ? (replies.shift() ?? {})
      : { stdout: JSON.stringify(pod(taskTarget(workspace), { phase })) },
  );
  const backend = new KubernetesBackend(shared, run);
  assert.deepEqual(await backend.inspect(workspace), { id, phase: 'starting' });
  // The Pod runs, but its runtime does not answer yet.
  phase = 'Running';
  assert.deepEqual(await backend.inspect(workspace), { id, phase: 'starting', instance: 'uid-1' });
  assert.deepEqual(await backend.inspect(workspace), { id, phase: 'ready', instance: 'uid-1' });
  const observed: Spec = { ...workspace, instance: 'uid-1' };
  const submitted = await backend.submit(observed, request(observed));
  assert.deepEqual(submitted, { id, phase: 'running', instance: 'uid-1' });

  const successor: Spec = { ...workspace, instance: 'uid-2' };
  await assert.rejects(backend.inspect(successor), { code: 'conflict' });
  await assert.rejects(backend.submit(successor, request(successor)), { code: 'conflict' });
  assert.equal(calls.filter((call) => command(call) === 'exec').length, 3);
});

test('remove only deletes the observed Pod', async () => {
  const observed: Spec = { ...workspace, instance: 'uid-1' };
  const { run, calls } = fakeRunner((call) =>
    command(call) === 'get' ? { stdout: JSON.stringify(pod(taskTarget(workspace))) } : {},
  );
  await new KubernetesBackend(shared, run).remove(observed);
  const deletion = calls.at(-1);
  assert.ok(deletion);
  assert.match(
    deletion.line,
    new RegExp(`delete --raw /api/v1/namespaces/demo/pods/sacty-v2-${runtimeId} -f -$`),
  );
  assert.deepEqual(inputJson(deletion), {
    apiVersion: 'v1',
    kind: 'DeleteOptions',
    preconditions: { uid: 'uid-1' },
    gracePeriodSeconds: 1,
  });

  for (const found of [
    pod(taskTarget(workspace), { uid: 'uid-2' }),
    pod(taskTarget({ ...workspace, image: 'other' })),
    { metadata: { uid: 'uid-1' } },
  ]) {
    const foreign = fakeRunner(() => ({ stdout: JSON.stringify(found) }));
    await assert.rejects(new KubernetesBackend(shared, foreign.run).remove(observed), { code: 'conflict' });
    assert.equal(foreign.calls.length, 1);
  }
});

test('a source login is only sent when the same Pod asks for it', async () => {
  const remote: Spec = { ...workspace, remote: true };
  const source = { commit, github: 'test/example', files: null };
  const manifest = { commit, entries: {} };
  for (const replaced of [false, true]) {
    let uid = 'uid-1';
    const { run, calls } = fakeRunner((call) => {
      assert.ok(!call.line.includes(token));
      if (call.program === 'gh') {
        if (replaced) uid = 'uid-2';
        return { stdout: `${token}\n` };
      }
      if (command(call) === 'get') {
        return { stdout: JSON.stringify(pod(taskTarget(remote), { uid, phase: 'Running' })) };
      }
      const { bootstrap } = inputJson(call) as { bootstrap?: string };
      if (bootstrap === undefined) return { stdout: '{"error":"need_bootstrap"}' };
      assert.equal(Buffer.from(bootstrap, 'base64').toString(), token);
      return { stdout: JSON.stringify({ manifest }) };
    });
    const { load } = new KubernetesBackend(shared, run);
    assert.ok(load);
    if (replaced) await assert.rejects(load(remote, source), { code: 'conflict' });
    else assert.deepEqual(await load(remote, source), manifest);
    assert.equal(calls.filter((call) => command(call) === 'exec').length, replaced ? 1 : 2);
  }
});

const publication: Publication = {
  id: attemptId,
  github: 'test/example',
  branch: 'main',
  base: commit,
  issue: 1,
  title: 'title',
  message: 'message',
  patch: 'patch',
  body: 'body',
};

test('a publication uses a new Pod and always removes it', async () => {
  const target = publisherTarget(image, attemptId);
  assert.equal(target.name, `sacty-v2-git-${attemptId}`);
  const replies = [
    { reply: { stdout: `${head}\n` }, code: undefined },
    { reply: { code: 1, stderr: token }, code: 'unavailable' },
    { reply: { code: 1, stdout: '{"error":"refused"}\n' }, code: 'refused' },
  ];
  for (const { reply, code } of replies) {
    // An interrupted publisher is still there.
    let uid: string | undefined = 'uid-old';
    const { run, calls } = fakeRunner((call) => {
      assert.ok(!call.line.includes(token));
      if (call.program === 'gh') return { stdout: token };
      switch (command(call)) {
        case 'get':
          return { stdout: uid === undefined ? '' : JSON.stringify(pod(target, { uid, phase: 'Running' })) };
        case 'create':
          uid = 'uid-new';
          return {};
        case 'delete':
          uid = undefined;
          return {};
        default:
          if (call.line.endsWith('sacty-runtime runtime-exchange')) {
            return { stdout: JSON.stringify({ status: { id: attemptId, phase: 'ready' } }) };
          }
          assert.equal(uid, 'uid-new');
          assert.match(call.line, /-- timeout 120 \/usr\/local\/bin\/sacty-github --github-stdin$/);
          assert.deepEqual(inputJson(call), { ...publication, bootstrap: token });
          return reply;
      }
    });
    const published = new KubernetesBackend(shared, run).publish(publication);
    if (code === undefined) assert.equal(await published, head);
    else await assert.rejects(published, { code });
    assert.equal(uid, undefined);
    assert.equal(calls.filter((call) => command(call) === 'delete').length, 2);
  }
});

test('reaping leaves running and foreign Pods alone', async () => {
  const [finished, running, foreign] = ['3', '4', '5'].map((digit) => publisherTarget(image, digit.repeat(32)));
  assert.ok(finished && running && foreign);
  const deleted: string[] = [];
  const items = [
    pod(finished, { phase: 'Succeeded' }),
    pod(running, { phase: 'Running' }),
    pod({ ...foreign, name: 'unrelated' }, { phase: 'Failed' }),
  ];
  const { run } = fakeRunner((call) => {
    if (command(call) === 'delete') {
      deleted.push(call.line);
      return {};
    }
    if (call.args.includes('pods')) return { stdout: JSON.stringify({ items }) };
    return { stdout: deleted.length > 0 ? '' : JSON.stringify(items[0]) };
  });
  await new KubernetesBackend(shared, run).reapPublishers();
  assert.equal(deleted.length, 1);
  assert.ok(deleted[0]?.includes(finished.name));
});
