import assert from 'node:assert/strict';
import test from 'node:test';

import type { Brief, Stage } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import { ActionKind, type Action, type Candidate, type Task } from '@sacty/contracts/task';
import { actions } from '@sacty/domain/task';

import { describeFailure } from '../src/errors.js';
import { attempt, createWorld, stock } from './decisions/support.js';

const brief: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: ['在庫がなければ 0 を表示する'],
  approach: ['表示を直す', '試験を足す'],
  excludes: [],
  question: '',
};

/** The smallest valid input of each action. */
const inputs: Record<ActionKind, Omit<Action, 'revision'>> = {
  pause: { kind: 'pause' },
  resume: { kind: 'resume' },
  cancel: { kind: 'cancel' },
  approve: { kind: 'approve' },
  revise: { kind: 'revise', note: '単位も表示する' },
  accept: { kind: 'accept' },
  publish: { kind: 'publish' },
  reconcile: { kind: 'reconcile' },
  cleanup: { kind: 'cleanup' },
  retry: { kind: 'retry' },
  answer: { kind: 'answer', note: '個数で表示する' },
  recheck: { kind: 'recheck' },
  redirect: { kind: 'redirect', mode: 'research' },
  amend: { kind: 'amend', criterion: '単位を表示する' },
  replan: { kind: 'replan', note: '作業を分ける' },
};

test('an action that the task does not offer is refused and changes nothing', async () => {
  const states: Partial<Task>[] = [
    { state: 'queued', stage: 'implement' },
    { state: 'paused', stage: 'implement' },
    { state: 'proposal', stage: 'plan', brief },
    { state: 'blocked', stage: 'implement', problem: { code: 'scope', message: '' } },
    { state: 'blocked', stage: 'verify', problem: { code: 'timeout', message: '' }, active: attempt },
    { state: 'delivered', stage: 'respond' },
    { state: 'canceled', stage: 'implement' },
  ];
  for (const state of states) {
    const world = createWorld();
    const task = await world.keep(state);
    const offered = actions(task);
    for (const kind of Object.values(ActionKind)) {
      if (offered.includes(kind)) continue;
      await assert.rejects(world.act(task, inputs[kind]), { code: 'action' }, `${task.state} ${kind}`);
    }
    assert.deepEqual((await world.tasks.get(task.id)).task, task);
  }
});

test('every offered action continues the task', async () => {
  const states: Partial<Task>[] = [
    { state: 'queued', stage: 'implement' },
    { state: 'paused', stage: 'implement' },
    { state: 'proposal', stage: 'plan', brief },
    { state: 'proposal', stage: 'respond', brief },
    { state: 'blocked', stage: 'implement', problem: { code: 'timeout', message: '' } },
    { state: 'blocked', stage: 'verify', problem: { code: 'timeout', message: '' }, active: attempt },
  ];
  for (const state of states) {
    for (const kind of actions(await createWorld().keep(state))) {
      const world = createWorld();
      const task = await world.keep(state);
      const next = await world.act(task, inputs[kind]);
      assert.equal(next.revision, task.revision + 1, `${task.state} ${kind}`);
      assert.deepEqual(next.created_by, task.created_by);
      assert.equal(world.memory.events.at(-1)?.kind, kind);
    }
  }
});

