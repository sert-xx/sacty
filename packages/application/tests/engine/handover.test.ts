import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, ProviderName } from '@sacty/contracts/config';
import type { Problem } from '@sacty/contracts/job';
import type { Assignment, AttemptRecord, Pinned, Task, UsageRecord } from '@sacty/contracts/task';
import { chooseProvider } from '@sacty/domain/switching';

import { enqueue } from '../../src/decisions/operation.js';
import { handOver } from '../../src/engine/handover.js';
import { problem } from '../../src/transitions.js';
import { newTask } from '../support.js';
import { candidate, shared, space } from './execution-support.js';
import { attempt, configured, pinned } from './step-support.js';

const codex: Assignment = { agent: { provider: 'codex' }, auth: { mode: 'subscription' } };
const claude: Assignment = {
  agent: { provider: 'claude' },
  auth: { mode: 'api-key', secret: 'synthetic-ref' },
};
const fixed: Pinned = {
  ...pinned,
  roles: { respond: codex, observe: codex, decide: codex },
  alternates: { respond: claude, observe: claude, decide: claude },
};
const config: Config = {
  ...configured(),
  providers: { codex: { auth: codex.auth }, claude: { auth: claude.auth } },
  agents: { lead: codex.agent },
  alternates: { lead: claude.agent },
};
const turn = { pinned: fixed, settings: { config, revision: 0 } };

const quota: Problem = { code: 'provider_quota', message: '利用上限に達しました。' };
const invalid: Problem = { code: 'invalid_output', message: '応答の形式が違います。' };
const used: UsageRecord = { status: 'unreported' };

const by = (provider: ProviderName) => ({ agent: { provider, auth: 'subscription' as const } });

/** A task with records, whose attempt `a` has just ended. */
function ended(changes: Partial<Task> = {}): Task {
  const agent_names = { respond: 'lead', observe: 'lead', decide: 'lead' };
  return {
    ...newTask({ state: 'running', agent_names }),
    revision: 4,
    created: 1,
    updated: 1,
    attempts: [],
    active: attempt('a', by('codex')),
    ...changes,
  };
}

function outage(provider: ProviderName, changes: Partial<AttemptRecord> = {}): AttemptRecord {
  return {
    id: `earlier-${provider}`,
    revision: 3,
    stage: 'respond',
    digest: 'c0ffee',
    ...by(provider),
    started: 0,
    code: 'provider_quota',
    usage: used,
    ...changes,
  };
}

function codes({ attempts }: Task): (string | undefined)[] | undefined {
  return attempts?.map(({ code }) => code);
}

test('the same stage goes on with the other provider, in both directions', () => {
  const cases: [ProviderName, RegExp][] = [
    ['codex', /^Codex .*Claude Code で続けます/],
    ['claude', /^Claude Code .*Codex で続けます/],
  ];
  for (const [provider, detail] of cases) {
    const task = ended({ active: attempt('a', by(provider)) });
    const before = structuredClone(task);
    const { next, change } = handOver(task, quota, used, turn);
    assert.deepEqual(task, before);
    assert.deepEqual([next.state, next.after, next.stage], ['cleaning', 'queued', 'respond']);
    assert.equal(change.event.kind, 'handover');
    assert.match(change.event.detail, detail);
    assert.deepEqual(codes(next), ['provider_quota']);
    const [row] = next.attempts ?? [];
    assert.deepEqual([row.revision, row.agent.provider, row.stage], [5, provider, 'respond']);
  }
});

test('a handover neither uses up nor gives back a chance to correct the work', () => {
  const counted = { retries: 1, reworks: 1, runs: 3, observer_retries: { scope: '前の理由' } };
  const agreed = { tried: ['v1'], pin_digest: 'pin', amend_request: 'v1', guidance: '単位も表示する' };
  const task = ended({ ...counted, ...agreed });
  const { next } = handOver(task, quota, used, turn, invalid);
  assert.deepEqual(next.problem, invalid);
  const rest = { state: 'running', after: undefined, problem: undefined, attempts: [] } as const;
  assert.deepEqual({ ...next, ...rest }, { ...task, ...rest });

  // A problem that no earlier reply has caused is over.
  assert.equal(handOver(ended(), quota, used, turn, invalid).next.problem, undefined);
});

