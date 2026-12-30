import assert from 'node:assert/strict';
import test from 'node:test';

import type { Agent, Bundle, Config, Denial, Material, ProviderName } from '@sacty/contracts/config';
import type { Assignment } from '@sacty/contracts/task';

import { confirmStart, describeFit, implementationNotice } from '../src/cli-fit.js';

const push: Denial = { provider: 'codex', source: 'team/agents/codex/rules/a.rules', command: ['git', 'push'] };
/** A form that the CLI was not seen to refuse. */
const force: Denial = { ...push, command: ['git', 'push', '--force'] };
const hidden: Denial = {
  provider: 'claude',
  source: 'team/agents/claude/settings.json',
  rule: 'Read(./private/**)',
};
const search: Denial = { ...hidden, rule: 'Grep' };
const hooks: Denial = { provider: 'claude', source: hidden.source, unenforceable: 'hooks は使えません' };

function rules(...denials: Denial[]): Bundle {
  const material: Material = { rules: [], skills: {}, denials };
  return { respond: material, plan: material, implement: material };
}

function fixed(provider: ProviderName, ...denials: Denial[]): Parameters<typeof confirmStart>[0] {
  const role: Assignment = { agent: { provider }, auth: { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' } };
  return { context: rules(...denials), roles: { respond: role, plan: role, implement: role } };
}

function preview(provider: ProviderName | undefined, ...denials: Denial[]): string[] {
  const agents: Record<string, Agent> = provider === undefined ? {} : { author: { provider } };
  const defaults: Config['defaults'] = {
    context: 'base',
    backend: 'local',
    agent: 'author',
    plan_agent: 'lead',
    review_agent: 'reviewer',
    timeout_seconds: 60,
    concurrency: 1,
    max_reworks: 2,
  };
  return describeFit({ version: 1, defaults, projects: {}, providers: {}, agents }, rules(...denials));
}

test('a request is refused only if its own first stage cannot start', () => {
  const codex = fixed('codex', push, force, hooks);
  assert.doesNotThrow(() => confirmStart(codex, 'respond'));
  // The checks of an environment start no CLI.
  assert.doesNotThrow(() => confirmStart(codex, 'verify'));
  for (const stage of ['plan', 'implement'] as const) {
    assert.throws(() => confirmStart(codex, stage), {
      code: 'scope',
      message: /Codex.*始められません。team\/agents\/codex\/rules\/a\.rules: .*push し、もう一度依頼/,
    });
    assert.doesNotThrow(() => confirmStart(fixed('codex', push, hooks), stage));
  }
  assert.throws(() => confirmStart(fixed('claude', push, hooks), 'respond'), { message: /hooks は使えません/ });
});

test('a proposal tells that it could not be carried out', () => {
  const claude = fixed('claude', search);
  assert.doesNotThrow(() => confirmStart(claude, 'plan'));
  assert.match(implementationNotice(claude) ?? '', /提案は作れますが.*Claude Code.*実装を始められません/);
  assert.equal(implementationNotice(fixed('claude', push, hidden)), undefined);
  assert.equal(implementationNotice(fixed('codex', push)), undefined);
  assert.match(implementationNotice(fixed('codex', force)) ?? '', /Codex.*実装を始められません/);
});

test('a preview names the CLI in use and the prohibitions that it does not apply', () => {
  assert.deepEqual(preview('claude', hidden), []);
  assert.deepEqual(preview(undefined, hidden, push), []);

  const [unused, blocked, ...others] = preview('codex', hidden, hooks, force);
  assert.match(unused, /使う CLI は Codex です。Claude Code 用の禁止 2 件は適用しません/);
  assert.match(blocked, /Codex.*開発の提案、実装を始められません/);
  assert.deepEqual(others, []);
  assert.equal(preview('claude', hidden, push).length, 1);
  for (const note of [unused, blocked]) assert.doesNotMatch(note, /private|git push/);
});

test('a preview does not promise more than the refusal of a direct call', () => {
  const [note, ...others] = preview('codex', push);
  assert.match(note, /^開発の提案、実装では、.*直接の呼び出しだけを Codex が拒否します。.*防げません$/);
  assert.doesNotMatch(note, /git|push|始められません/);
  assert.deepEqual(others, []);
  // A stage that does not start needs no such notice.
  assert.equal(preview('codex', push, force).length, 1);
});

test('a long list of reasons is shortened', () => {
  const files = [1, 2, 3, 4, 5].map((number): Denial => ({ ...force, source: `team/${number}.rules` }));
  const [note] = preview('codex', ...files);
  assert.match(note, /team\/3\.rules: .*ほか 2 件。/);
  assert.doesNotMatch(note, /team\/4\.rules/);
});
