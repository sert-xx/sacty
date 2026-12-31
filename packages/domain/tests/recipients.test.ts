import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Auth, Config, ProviderName } from '@sacty/contracts/config';

import { recipientsOf } from '../src/recipients.js';
import { accepted } from './project/support.js';

const auth: Record<ProviderName, Auth> = {
  codex: { mode: 'openai-compatible', secret: 'private-ref', base_url: 'https://private.test/v1' },
  claude: { mode: 'subscription', secret: 'private-ref' },
};
const agentsOf = (provider: ProviderName): Config['agents'] => ({ lead: { provider }, author: { provider } });

/** Like the resolved settings, where the first provider starts and the other one is the alternate. */
function connected(...names: ProviderName[]): Config {
  const [agents = {}, alternates] = names.map((name) => agentsOf(name));
  const providers: Config['providers'] = {};
  for (const name of names) providers[name] = { auth: auth[name] };
  return { ...accepted().config, providers, agents, ...(alternates !== undefined && { alternates }) };
}

test('the recipients are those that a new request would be fixed to, in the same order', () => {
  const codex = { provider: 'codex', auth: 'openai-compatible' };
  const claude = { provider: 'claude', auth: 'subscription' };
  assert.deepEqual(recipientsOf(connected('codex', 'claude')), [codex, claude]);
  assert.deepEqual(recipientsOf(connected('codex')), [codex]);
  assert.deepEqual(recipientsOf(connected('claude')), [claude]);
  assert.deepEqual(recipientsOf(connected()), []);
});

test('nothing but the kind of a connection is told', () => {
  assert.doesNotMatch(JSON.stringify(recipientsOf(connected('codex', 'claude'))), /private|http|ref/);
});

test('simulated answers have no recipient, unless one image can start a real CLI', () => {
  const both = connected('codex', 'claude');
  const demo: Config['backends'] = { local: { kind: 'docker', image: 'sacty-v2-demo:dev' } };
  const simulated = { ...both, backends: demo, environments: undefined };
  assert.deepEqual(recipientsOf(simulated), []);

  const real: Config['backends'] = { ...demo, other: { kind: 'docker', image: 'worker:dev' } };
  assert.equal(recipientsOf({ ...simulated, backends: real }).length, 2);
  // An environment takes the place of the image of the backend.
  assert.equal(recipientsOf({ ...simulated, environments: { web: { image: 'web:stable' } } }).length, 2);
  const images = { local: 'web:stable' };
  assert.equal(recipientsOf({ ...simulated, environments: { web: { image: '', images } } }).length, 2);
  assert.deepEqual(recipientsOf({ ...simulated, environments: { web: { image: '' } } }), []);
});
