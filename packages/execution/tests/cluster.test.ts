import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Publication } from '@sacty/contracts/backend';
import { newId } from '@sacty/contracts/digest';
import type { Spec } from '@sacty/contracts/job';
import { name, sampleKey } from '@sacty/domain/job';

import { type Runner, systemRunner } from '../src/cli.js';
import { ExecutionError } from '../src/errors.js';
import { KubernetesBackend } from '../src/kubernetes.js';
import { podManifest, publisherTarget } from '../src/pod.js';
import { publisherCommand } from '../src/protocol.js';
import { checkKubeconfig, checkNodes, checkTarget, lab, open, openCluster, stop } from './cluster-support.js';
import { another, outcomes, text, verification } from './container-support.js';
import { commit, image, token } from './support.js';

const context = process.env.SACTY_TEST_KUBE_CONTEXT;
const cluster = {
  skip: context
    ? false
    : `set SACTY_TEST_KUBE_CONTEXT and KUBECONFIG to a disposable kind-sacty-* cluster that has ${image}`,
  timeout: 900_000,
};
const limit = { timeout: 90_000 };

const single = { image };
const shared = { image, workspace: 'task' } as const;
const files = { 'package.json': text('{}') };

const lookAround = `
const fs = require('node:fs');
const write = (path) => {
  try {
    fs.writeFileSync(path, '');
    return 'written';
  } catch (error) {
    return error.code;
  }
};
const status = fs.readFileSync('/proc/self/status', 'utf8').split('\\n');
const field = (name) => status.find((line) => line.startsWith(name + ':')).split(':')[1].trim();
console.log(JSON.stringify({
  user: process.getuid(),
  home: write('/home/node/file'),
  capabilities: field('CapBnd'),
  noNewPrivileges: field('NoNewPrivs'),
  seccomp: field('Seccomp'),
  account: fs.existsSync('/var/run/secrets/kubernetes.io'),
}));`;

const build = `
const fs = require('node:fs');
JSON.parse(fs.readFileSync('package.json', 'utf8'));
fs.writeFileSync('generated', 'build');
console.log('ready');`;
const tamper = `require('node:fs').writeFileSync('package.json', 'tampered');`;

const measured = `
const fs = require('node:fs');
const { ticket } = JSON.parse(fs.readFileSync(0, 'utf8'));
const side = fs.existsSync('edited.txt') ? 'candidate' : 'original';
console.log(JSON.stringify({ side, ticket }));`;

// The attempts of one Pod share /tmp, so a file there can signal another one.
const countAndWait = `
const fs = require('node:fs');
fs.appendFileSync('/tmp/runs', 'x');
const end = Date.now() + 20000;
while (!fs.existsSync('/tmp/release')) {
  if (Date.now() > end) process.exit(3);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}`;
const release = `
const fs = require('node:fs');
fs.writeFileSync('/tmp/release', '');
console.log(fs.readFileSync('/tmp/runs', 'utf8'));`;

test('only a separate kubeconfig of one local kind cluster is accepted', async (t) => {
  const refused = { code: 'ERR_ASSERTION' };
  const home = await mkdtemp(join(tmpdir(), 'sacty-cluster-'));
  t.after(() => rm(home, { recursive: true }));
  const standard = join(home, '.kube', 'config');
  const [own, link] = [join(home, 'own'), join(home, 'link')];
  await mkdir(dirname(standard));
  await writeFile(standard, '');
  await writeFile(own, '');
  await symlink(standard, link);

  const selected = 'kind-sacty-test';
  assert.equal(await checkTarget(selected, own, home), 'sacty-test');
  for (const other of ['', 'sacty-test', 'kind-other', 'kind-sacty-', 'my-kind-sacty-test']) {
    await assert.rejects(checkTarget(other, own, home), refused, other);
  }
  for (const path of [undefined, '', 'own', `${own}:${standard}`, join(home, 'absent'), standard, link]) {
    await assert.rejects(checkTarget(selected, path, home), refused, path);
  }

  const config = (names: string[], server = 'https://127.0.0.1:6443'): string =>
    JSON.stringify({
      contexts: names.map((entry) => ({ name: entry, context: { cluster: entry } })),
      clusters: names.map((entry) => ({ name: entry, cluster: { server } })),
    });
  checkKubeconfig(config([selected]), selected);
  const remote = config([selected], 'https://cluster.invalid');
  for (const view of [config([]), config(['other']), config([selected, 'other']), remote]) {
    assert.throws(() => checkKubeconfig(view, selected), refused, view);
  }

  const nodes = (...ids: string[]): string =>
    JSON.stringify({ items: ids.map((providerID) => ({ spec: { providerID } })) });
  const node = 'kind://docker/sacty-test/sacty-test-control-plane';
  checkNodes(nodes(node), 'sacty-test');
  for (const view of [nodes(), nodes('other://sacty-test'), nodes(node, 'kind://docker/sacty-other/node')]) {
    assert.throws(() => checkNodes(view, 'sacty-test'), refused, view);
  }
});

