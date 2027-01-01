import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import type { Agent, AgentRole, Provider } from '@sacty/contracts/config';
import { agentStands, shippedAgents } from '@sacty/domain/project/grant';

import { builtinAgent, builtinAgents, builtinAlternates, builtinDefaults } from '../src/builtin.js';

const codex: Provider = { auth: { mode: 'subscription' } };
const claude: Provider = { auth: { mode: 'api-key', secret: 'synthetic-item' } };

const codexAgents: Record<AgentRole, Agent> = {
  lead: { provider: 'codex', model: 'gpt-6.1-sol', reasoning_effort: 'medium' },
  author: { provider: 'codex', model: 'gpt-6.1-terra', reasoning_effort: 'medium' },
  reviewer: { provider: 'codex', model: 'gpt-6.1-terra', reasoning_effort: 'medium' },
  gather: { provider: 'codex', model: 'gpt-6-luna', reasoning_effort: 'medium' },
};
const claudeAgents: Record<AgentRole, Agent> = {
  lead: { provider: 'claude', model: 'claude-opus-5-6', reasoning_effort: 'xhigh' },
  author: { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
  reviewer: { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
  gather: { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
};

test('the connected provider determines every agent', () => {
  assert.deepEqual(builtinAgents({ codex }), codexAgents);
  assert.deepEqual(builtinAgents({ claude }), claudeAgents);
  assert.deepEqual(builtinAgents({ claude, codex }), codexAgents);
});

test('only two connected providers leave another one', () => {
  assert.deepEqual(builtinAlternates({ claude, codex }), claudeAgents);
  const others: Record<string, Provider>[] = [{}, { codex }, { claude }];
  for (const providers of others) assert.equal(builtinAlternates(providers), undefined);
});

test('missing and unknown providers are rejected', () => {
  assert.throws(() => builtinAgents({}), /接続が必要です/);
  assert.throws(() => builtinAgents({ other: codex }), /claude または codex/);
  assert.throws(() => builtinAgents({ codex, other: codex }), /claude または codex/);
});

test('a caller cannot change the shared table', () => {
  builtinAgents({ codex }).lead.model = 'changed';
  builtinAgent('codex', 'lead').model = 'changed';
  assert.deepEqual(builtinAgents({ codex }), codexAgents);
});

test('one role resolves for an explicit provider', () => {
  assert.deepEqual(builtinAgent('codex', 'reviewer'), codexAgents.reviewer);
  assert.deepEqual(builtinAgent('claude', 'reviewer'), claudeAgents.reviewer);
  for (const provider of ['', 'other', 'constructor']) {
    assert.throws(() => builtinAgent(provider, 'lead'), /claude または codex/);
  }
  for (const role of ['', 'other', 'constructor']) {
    assert.throws(() => builtinAgent('codex', role), /役割/);
  }
});

// Otherwise, the next update of a model stops every accepted task with this role.
test('every built-in agent is listed as shipped, and no other model gains its permission', () => {
  const providers = { claude, codex: claude };
  for (const agents of [codexAgents, claudeAgents]) {
    for (const [role, agent] of Object.entries(agents)) {
      const name = `${agent.provider} ${role}`;
      const listed = shippedAgents[role] ?? [];
      assert.ok(
        listed.some((item) => isDeepStrictEqual(item, agent)),
        name,
      );
      const fixed = { agent: { ...agent, model: 'custom' }, auth: claude.auth };
      assert.equal(agentStands({ agents: { [role]: agent }, providers }, role, fixed), false, name);
    }
  }
});

test('the assignment only depends on the use of an orchestrator', () => {
  const defaults = { agent: 'author', plan_agent: 'lead', review_agent: 'reviewer' };
  assert.deepEqual(builtinDefaults(true), { ...defaults, orchestrator: 'lead' });
  assert.deepEqual(builtinDefaults(false), defaults);
});
