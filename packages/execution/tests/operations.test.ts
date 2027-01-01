import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Location } from '@sacty/contracts/operations';
import { operationPod, checkPod, inPod } from '../src/operations/pod.js';

const location: Location = {
  backend: { kind: 'kubernetes', image: 'worker', namespace: 'dedicated' },
  registration: {
    route: 'external',
    adapter: 'json-field',
    resource: 'https://example.invalid/api',
    field: 'name',
    proxy_image: 'sidecar',
    project: 'stock',
    effect: 'none',
    backend: 'k8s',
    label: 'Stock',
  },
};
test('a lost create response cleans up only its marked Pod and supplies a uid precondition', async () => {
  let pod: ReturnType<typeof operationPod> | undefined;
  let removed = false;
  const lost = new Error('lost response');
  await assert.rejects(
    inPod(
      location,
      async () => assert.fail('no exec'),
      async (_program, args, opts) => {
        const output = (value: unknown) => ({
          stdout: Buffer.from(JSON.stringify(value)),
          stderr: '',
          code: 0,
        });
        if (args.includes('create')) {
          pod = JSON.parse(String(opts?.input));
          throw lost;
        }
        assert.ok(pod);
        if (args.includes('get')) return output({ ...pod, metadata: { ...pod.metadata, uid: 'expected' } });
        assert.ok(args.includes('delete'));
        assert.equal(JSON.parse(String(opts?.input)).preconditions.uid, 'expected');
        removed = true;
        return output({});
      },
    ),
    lost,
  );
  assert.ok(removed);
});

test('an operation checks both container identities, network and readiness before supplying a secret', () => {
  const manifest = operationPod(location, 'probe');
  const actual = {
    ...manifest,
    metadata: { ...manifest.metadata, uid: 'one' },
    status: {
      containerStatuses: manifest.spec.containers.map(({ name }) => ({ name, ready: true, restartCount: 0 })),
    },
  };
  checkPod(manifest, actual, 'one');
  for (const change of [
    { hostNetwork: true },
    { shareProcessNamespace: true },
    { automountServiceAccountToken: true },
    { ephemeralContainers: [{}] },
    { containers: manifest.spec.containers.slice(0, 1) },
  ])
    assert.throws(() => checkPod(manifest, { ...actual, spec: { ...actual.spec, ...change } }, 'one'));
  for (const change of [
    { image: 'other' },
    { args: ['elsewhere'] },
    { command: ['other'] },
    { volumeMounts: [] },
  ]) {
    const [worker, proxy] = manifest.spec.containers;
    assert.throws(() =>
      checkPod(
        manifest,
        { ...actual, spec: { ...actual.spec, containers: [worker, { ...proxy, ...change }] } },
        'one',
      ),
    );
  }
  assert.throws(() => checkPod(manifest, actual, 'two'));
  actual.status.containerStatuses[1]!.ready = false;
  assert.throws(() => checkPod(manifest, actual, 'one'));
});