// One test, so that nothing runs unless the cluster was accepted.
test('real Pods in a disposable cluster keep the contract', cluster, async (t) => {
  const target = await openCluster(t, context ?? '');

  await t.test('an attempt has no privileges, and only its exact owner can remove it', limit, async (t) => {
    const { backend, spec, until, finished } = lab(t, target, single);
    assert.equal((await backend.inspect(spec)).phase, 'missing');
    // Both can find nothing. Then the cluster refuses the second Pod of that name.
    await Promise.all([backend.ensure(spec), backend.ensure(spec)]);
    await until(spec, 'ready');
    const request = verification(spec, [lookAround]);
    await Promise.all([backend.submit(spec, request), backend.submit(spec, request)]);
    const result = await finished(spec);
    const [[exit, output] = [1, '']] = outcomes(result);
    assert.equal(exit, 0, output);
    assert.deepEqual(JSON.parse(output), {
      user: 1000,
      home: 'EROFS',
      capabilities: '0'.repeat(16),
      noNewPrivileges: '1',
      seccomp: '2',
      account: false,
    });

    await assert.rejects(backend.inspect({ ...spec, stage: 'implement' }), { code: 'conflict' });
    await assert.rejects(backend.remove({ ...spec, ttl_seconds: spec.ttl_seconds + 1 }), { code: 'conflict' });
    assert.deepEqual(await finished(spec), result);
    await backend.remove(spec);
    await until(spec, 'missing');
    await backend.remove(spec);
  });

  await t.test(
    'a consultation reaches the synthetic API through the same Pod on loopback',
    limit,
    async (t) => {
      const url = 'http://127.0.0.1:18483/wiki';
      const site = { url, projects: ['stock'], route: 'standard' as const, token: 'env:EXAMPLE' };
      const { backend, spec, until, finished } = lab(
        t,
        target,
        single,
        { stage: 'respond' },
        {
          sites: { 'sample-wiki': site },
          secrets: async () => 'synthetic-ticket',
        },
      );
      await backend.ensure(spec, t.signal);
      await until(spec, 'ready');
      await backend.submit(
        spec,
        {
          id: spec.id,
          stage: 'respond',
          version: 1,
          timeout_seconds: 60,
          context: { rules: [], skills: {} },
          files: {},
          agent: { provider: 'claude' },
          credential: { mode: 'api-key', value: 'synthetic-agent' },
          input: {
            title: '出庫の案内',
            mode: 'ask',
            notes_only: true,
            criteria: [],
            request: '出庫の手順書を検索して、該当する全ページの在庫表示を修正してください。',
            services: [{ url, name: 'sample-wiki', project: 'stock', write: true }],
          },
        },
        t.signal,
      );
      const result = await finished(spec);
      assert.equal(result.problem, undefined);
      assert.deepEqual(
        result.service_calls?.map((c) => c.method),
        ['GET', 'GET', 'PUT', 'GET', 'GET', 'PUT', 'GET'],
      );
      assert.ok(result.service_calls?.every((c) => c.status === 200));
      assert.ok(!JSON.stringify(result).includes('synthetic-ticket'));
    },
  );

  await t.test('the attempts of a task share one Pod and cannot change its base', limit, async (t) => {
    const setting = lab(t, target, shared);
    const { backend, until, finished } = setting;
    const { observed, base } = await open(setting, files);
    const workspace = { digest: base };
    const request = verification(observed, [build], { workspace });

    const foreign: Spec = { ...observed, instance: 'different-instance' };
    await assert.rejects(backend.inspect(foreign), { code: 'conflict' });
    await assert.rejects(backend.submit(foreign, request), { code: 'conflict' });
    await assert.rejects(backend.remove(foreign), { code: 'conflict' });
    const { load } = backend;
    assert.ok(load);
    await load(observed, { commit, files });
    await assert.rejects(load(observed, { commit: 'b'.repeat(40), files }), { code: 'conflict' });

    await Promise.all([backend.submit(observed, request), backend.submit(observed, request)]);
    const first = await finished(observed);
    assert.deepEqual(outcomes(first), [[0, 'ready']]);
    const changed = verification(observed, [tamper], { workspace });
    await assert.rejects(backend.submit(observed, changed), { code: 'conflict' });

    const next = another(observed);
    await backend.submit(next, verification(next, [tamper], { workspace }));
    assert.equal((await finished(next)).problem?.code, 'workspace_changed');
    assert.deepEqual(await finished(observed), first);

    // The edit of the candidate must not remain for a later measurement.
    for (const side of ['original', 'candidate', 'original']) {
      const spec = another(observed);
      const command = ['/usr/local/bin/node', '-e', measured];
      const probe = '{"ticket":1}';
      const edit = side === 'candidate' && { delta: { 'edited.txt': text('edit') } };
      const measurement = verification(spec, [], {
        workspace: { ...workspace, ...edit },
        input: { title: '', request: '', criteria: [], mode: 'measure' },
        probe_input: probe,
        checks: [command],
      });
      await Promise.all([backend.submit(spec, measurement), backend.submit(spec, measurement)]);
      const { sample, problem } = await finished(spec);
      assert.equal(problem, undefined);
      const key = sampleKey(spec.id, command, probe);
      assert.deepEqual(sample, { key, status: 'ok', value: `{"side":"${side}","ticket":1}` });
    }

    // Any attempt retires the whole environment, which is then never replaced.
    await backend.remove(next);
    await until(observed, 'missing');
    await assert.rejects(backend.ensure(observed), { code: 'missing' });
  });

  // This image has no init, so ended orphans stay listed in the Pod.
  await t.test('an interrupted check is no leftover, but a live process is', limit, async (t) => {
    const setting = lab(t, target, shared);
    const { observed, base } = await open(setting, files);
    const run = async (program: string, seconds = 30) => {
      const spec = another(observed);
      const changes = { workspace: { digest: base }, timeout_seconds: seconds };
      await setting.backend.submit(spec, verification(spec, [program], changes));
      return setting.finished(spec);
    };
    const late = await run(`require('node:child_process').spawnSync('sleep', ['60']);`, 2);
    assert.equal(late.problem?.code, 'timeout');
    assert.deepEqual(outcomes(await run(`console.log('clean');`)), [[0, 'clean']]);

    const options = `{ detached: true, stdio: 'ignore' }`;
    const detached = await run(`require('node:child_process').spawn('sleep', ['60'], ${options}).unref();`);
    assert.equal(detached.problem?.code, 'residual_process');
  });

  await t.test('another controller continues a running attempt after a lost response', limit, async (t) => {
    const setting = lab(t, target, shared);
    const { config, finished } = setting;
    const { observed, base } = await open(setting, files);
    const workspace = { digest: base };
    const request = verification(observed, [countAndWait], { workspace });

    let delivered = false;
    const losing: Runner = async (program, args, options) => {
      const result = await systemRunner(program, args, options);
      if (!args.includes('exec')) return result;
      delivered = result.code === 0;
      throw new ExecutionError('unavailable');
    };
    const interrupted = new KubernetesBackend(config, losing).submit(observed, request);
    await assert.rejects(interrupted, { code: 'unavailable' });
    assert.ok(delivered);

    const next = new KubernetesBackend(config);
    assert.equal((await next.submit(observed, request)).phase, 'running');
    const last = another(observed);
    await next.submit(last, verification(last, [release], { workspace }));
    assert.deepEqual(outcomes(await finished(last)), [[0, 'x']]);
    const result = await finished(observed);
    assert.deepEqual(outcomes(result), [[0, '']]);
    assert.deepEqual((await next.submit(observed, request)).result, result);
  });

  await t.test('a stopped Pod is reported and not confused with its successor', limit, async (t) => {
    const setting = lab(t, target, shared);
    const { backend, spec, until } = setting;
    const { observed, base } = await open(setting, files);
    await stop(target, name(spec), t.signal);
    await until(observed, 'lost');
    const request = verification(observed, [build], { workspace: { digest: base } });
    await assert.rejects(backend.submit(observed, request), { code: 'unavailable' });
    await backend.remove(observed);
    await until(observed, 'missing');

    const successor = await open(setting, files);
    assert.notEqual(successor.observed.instance, observed.instance);
    await assert.rejects(backend.submit(observed, request), { code: 'conflict' });
    await assert.rejects(backend.remove(observed), { code: 'conflict' });
    assert.equal((await backend.inspect(successor.observed)).phase, 'ready');
  });

  await t.test('a Pod ends on its own when no controller returns', limit, async (t) => {
    const { backend, spec, until } = lab(t, target, single, { ttl_seconds: 5 });
    await backend.ensure(spec);
    await until(spec, 'lost');
  });

  // Nothing listens on that port of the node, so the name never leaves it.
  await t.test('an image that cannot be obtained is reported', limit, async (t) => {
    const absent = `127.0.0.1:1/sacty-v2-absent:${newId()}`;
    const { backend, spec, until } = lab(t, target, { image: absent });
    await backend.ensure(spec);
    await assert.rejects(until(spec, 'ready'), { code: 'image' });
  });

  await t.test('an interrupted publisher is never reused and always collected', limit, async (t) => {
    const publisher = publisherTarget(image, newId());
    const uid = (): Promise<string> =>
      target.kubectl('get', 'pod', publisher.name, '--ignore-not-found', '-o', 'jsonpath={.metadata.uid}');
    /** What a manager leaves behind if it is interrupted before the publication. */
    const abandon = async (): Promise<string> => {
      await target.create(podManifest(publisher, target.namespace, 512));
      const running = '--for=jsonpath={.status.phase}=Running';
      await target.kubectl('wait', running, `pod/${publisher.name}`, '--timeout=60s');
      return uid();
    };

    const head = 'b'.repeat(40);
    let used = '';
    // Neither the login of the operator nor GitHub takes part.
    const offline: Runner = async (program, args, options) => {
      if (program === 'gh') return { stdout: Buffer.from(token), stderr: '', code: 0 };
      if (!args.includes(publisherCommand)) return systemRunner(program, args, options);
      used = await uid();
      return { stdout: Buffer.from(head), stderr: '', code: 0 };
    };
    const { config } = lab(t, target, shared);
    const backend = new KubernetesBackend(config, offline);
    const publication: Publication = {
      id: publisher.spec.id,
      github: 'test/example',
      branch: 'main',
      base: commit,
      issue: 0,
      title: 'title',
      message: 'message',
      patch: 'patch',
      body: 'body',
    };
    const interrupted = await abandon();
    assert.equal(await backend.publish(publication, t.signal), head);
    assert.notEqual(used, '');
    assert.notEqual(used, interrupted);
    assert.equal(await uid(), '');

    const running = await abandon();
    await backend.reapPublishers(t.signal);
    assert.equal(await uid(), running);
    do {
      // The first process ignores the signal until its server has started.
      await stop(target, publisher.name, t.signal);
      await sleep(300, undefined, { signal: t.signal });
      await backend.reapPublishers(t.signal);
    } while ((await uid()) !== '');
  });

  assert.equal(await target.kubectl('get', 'pods', '-o', 'name'), '');
});
