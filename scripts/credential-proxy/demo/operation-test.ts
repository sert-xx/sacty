import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseConfig } from '@sacty/config/load';
import { launchOperation } from '@sacty/execution/operations';
import { runManager } from '../../../apps/manager/src/run.js';
import { parseArguments } from '../../../apps/manager/src/arguments.js';
import assert from 'node:assert/strict';
import { digest } from '@sacty/contracts/digest';
import type { Backend } from '@sacty/contracts/config';
import type { Invocation, Registration } from '@sacty/contracts/operations';
import { fieldDestination } from '@sacty/domain/operations';
import { systemRunner } from '@sacty/execution/cli';
import { localOperation } from '@sacty/execution/operations';
import { operationRunner } from '@sacty/integrations/operations/invoke';

const [mode, image, segment] = process.argv.slice(2);
assert.ok(image?.startsWith('sacty-probe-') && segment);
assert.ok(
  mode === 'kind'
    ? segment.startsWith('kind-sacty-probe-')
    : mode === 'docker' && segment.startsWith('sacty-probe-'),
);
const backend: Backend =
  mode === 'kind'
    ? { image, kind: 'kubernetes', namespace: 'default', kube_context: segment }
    : { image, kind: 'docker', network: segment };
const resource = 'http://127.0.0.1:14682/row/7';
const field = 'status';
const token = 'synthetic-operation-sample';
for (const route of ['standard', 'external', 'disabled'] as const) {
  const registration: Registration = {
    route,
    project: 'inventory',
    backend: 'demo',
    label: '在庫',
    effect: '公開',
    adapter: 'json-field',
    resource,
    field,
    ...(route === 'standard' && { secret: 'op://synthetic/stock/token' }),
    ...(route === 'external' && { proxy_image: image }),
  };
  let supplied = 0,
    received = 0;
  const operate = operationRunner(
    localOperation(
      async (ref) => {
        assert.equal(ref, 'op://synthetic/stock/token');
        supplied++;
        return token;
      },
      async (program, args, opts) => {
        const input = String(opts?.input ?? '');
        assert.ok(!JSON.stringify(args).includes(token));
        if (input.includes(token)) {
          assert.equal(args.at(-1), 'operation-proxy');
          received++;
        }
        if (args.at(-1) === 'operate') assert.ok(!input.includes('op://'));
        const result = await systemRunner(program, args, opts);
        assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token));
        return result;
      },
    ),
  );
  const call: Invocation = {
    route,
    action: 'replace',
    key: digest('one order'),
    connection: 'stock',
    destination: fieldDestination(resource, field),
    value: 'closed',
    before: { version: '"1"', value: 'open' },
    until: Date.now() + 180000,
  };
  const proof = await operate({ backend, registration }, call);
  assert.deepEqual(proof, { outcome: 'applied', reading: { value: 'closed', version: '"2"' } });
  assert.equal(supplied, route === 'standard' ? 1 : 0);
  assert.equal(received, supplied);
  if (route === 'standard' && backend.kind === 'docker') {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'op-'));
    const socket = join(directory, 'm', 'run.sock');
    const stop = new AbortController();
    const ready = Promise.withResolvers<string>();
    const config = parseConfig(
      `version: 1
defaults: {backend: manager}
projects:
  inventory: {source: notes}
providers:
  codex: {auth: {mode: subscription}}
backends:
  local: {kind: docker, workspace: task, image: '${image}', network: '${segment}'}
  manager: {kind: manager, workspace: task, image: '${image}', socket: '${socket}'}
operations:
  stock:
    project: inventory
    backend: manager
    label: "Stock"
    effect: "Update"
    route: standard
    adapter: json-field
    resource: ${resource}
    field: status
    secret: env:SACTY_PROBE_ROW
`,
      directory,
    );
    process.env.SACTY_PROBE_ROW = token;
    const running = runManager(
      config,
      parseArguments(['-backend', 'local']),
      stop.signal,
      { info: ready.resolve, warn: () => assert.fail() },
      {},
    );
    try {
      assert.equal(await Promise.race([ready.promise, running]), 'Sacty Manager ' + socket);
      const remote = operationRunner(
        launchOperation(async () => assert.fail('a controller does not resolve the secret of a manager')),
      );
      const location = { backend: config.backends!.manager!, registration: config.operations!.stock! };
      assert.deepEqual(await remote(location, call), proof);
      assert.deepEqual(await remote(location, { ...call, connection: 'unregistered' }), {
        outcome: 'not_sent',
      });
      console.log('PASS standard Manager via private socket · named registration only');
    } finally {
      stop.abort();
      await running;
      delete process.env.SACTY_PROBE_ROW;
      await rm(directory, { recursive: true, force: true });
    }
  }
  console.log('PASS runtime ' + mode + ' · ' + route + ' · conditional row patch and fresh read');
}
