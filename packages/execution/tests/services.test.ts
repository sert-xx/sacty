import assert from 'node:assert/strict';
import { ServiceSetupError } from '@sacty/contracts/backend';
import { test } from 'node:test';
import type { ApiSession } from '@sacty/contracts/services';
import { prepareServices, type Connections } from '../src/services.js';
import { matchesApiProxy, parsePod, podManifest, taskTarget } from '../src/pod.js';
import { request, attempt } from './http/support.js';

const url = 'https://sample.invalid/wiki';
const project = 'stock';
const spec = { ...attempt, stage: 'respond' } as const;
const site = { url, projects: [project] };
const setup: Connections = {
  sites: {
    wiki: { ...site, route: 'standard', token: 'env:ONE' },
    local: { ...site, route: 'external', proxy: 'http://127.0.0.1:2345/service' },
    direct: { ...site, route: 'disabled', token: 'env:TWO', email: 'u@example.test' },
  },
  secrets: async (ref) => 'fake-' + ref,
};
test('only the runtime-side proxy receives the standard credential, external proxies get none', async () => {
  const req = request(spec);
  req.input.mode = 'ask';
  req.input.services = Object.keys(setup.sites).map((name) => ({ name, project, url, write: name === 'wiki' }));
  const deliveries = new Map<string, ApiSession>();
  await prepareServices(req, setup, async (to, data) => {
    deliveries.set(to, JSON.parse(data.toString()));
  });
  const proxy = deliveries.get('api-proxy')!,
    worker = deliveries.get('worker')!;
  assert.deepEqual(
    proxy.connections.map((c) => c.name),
    ['wiki'],
  );
  assert.equal(proxy.connections[0].authorization, 'Bearer fake-env:ONE');
  assert.equal(worker.connections[0].authorization, undefined);
  assert.equal(worker.connections[1].authorization, undefined);
  assert.equal(worker.connections[1].proxy, setup.sites.local.proxy);
  assert.equal(
    worker.connections[2].authorization,
    'Basic ' + Buffer.from('u@example.test:fake-env:TWO').toString('base64'),
  );
  assert.equal(worker.expires, proxy.expires);
  assert.ok(!JSON.stringify(req).includes('fake-'));
});
test('missing and mismatched registrations cannot silently select a direct connection', async () => {
  const req = request(spec);
  for (const [name, scope, origin] of [
    ['wiki', project, url + '/other'],
    ['wiki', 'another', url],
    ['missing', project, url],
  ]) {
    req.input.services = [{ name, project: scope, url: origin, write: false }];
    for (const sites of [setup, undefined])
      await assert.rejects(
        prepareServices(req, sites, async () => assert.fail('nothing may be installed')),
        ServiceSetupError,
      );
  }
});
test('the Kubernetes sidecar and agent share only the Pod network', () => {
  for (const enabled of [false, true]) {
    const manifest = podManifest(taskTarget(spec), 'test', 1024, enabled) as {
      spec: { containers: { name: string; args: string[]; volumeMounts: { name: string }[] }[] };
    };
    const [worker, proxy] = manifest.spec.containers;
    if (!enabled) assert.equal(proxy, undefined);
    else {
      assert.equal(proxy.name, 'api-proxy');
      assert.equal(proxy.args[0], 'api-proxy');
      assert.notEqual(worker.volumeMounts[0].name, proxy.volumeMounts[0].name);
      assert.ok(!JSON.stringify(manifest).includes('TOKEN'));
      assert.equal(matchesApiProxy(taskTarget(spec), parsePod(manifest)), true);
      proxy.volumeMounts[0].name = 'scratch';
      assert.equal(matchesApiProxy(taskTarget(spec), parsePod(manifest)), false);
    }
  }
});

test('a missing credential fails before worker setup and never includes provider details', async () => {
  const req = request(spec);
  req.input.services = [{ name: 'wiki', project, url, write: true }];
  const configured = {
    ...setup,
    secrets: async () => {
      throw new Error('synthetic-private-error');
    },
  };
  await assert.rejects(
    prepareServices(req, configured, async () => assert.fail('no dispatch')),
    (error) => error instanceof ServiceSetupError && !error.message.includes('synthetic-private-error'),
  );
});
