import assert from 'node:assert/strict';
import test from 'node:test';

import type { Agent, Bundle, Config, Denial, Material, ProviderName, Skill } from '@sacty/contracts/config';
import type { Assignment } from '@sacty/contracts/task';

import { confirmStart, describeFit, type Fit, implementationNotice } from '../src/cli-fit.js';

const push: Denial = { provider: 'codex', source: 'team/agents/codex/rules/a.rules', command: ['git', 'push'] };
/** A second pinned command prefix, also unsupported on a shell stage. */
const force: Denial = { ...push, command: ['git', 'push', '--force'] };
const hidden: Denial = {
  provider: 'claude',
  source: 'team/agents/claude/settings.json',
  rule: 'Read(./private/**)',
};
const search: Denial = { ...hidden, rule: 'Grep' };
const hooks: Denial = { provider: 'claude', source: hidden.source, unenforceable: 'hooks は使えません' };

const editing: Denial = { ...hidden, rule: 'Edit(**)' };

function everywhere(material: Material): Bundle {
  return { respond: material, plan: material, implement: material, review: material, decide: material };
}

function rules(...denials: Denial[]): Bundle {
  return everywhere({ rules: [], skills: {}, denials });
}

/** The same with a skill that brings files, whose helpers even a worker without a shell can start. */
function packedRules(...denials: Denial[]): Bundle {
  const audit: Skill = { source: 'team/skills/audit', text: '', locked: false, packed: true };
  return everywhere({ rules: [], skills: { audit }, denials, pack: 'pack' });
}

