import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Denial, Material, ProviderName } from '@sacty/contracts/config';
import type { Stage } from '@sacty/contracts/policy';

import { canTakeOver, needsFiles, reliesOnRefusal, startProblems, type Worker } from '../../src/job/start.js';

const source = 'team/agents/settings';
const skills: Material['skills'] = { writing: { source: 'team/skills/writing', text: '手順', locked: false } };
const stages: Stage[] = ['choose', 'respond', 'plan', 'implement', 'review', 'observe', 'decide'];

const rule = (text: string): Denial => ({ provider: 'claude', source, rule: text });
const command = (...words: string[]): Denial => ({ provider: 'codex', source, command: words });
const broken = (provider: ProviderName): Denial => ({ provider, source, unenforceable: '再現できません' });

function worker(provider: ProviderName, stage: Stage, denials: Denial[], documents = skills): Worker {
  return { agent: { provider }, stage, context: { denials, skills: documents } };
}

/** The stages that the CLI cannot start. */
function stopped(provider: ProviderName, denial: Denial, documents?: Material['skills']): Stage[] {
  return stages.filter((stage) => startProblems(worker(provider, stage, [denial], documents)).length > 0);
}

test('a prohibition only stops the stages that cannot do without what it forbids', () => {
  const working = stages.filter((stage) => stage !== 'choose');
  const cases: [Denial, Stage[]][] = [
    [broken('claude'), stages],
    [rule('Read(./[ab]/**)'), stages],
    [rule('Read'), working],
    [rule('Grep'), ['respond', 'implement']],
    [rule('Edit(**)'), ['implement']],
    [command('bash'), ['plan', 'implement', 'review', 'observe', 'decide']],
    [command('git', 'push', '--force'), ['plan', 'implement', 'review', 'observe', 'decide']],
  ];
  for (const [denial, expected] of cases) {
    assert.deepEqual(stopped(denial.provider, denial), expected, JSON.stringify(denial));
    const other = denial.provider === 'claude' ? 'codex' : 'claude';
    assert.deepEqual(stopped(other, denial), [], `${other}: ${JSON.stringify(denial)}`);
  }
  const harmless = ['Read(./private/**)', 'Edit(./dist/**)', 'Write', 'Bash', 'Bash(git push:*)', 'WebFetch'];
  for (const text of harmless) assert.deepEqual(stopped('claude', rule(text)), [], text);
  for (const words of [['git', 'push'], ['rm']]) assert.deepEqual(stopped('codex', command(...words)), []);
});

test('only a stage with a shell relies on the CLI to refuse a command', () => {
  const relying = (provider: ProviderName, denial: Denial, documents?: Material['skills']): Stage[] =>
    stages.filter((stage) => reliesOnRefusal(worker(provider, stage, [denial], documents)));
  const push = command('git', 'push');
  assert.deepEqual(relying('codex', push), ['plan', 'implement', 'review', 'observe', 'decide']);
  assert.deepEqual(relying('codex', push, {}), ['plan', 'implement', 'review']);
  assert.deepEqual(relying('claude', push), []);
  assert.deepEqual(relying('claude', rule('Bash(git push:*)')), []);
});

test('what depends on the files is left to the runtime', () => {
  // Without any document, the prompt can hold everything that these stages need.
  assert.deepEqual(stopped('codex', command('bash'), {}), ['plan', 'implement', 'review']);
  assert.deepEqual(stopped('claude', rule('Glob'), {}), ['implement']);
  assert.equal(needsFiles(worker('claude', 'review', [], {})), false);
  assert.equal(needsFiles(worker('claude', 'review', [])), true);
  for (const stage of ['plan', 'replan', 'implement'] as const) {
    assert.equal(needsFiles(worker('claude', stage, [], {})), true, stage);
  }
});

/** The stages that the other CLI can take over from this one. */
function continued(from: ProviderName, denials: Denial[], pack?: string): Stage[] {
  const provider = from === 'claude' ? 'codex' : 'claude';
  return stages.filter((stage) => {
    const failed = worker(from, stage, denials);
    return canTakeOver({ ...failed, context: { ...failed.context, pack } }, { provider });
  });
}

test('without a prohibition, either CLI can take over every stage', () => {
  for (const provider of ['claude', 'codex'] as const) {
    assert.deepEqual(continued(provider, []), stages);
    assert.deepEqual(continued(provider, [], 'pack'), stages);
  }
});

test('Claude Code keeps every prohibition of a command, unless a helper could run it', () => {
  const push = command('git', 'push');
  assert.deepEqual(continued('codex', [push, command('rm')]), stages);
  assert.deepEqual(continued('codex', [push], 'pack'), ['choose']);
  // With a rule of its own, the helpers are judged by that one.
  assert.deepEqual(continued('codex', [push, rule('Bash(git push:*)')], 'pack'), stages);
  assert.deepEqual(continued('codex', [push, rule('Bash(git push)')], 'pack'), ['choose']);
});

test('Codex only takes over what its own rules forbid as well', () => {
  const push = rule('Bash(git push:*)');
  assert.deepEqual(continued('claude', [push]), ['choose', 'respond']);
  assert.deepEqual(continued('claude', [push], 'pack'), ['choose']);
  for (const own of [command('git', 'push'), command('git')]) {
    assert.deepEqual(continued('claude', [push, own]), stages);
    assert.deepEqual(continued('claude', [push, own], 'pack'), stages);
  }
  for (const other of [command('git', 'pull'), command('rm')]) {
    assert.deepEqual(continued('claude', [push, other]), ['choose', 'respond']);
  }
  // One counterpart does not make up for another rule.
  assert.deepEqual(continued('claude', [push, rule('Bash(rm *)'), command('git', 'push')]), [
    'choose',
    'respond',
  ]);
  assert.deepEqual(continued('claude', [rule('Bash'), command('git')]), ['choose', 'respond']);
});

test('a prohibition that cannot be compared is never given up', () => {
  const files = ['Read(./private/**)', 'Edit(./dist/**)'];
  // Nothing proves that the other CLI has no such tool, for example from its login.
  const tools = ['WebFetch', 'mcp__stock__delete', 'mcp__*'];
  for (const text of [...files, ...tools, 'Bash(git*)', 'Bash(a && b)']) {
    assert.deepEqual(continued('claude', [rule(text), command('git')]), ['choose'], text);
  }
});

test('a CLI that cannot start a stage does not take it over either', () => {
  assert.deepEqual(continued('codex', [broken('claude')]), []);
  assert.deepEqual(
    continued('codex', [rule('Edit(**)')]),
    stages.filter((stage) => stage !== 'implement'),
  );
  assert.deepEqual(continued('claude', [command('bash')]), ['choose', 'respond']);
});

test('each reason is there once, names its file and does not quote the rule', () => {
  const pushes = [command('git', 'push', '-f'), command('git', 'push', '--force')];
  const [reason, ...others] = startProblems(worker('codex', 'implement', pushes));
  assert.deepEqual(others, []);
  assert.ok(reason.startsWith(`${source}: `));
  assert.ok(reason.endsWith('。'));
  assert.doesNotMatch(reason, /git|push/);

  const long = { ...rule('Read'), source: '長'.repeat(400) };
  assert.deepEqual(startProblems(worker('claude', 'plan', [long])), [
    'すべてのファイルの読み取りが禁止されています。',
  ]);
});