test('only one of two decisions about the same display counts', async () => {
  const world = createWorld();
  const task = await world.judged();
  const accepted = await world.act(task, { kind: 'accept' });
  assert.equal(accepted.state, 'approved');
  await assert.rejects(world.act(task, { kind: 'accept' }), { code: 'conflict' });
  await assert.rejects(world.act(task, { kind: 'cancel' }), { code: 'conflict' });
  await assert.rejects(world.act(accepted, { kind: 'accept' }), { code: 'action' });

  const other = createWorld();
  const shown = await other.judged();
  const results = await Promise.allSettled([
    other.act(shown, { kind: 'accept' }),
    other.act(shown, { kind: 'revise', note: '単位も表示する' }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  assert.equal(other.memory.events.length, 2);
});

test('an input that names a person or a command is refused', async () => {
  const world = createWorld();
  const task = await world.keep({ state: 'queued' });
  for (const extra of [{ created_by: { id: 'x', name: 'x', source: 'x' } }, { checks: [['sh']] }]) {
    await assert.rejects(world.act(task, { kind: 'cancel', ...extra }), { code: 'invalid' });
  }
  await assert.rejects(world.act(task, { kind: 'revise' }), { code: 'invalid' });
});

test('a version is only accepted together with its original evidence', async () => {
  const world = createWorld();
  const task = await world.judged();
  const { contents } = world.memory;
  for (const name of ['pin', 'version/edit', 'checks/verify', 'decision/decide']) {
    const original = contents.get(`task/${name}`);
    assert.ok(original);
    contents.set(`task/${name}`, Buffer.from('{}'));
    await assert.rejects(world.act(task, { kind: 'accept' }), { code: 'snapshot' }, name);
    contents.delete(`task/${name}`);
    await assert.rejects(world.act(task, { kind: 'accept' }), { code: 'snapshot' }, name);
    contents.set(`task/${name}`, original);
  }
  assert.equal((await world.act(task, { kind: 'accept' })).state, 'approved');
});

test('a failed connection is not taken for missing evidence', async () => {
  const world = createWorld();
  const task = await world.judged();
  world.memory.object = async () => {
    throw new StoreError('database');
  };
  await assert.rejects(world.act(task, { kind: 'accept' }), { code: 'database' });
});

test('a withdrawn permission stops every step forward, but never a stop', async () => {
  const world = createWorld();
  const task = await world.judged();
  world.config.projects = {};
  for (const kind of ['accept', 'revise', 'amend', 'replan'] as const) {
    await assert.rejects(world.act(task, inputs[kind]), { code: 'scope' }, kind);
  }
  assert.deepEqual((await world.tasks.get(task.id)).task, task);

  world.outside.settings = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:5432'), { code: 'ECONNREFUSED' });
  };
  await assert.rejects(world.act(task, { kind: 'accept' }), (error) => {
    const { kind, message } = describeFailure(error);
    assert.equal(kind, 'unavailable');
    assert.doesNotMatch(message, /192\.0\.2\.1/);
    return true;
  });
  assert.equal((await world.act(task, { kind: 'cancel' })).state, 'canceled');
});

test('an interrupted action stores nothing', async () => {
  const world = createWorld();
  const task = await world.keep({ state: 'paused', stage: 'implement' });
  await assert.rejects(world.act(task, { kind: 'resume' }, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal((await world.tasks.get(task.id)).task.state, 'paused');
});

test('a running attempt is removed before the task stops', async () => {
  const world = createWorld();
  const running = await world.keep({
    state: 'running',
    stage: 'verify',
    active: { ...attempt, faults: 2, not_before: 9 },
    reports: {},
  });
  const stopping = await world.act(running, { kind: 'pause' });
  assert.equal(stopping.state, 'stopping');
  assert.equal(stopping.after, 'paused');
  assert.deepEqual(stopping.active, attempt);
  assert.equal(stopping.reports, undefined);
});

test('a pause keeps the reports that an unfinished comparison depends on', async () => {
  const world = createWorld();
  const measuring = { candidate_id: 'edit', digest: 'd', scope: 's', binding: 'b', image: 'worker' };
  const task = await world.judged({ state: 'queued', stage: 'verify', measuring });
  const paused = await world.act(task, { kind: 'pause' });
  assert.equal(paused.state, 'paused');
  assert.deepEqual(paused.measuring, measuring);
  assert.deepEqual(paused.reports, task.reports);
});

test('an idle environment is removed as well', async () => {
  const world = createWorld();
  const workspace = { spec: attempt.spec, loaded: true, expires: 9 };
  const task = await world.keep({ state: 'queued', stage: 'implement', workspace });
  const stopping = await world.act(task, { kind: 'cancel' });
  assert.equal(stopping.state, 'stopping');
  assert.equal(stopping.after, 'canceled');
  assert.equal(stopping.active?.dispatched, false);
});

test('a note for a resumed task renews the reports, but orders no change', async () => {
  const world = createWorld();
  const task = await world.judged({ state: 'paused' });
  const next = await world.act(task, { kind: 'resume', note: '単位は個数です' });
  assert.equal(next.stage, 'observe');
  assert.equal(next.reports, undefined);
  assert.equal(next.guidance, undefined);
  const [entry] = Object.values(next.answers ?? {});
  assert.deepEqual(entry, { question: '再開時の補足', answer: '単位は個数です', revision: 2 });
});

test('an approval fixes the edited proposal and keeps the question', async () => {
  const world = createWorld();
  const question = '単位は個数でよいですか';
  const proposed = { ...brief, question };
  const task = await world.keep({ state: 'proposal', stage: 'plan', brief: proposed, guidance: '短く' });
  await assert.rejects(world.act(task, { kind: 'approve' }), { code: 'invalid' });
  const changed = { ...proposed, question: '別の質問' };
  await assert.rejects(world.act(task, { kind: 'approve', note: 'はい', brief: changed }), { code: 'invalid' });
  const reduced = { ...proposed, criteria: ['別の条件'] };
  await assert.rejects(world.act(task, { kind: 'approve', note: 'はい', brief: reduced }), { code: 'invalid' });

  const edited = { ...proposed, excludes: ['在庫の更新'], parallel: true };
  const next = await world.act(task, { kind: 'approve', note: 'はい', brief: edited });
  assert.equal(next.state, 'queued');
  assert.equal(next.stage, 'implement');
  assert.deepEqual(next.brief, edited);
  assert.deepEqual(next.parts, [{}, {}]);
  assert.equal(next.guidance, undefined);
  assert.deepEqual(next.answers?.plan, { question, answer: 'はい', revision: 2 });
});

// Anyone with access can act, and nothing records who did. The creator must not get the credit.
test('a record of an action names no person', async () => {
  const approvals: [Omit<Action, 'revision'>, string][] = [
    [{ kind: 'approve' }, '提案を承認しました'],
    [{ kind: 'approve', brief: { ...brief, excludes: ['在庫の更新'] } }, '提案を編集して承認しました'],
  ];
  for (const [action, detail] of approvals) {
    const world = createWorld();
    const task = await world.keep({ state: 'proposal', stage: 'plan', brief });
    const next = await world.act(task, action);
    assert.equal(world.memory.events.at(-1)?.detail, detail);
    assert.deepEqual(next.created_by, task.created_by);
  }

  const world = createWorld();
  const revised = await world.act(await world.judged(), { kind: 'revise', note: '単位も表示する' });
  assert.deepEqual(Object.values(revised.answers ?? {}), [
    { question: '修正指示', answer: '単位も表示する', revision: 2 },
  ]);
});

test('a revision names the version, its files and the open question', async () => {
  const world = createWorld();
  const judgment = { verdict: 'unsure', action: '単位は必要ですか' } as const;
  const problem = { code: 'unsure', message: '' };
  const task = await world.judged({ state: 'blocked', problem }, judgment);
  const elsewhere = world.act(task, { kind: 'revise', note: 'はい', revision_paths: ['src/other.ts'] });
  await assert.rejects(elsewhere, { code: 'invalid' });
  const next = await world.act(task, { kind: 'revise', note: 'はい', revision_paths: ['src/stock.ts'] });
  assert.equal(next.stage, 'implement');
  assert.equal(next.guidance, 'はい');
  assert.deepEqual(next.revision_paths, ['src/stock.ts']);
  assert.equal(next.sent_back?.[0].candidate_id, 'edit');
  assert.deepEqual(Object.values(next.answers ?? {}), [
    { question: '単位は必要ですか', answer: 'はい', revision: 2 },
  ]);
  assert.deepEqual(next.candidate, task.candidate);
});

test('an answer repeats only the judgment of the same version', async () => {
  const world = createWorld();
  const judgment = { verdict: 'unsure', action: '単位は必要ですか' } as const;
  const task = await world.judged({ state: 'blocked', problem: { code: 'unsure', message: '' } }, judgment);
  const next = await world.act(task, { kind: 'answer', note: '不要です' });
  assert.equal(next.stage, 'decide');
  assert.equal(next.state, 'queued');
  assert.equal(next.problem, undefined);
  assert.deepEqual(next.candidate, task.candidate);
  assert.deepEqual(next.reports, task.reports);
  assert.equal(next.answers?.['decision-00000001'].answer, '不要です');
});

test('an amendment keeps the checks and asks for new reports', async () => {
  const world = createWorld();
  const task = await world.judged();
  const next = await world.act(task, { kind: 'amend', criterion: '単位を表示する', implement_if_needed: true });
  assert.equal(next.stage, 'observe');
  assert.equal(next.reports, undefined);
  assert.equal(next.check_seal, task.check_seal);
  assert.ok(next.amend_request);
  assert.ok(world.memory.contents.has('task/amendment/2'));
  assert.deepEqual(next.amendments, [{ revision: 2, number: 2, after: '単位を表示する' }]);
});

test('an amendment passes over neither a failed check nor an open direction or choice', async () => {
  const guidance = '単位も表示する';
  const candidate: Candidate = {
    id: 'edit',
    digest: 'd2',
    paths: ['src/stock.ts'],
    added: 1,
    deleted: 0,
    summary: '0 を表示する',
  };
  const failed = { command: ['npm', 'test'], exit: 1, output: 'FAIL 在庫', truncated: false, duration_ms: 1 };
  // Whether a version has passed its checks, what was paused, and the stage after the amendment.
  const states: [boolean, Partial<Task>, Stage][] = [
    [false, { stage: 'implement', candidate, checks: [failed], repair: '試験を直す' }, 'verify'],
    [true, { stage: 'implement', guidance }, 'implement'],
    [true, { stage: 'replan', guidance, work_order: { trigger: '分け直す' } }, 'implement'],
    [false, { stage: 'implement' }, 'implement'],
    [false, { stage: 'choose' }, 'choose'],
  ];
  const amendment = { kind: 'amend', criterion: '単位を表示する' } as const;
  for (const [passed, work, stage] of states) {
    const world = createWorld();
    const paused: Partial<Task> = { ...work, state: 'paused' };
    const task = passed ? await world.judged(paused) : await world.keep(paused);
    const name = `${task.stage} → ${stage}`;
    for (const order of [{ implement_now: true }, { implement_if_needed: true }]) {
      await assert.rejects(world.act(task, { ...amendment, ...order }), { code: 'action' }, name);
    }
    assert.deepEqual((await world.tasks.get(task.id)).task, task, name);

    // Without such an order, the same amendment is accepted.
    const next = await world.act(task, amendment);
    assert.deepEqual([next.state, next.stage, next.guidance], ['queued', stage, task.guidance], name);
    assert.deepEqual([next.candidate, next.checks], [task.candidate, task.checks], name);
    assert.deepEqual([next.repair, next.work_order], [undefined, undefined], name);
    assert.deepEqual([next.direct_amendment, next.amend_request], [undefined, undefined], name);
  }
});

test('a recheck takes over only commands that the operator has added', async () => {
  const world = createWorld();
  const problem = { code: 'needs_check', message: '' };
  const task = await world.judged({ state: 'blocked', problem }, { verdict: 'needs_check' });
  await assert.rejects(world.act(task, { kind: 'recheck' }), { code: 'invalid' });

  const checks = [...stock.checks, ['npm', 'run', 'lint']];
  world.config.projects = { stock: { ...stock, checks, max_files: 9 } };
  await assert.rejects(world.act(task, { kind: 'recheck' }), { code: 'invalid' });

  world.config.projects = { stock: { ...stock, checks } };
  const next = await world.act(task, { kind: 'recheck' });
  assert.equal(next.stage, 'verify');
  assert.equal(next.checks, undefined);
  assert.equal(next.check_seal, undefined);
  assert.equal(next.pin_revision, 2);
  assert.deepEqual((await world.tasks.pinned(next)).project.checks, checks);
  assert.deepEqual(next.candidate, task.candidate);
});

test('a redirected consultation replaces the proposal, not the results', async () => {
  const world = createWorld();
  const outputs = [{ ref: 'task@1', kind: 'plan', digest: 'd', title: '提案' }] as const;
  const task = await world.keep({ state: 'proposal', stage: 'respond', brief, outputs: [...outputs] });
  const next = await world.act(task, { kind: 'redirect', mode: 'research', note: '原因を調べる' });
  assert.equal(next.state, 'queued');
  assert.equal(next.stage, 'respond');
  assert.equal(next.preference, 'research');
  assert.equal(next.brief, undefined);
  assert.equal(next.guidance, '原因を調べる');
  assert.deepEqual(next.outputs, outputs);
});

test('an inspection only starts with registered checks', async () => {
  const world = createWorld();
  const task = await world.keep({ state: 'delivered', stage: 'respond' });
  const reported = await world.act(task, { kind: 'redirect', mode: 'inspect' });
  assert.equal(reported.state, 'delivered');
  assert.equal(reported.outputs?.[0].kind, 'inspect');
  assert.ok(world.memory.contents.has('task/artifact/task@2'));

  const inspections = [{ check: 1, title: '依存関係', scope: 'package.json', impact: '脆弱性' }];
  const registered = createWorld({ ...stock, inspections });
  const other = await registered.keep({ state: 'delivered', stage: 'respond' });
  const next = await registered.act(other, { kind: 'redirect', mode: 'inspect' });
  assert.equal(next.state, 'queued');
  assert.equal(next.stage, 'verify');
  assert.equal(next.inspecting, true);
});

test('earlier corrections of internal work stay out of a text for other readers', async () => {
  const world = createWorld();
  const from = { ...(await createWorld().keep({})).input, from: ['origin@1'] };
  const task = await world.keep({ state: 'delivered', stage: 'respond', preference: 'research', input: from });
  assert.equal((await world.act(task, { kind: 'redirect', mode: 'page' })).private_through, task.revision);
});