function fixed(provider: ProviderName, ...denials: Denial[]): Parameters<typeof confirmStart>[0] {
  const role: Assignment = { agent: { provider }, auth: { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' } };
  return { context: rules(...denials), roles: { respond: role, plan: role, implement: role } };
}

/** The first provider is the one that a request starts with. */
function configOf(first?: ProviderName, other?: ProviderName): Config {
  const rolesOf = (provider?: ProviderName): Record<string, Agent> =>
    provider === undefined ? {} : { author: { provider } };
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
  const config: Config = { version: 1, defaults, projects: {}, providers: {}, agents: rolesOf(first) };
  return other === undefined ? config : { ...config, alternates: rolesOf(other) };
}

function preview(provider: ProviderName | undefined, ...denials: Denial[]): Fit {
  return describeFit(configOf(provider), rules(...denials));
}

const both = configOf('codex', 'claude');

test('a request is refused only if its own first stage cannot start', () => {
  const codex = fixed('codex', push, force, hooks);
  assert.doesNotThrow(() => confirmStart(codex, 'respond'));
  // The checks of an environment start no CLI.
  assert.doesNotThrow(() => confirmStart(codex, 'verify'));
  for (const stage of ['plan', 'implement'] as const) {
    assert.throws(() => confirmStart(codex, stage), {
      code: 'scope',
      message: /Codex.*始められません。team\/agents\/codex\/rules\/a\.rules: .*実行環境.*新しく依頼/,
    });
    assert.throws(() => confirmStart(fixed('codex', push, hooks), stage), /以前の依頼/);
  }
  assert.throws(() => confirmStart(fixed('claude', push, hooks), 'respond'), { message: /hooks は使えません/ });
  assert.throws(() => confirmStart(fixed('claude', push, hooks), 'respond', 'recheck'), {
    message: /hooks は使えません.*この依頼で作業条件を再確認/,
  });
});

test('a proposal tells that it could not be carried out', () => {
  const claude = fixed('claude', search);
  assert.doesNotThrow(() => confirmStart(claude, 'plan'));
  assert.match(implementationNotice(claude) ?? '', /提案は作れますが.*Claude Code.*実装を始められません/);
  assert.equal(implementationNotice(fixed('claude', push, hidden)), undefined);
  const legacy = implementationNotice(fixed('codex', push)) ?? '';
  assert.match(legacy, /以前の依頼.*実行環境/);
  assert.doesNotMatch(legacy, /push|規約の Git/);
  assert.match(implementationNotice(fixed('codex', force)) ?? '', /Codex.*実装を始められません/);
});

test('a preview names the CLI in use and the prohibitions that it does not apply', () => {
  const nothing: Fit = { stops: [], notes: [] };
  assert.deepEqual(preview('claude', hidden), nothing);
  assert.deepEqual(preview(undefined, hidden, push), nothing);

  const { notes, stops } = preview('codex', hidden, hooks, force);
  // The first sentence is all that a form shows at once.
  assert.match(notes[0], /^Claude Code 用の禁止 2 件は、使う CLI（Codex）には適用しません。/);
  assert.deepEqual([notes.length, stops.length], [1, 1]);
  assert.doesNotMatch(JSON.stringify([notes, stops]), /private|git push/);
  const other = preview('claude', hidden, push);
  assert.deepEqual([other.notes.length, other.stops], [1, []]);
});

test('a preview tells what cannot start and what to do apart from the reasons', () => {
  const [{ message, reasons = [] }] = preview('codex', force).stops;
  assert.match(message, /Codex.*開発の提案、実装を始められません。/);
  assert.doesNotMatch(message, /push/);
  assert.match(reasons.join(''), /実行環境.*新しく依頼/);
  assert.match(preview('claude', hooks).stops[0].message, /規約の Git で禁止を見直して push/);
  assert.doesNotMatch(message, /a\.rules/);
  assert.match(reasons.join('\n'), /^team\/agents\/codex\/rules\/a\.rules: [^\n]+$/);
});

test('a preview explains the stop instead of promising enforcement of a legacy ban', () => {
  const { notes, stops } = preview('codex', push);
  assert.deepEqual([notes, stops.length], [[], 1]);
  assert.match(stops[0].reasons?.join() ?? '', /以前の依頼/);
  // A stage that does not start needs no such notice.
  const blocked = preview('codex', push, force);
  assert.deepEqual([blocked.notes, blocked.stops.length], [[], 1]);
});

test('a preview announces every stage that waits instead of going on with the other CLI', () => {
  const { notes, stops } = describeFit(both, packedRules(push));
  assert.match(
    notes[0],
    /^相談と調査では、Codex が[^。]*使えなくなっても、Claude Code に引き継がず保留にします。/,
  );
  assert.match(notes[0], /規約の Git で Codex 用と同じ禁止を Claude Code 用にも書いて push してください$/);
  assert.doesNotMatch(notes.join(), /git push|a\.rules/);
  assert.deepEqual([notes.length, stops.length], [1, 1]);

  // What the first CLI cannot start is a stop, so only the consultation would wait.
  const blocked = describeFit(both, packedRules(force));
  assert.match(blocked.notes[0], /^相談と調査では、Codex が/);
  assert.equal(blocked.stops.length, 1);

  // The successor has a problem of its own, and its reason tells where.
  const own = describeFit(both, rules(editing));
  assert.match(
    own.notes[0],
    /^実装では、Codex が.*settings\.json: .*（Edit）.*Claude Code 用の禁止を見直して push/,
  );
  assert.match(describeFit(both, rules(hooks)).notes[0], /^環境の選定以外では、.*hooks は使えません。/);
});

test('a preview announces no wait if the other CLI keeps the rules or is not connected', () => {
  const counterpart: Denial = { ...hidden, rule: 'Bash(git push:*)' };
  const cases: [string, Config, Bundle][] = [
    ['Claude Code has no shell', both, rules(push)],
    ['both have the rule', both, packedRules(push, counterpart)],
    ['only Codex', configOf('codex'), packedRules(push)],
    ['only Claude Code', configOf('claude'), packedRules(push)],
  ];
  for (const [name, config, stages] of cases) {
    assert.doesNotMatch(describeFit(config, stages).notes.join(), /保留/, name);
  }
});

test('a prohibition of the other CLI only counts as unused until that one takes over', () => {
  const [note] = describeFit(both, rules(hidden)).notes;
  assert.match(
    note,
    /^Claude Code 用の禁止 1 件は、Codex が担当する間は適用しません。Claude Code が引き継いだ工程では適用します。/,
  );
  assert.match(preview('codex', hidden).notes[0], /使う CLI（Codex）には適用しません。/);
});

test('a preview announces every stage that does not go back to the first CLI', () => {
  const tool: Denial = { ...hidden, rule: 'mcp__stock__delete' };
  const pushing: Denial = { ...hidden, rule: 'Bash(git push:*)' };
  const cases: [string, Bundle, string][] = [
    ['a tool', rules(tool), '環境の選定以外'],
    ['a file', rules(hidden), '環境の選定以外'],
    // Codex has no shell in a consultation.
    ['a command', rules(pushing), '開発の提案、実装、レビュー、総合判断'],
  ];
  for (const [name, stages, where] of cases) {
    const { notes, stops } = describeFit(both, stages);
    assert.deepEqual([notes.length, stops], [1, []], name);
    const announced = `その後 Claude Code も使えなくなると、${where}では Codex に戻さず保留にします。`;
    assert.ok(notes[0].includes(announced), notes[0]);
    assert.doesNotMatch(notes[0], /mcp__|private|git push/);
  }

  // Codex keeps the same prohibition, or nobody else is connected.
  assert.doesNotMatch(describeFit(both, rules(pushing, push)).notes.join(), /戻さず/);
  assert.doesNotMatch(preview('codex', tool).notes.join(), /戻さず|保留/);
});

test('a long list of reasons is shortened', () => {
  const files = [1, 2, 3, 4, 5].map((number): Denial => ({ ...force, source: `team/${number}.rules` }));
  const [{ reasons = [] }] = preview('codex', ...files).stops;
  assert.equal(reasons.length, 4);
  assert.match(reasons[2], /^team\/3\.rules: /);
  assert.equal(reasons[3], 'ほか 2 件。');
});