test('without any provider the task waits, and a retry continues with the same stage', () => {
  const task = ended({ attempts: [outage('codex')], active: attempt('a', by('claude')) });
  const { next, change, rejected } = handOver(task, { ...quota, code: 'provider_auth' }, used, turn);
  assert.deepEqual([next.after, next.problem?.code], ['blocked', 'providers_unavailable']);
  assert.equal(change.event.kind, 'providers_unavailable');
  assert.match(next.problem?.message ?? '', /Codex は利用上限.*Claude Code は認証/);
  // The record keeps the failure of the attempt itself.
  assert.equal(rejected, 'provider_auth');
  assert.deepEqual(codes(next), ['provider_quota', 'provider_auth']);

  const stopped: Task = { ...next, state: 'blocked', after: undefined, active: undefined, revision: 6 };
  const [row] = stopped.attempts ?? [];
  assert.ok('problem' in chooseProvider(stopped, row, fixed, config));
  const again = structuredClone(stopped);
  enqueue(again);
  assert.deepEqual([again.state, again.stage, again.problem], ['queued', 'respond', undefined]);
  assert.deepEqual(chooseProvider(again, row, fixed, config), { provider: 'codex' });
  assert.deepEqual(again.attempts, stopped.attempts);
});

test('attempts beside the failed one finish before the task waits', () => {
  const peers = [attempt('b', by('claude'))];
  const task = ended({ attempts: [outage('codex')], active: attempt('a', by('claude')), peers });
  const { next } = handOver(task, quota, used, turn);
  assert.deepEqual([next.after, next.problem], ['queued', undefined]);
  assert.equal(next.deferred_problem?.code, 'providers_unavailable');
  assert.deepEqual(next.peers, peers);
  assert.deepEqual(codes(next), ['provider_quota', 'provider_quota']);
});

test('an early observation never ends the verification beside it', () => {
  const observing: Partial<Task> = {
    stage: 'verify',
    candidate,
    workspace: space,
    reports: {},
    active: shared('a', { ...by('codex'), lens: 'scope', verify_id: 'b'.repeat(32) }, { stage: 'observe' }),
    peers: [shared('b')],
  };
  const other = outage('claude', { stage: 'observe', digest: candidate.digest, lens: 'scope' });
  const cases: [AttemptRecord[] | undefined, string, string | undefined][] = [
    [[], 'handover', undefined],
    [[other], 'observation_unavailable', 'providers_unavailable'],
    [undefined, 'observation_unavailable', 'provider_quota'],
  ];
  for (const [attempts, kind, deferred] of cases) {
    const { next, change } = handOver(ended({ ...observing, attempts }), quota, used, turn);
    assert.deepEqual([next.after, change.event.kind], ['queued', kind]);
    assert.equal(next.deferred_problem?.code, deferred, kind);
    assert.deepEqual([next.reports, next.workspace?.retire, next.peers?.length], [{}, undefined, 1], kind);
    // The stage of the attempt counts, not the one of the task.
    if (attempts !== undefined) assert.equal(next.attempts?.at(-1)?.stage, 'observe');
  }
});

test('without a proof in the records, the failure stops the task as before', () => {
  const unproven: [Task, UsageRecord | undefined][] = [
    [ended(), undefined],
    [ended({ attempts: undefined }), used],
    [ended({ active: attempt('a') }), used],
  ];
  for (const [task, usage] of unproven) {
    assert.deepEqual(handOver(task, quota, usage, turn), problem(task, quota));
  }
  const cases: [Problem, UsageRecord][] = [
    [{ ...quota, code: 'limit' }, used],
    [quota, { status: 'unobserved' }],
  ];
  for (const [failure, usage] of cases) {
    const { next, change } = handOver(ended(), failure, usage, turn);
    assert.deepEqual([next.after, change.event.kind, next.problem], ['blocked', failure.code, failure]);
  }
});
