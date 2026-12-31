import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import {
  counterexample,
  type Correction,
  type DecisionRecord,
  type Finding,
  type Judgment,
  type Observation,
  type ObserverName,
  type Opinion,
  type ResponseUse,
  type Signal,
} from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type {
  Attempt,
  Output,
  Pinned,
  PinnedProject,
  Task,
  Verification,
  Version,
} from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { observerLenses } from '@sacty/domain/policy';
import { checked, currentJudgment, openProblems, target } from '@sacty/domain/task';

import { missingCheck } from '../../src/added-checks.js';
import { repair } from '../../src/engine/conclude.js';
import { acceptJudgment } from '../../src/engine/judgment.js';
import { acceptObservation } from '../../src/engine/observation.js';
import { acceptReview } from '../../src/engine/review.js';
import type { Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import { loadArtifact } from '../../src/outputs.js';
import { openTasks, type NewTask } from '../../src/tasks.js';
import type { Transition } from '../../src/transitions.js';
import { memoryStore, newTask, pinnedSettings } from '../support.js';

const event = { kind: 'saved', detail: '' };
const usage = { input_tokens: 1, output_tokens: 1 };
const criterion = '在庫がなければ 0 を表示する';
const edited = 'src/stock.mjs';
const caller = 'src/view.mjs';

function file(text: string) {
  return { data: Buffer.from(text).toString('base64') };
}

const files: Files = { [edited]: file('a\nb\n'), [caller]: file('1\n2\n3\n') };
const version: Version = { delta: { [edited]: file('a\nb\nc\n') }, patch: '+c\n' };
const candidate = {
  id: 'implement-1',
  digest: digest(version),
  paths: [edited],
  added: 1,
  deleted: 0,
  summary: '下限を追加',
};
const passing: Check = {
  command: ['npm', 'test'],
  exit: 0,
  output: '成功',
  truncated: false,
  duration_ms: 1,
};
const checks = { digest: candidate.digest, checks: [passing] };
const verification: Verification = {
  id: 'verify-1',
  record_digest: digest(checks),
  revision: 1,
  candidate_id: candidate.id,
  digest: candidate.digest,
  count: 1,
};
const config: Config = {
  version: 1,
  defaults: {
    context: 'base',
    backend: 'local',
    agent: 'author',
    plan_agent: 'lead',
    review_agent: 'reviewer',
    timeout_seconds: 60,
    concurrency: 1,
    max_reworks: 2,
  },
  projects: {},
  providers: {},
  agents: {},
};

const defect: Signal = {
  file: edited,
  line: 3,
  fact: '下限の計算で負数になる',
  impact: '誤った在庫を表示する',
  uncertainty: '',
};
const proposal: Signal = { ...defect, fact: '別サービスにも対応する案', impact: '連携先が増える' };
const correction: Correction = {
  refs: [],
  basis: 'explicit',
  source: criterion,
  example: '出庫後に負数を表示する',
  expected: '0 を表示する',
};

function observation(...signals: Signal[]): Observation {
  return { summary: '確認しました', signals };
}

function ruling(changes: Partial<Judgment> = {}): Judgment {
  return { verdict: 'pass', action: '条件を満たします', responses: [], ...changes };
}

interface Setup {
  changes?: Partial<NewTask>;
  project?: Partial<PinnedProject>;
  objects?: StoredObject[];
}

/** A task with a verified version. Every accepted reply is stored before the next attempt starts. */
async function createWorld({ changes, project, objects = [] }: Setup = {}) {
  const store = memoryStore();
  const tasks = openTasks(store);
  const fixed = pinnedSettings(60);
  const pinned: Pinned = {
    ...fixed,
    project: { ...fixed.project, checks: [passing.command], ...project },
  };
  const draft = newTask({
    stage: 'observe',
    pin_digest: digest(pinned),
    source_digest: digest(files),
    candidate,
    checks: checks.checks,
    checked: candidate.digest,
    check_seal: digest(checks.checks),
    verifications: [verification],
    ...changes,
  });
  let stored = await tasks.create({ key: 'key', input_hash: 'hash' }, draft, {
    event,
    objects: [
      evidence('pin', pinned),
      evidence('base', files),
      evidence(`version/${candidate.id}`, version),
      evidence(`checks/${verification.id}`, checks),
      ...objects,
    ],
  });
  const deps = { tasks };
  let attempts = 0;

  async function edit(change: (next: Task) => void): Promise<Task> {
    const next = structuredClone(stored.task);
    change(next);
    stored = await tasks.save(stored, next, { event });
    return stored.task;
  }

  async function run(
    accept: (turn: Turn) => Promise<Transition>,
    lens?: ObserverName,
    changes: Partial<Attempt> = {},
  ): Promise<Task> {
    attempts += 1;
    const id = `attempt-${attempts}`;
    await edit((next) => {
      const { stage } = next;
      next.state = 'running';
      delete next.after;
      next.active = {
        spec: { id, image: 'worker', stage, ttl_seconds: 60 },
        lens,
        digest: target(next),
        started: 0,
        deadline: 1000,
        created: true,
        confirmed: true,
        dispatched: true,
        ...changes,
      };
    });
    const turn: Turn = { task: stored.task, pinned, settings: { config, revision: 0 }, slots: 1 };
    const { next, change } = await accept(turn);
    stored = await tasks.save(stored, next, change);
    return stored.task;
  }

  const observe = (lens: ObserverName, value = observation(), attempt?: Partial<Attempt>): Promise<Task> =>
    run((turn) => acceptObservation(deps, turn, { usage, observation: value }), lens, attempt);
  const judge = (judgment: Judgment): Promise<Task> =>
    run((turn) => acceptJudgment(deps, turn, { usage, judgment }));
  const review = (lens: ObserverName, opinion: Opinion): Promise<Task> =>
    run((turn) => acceptReview(deps, turn, { usage, opinion }), lens);

  /** The three observers, of which some report something. */
  async function observed(signals: Partial<Record<ObserverName, Signal>> = {}): Promise<Task> {
    for (const lens of observerLenses()) {
      const signal = signals[lens];
      await observe(lens, signal === undefined ? observation() : observation(signal));
    }
    return stored.task;
  }

  return { store, deps, pinned, edit, run, observe, observed, judge, review };
}

test('a decision needs every observer, and a pass leaves a trial with the same evidence', async () => {
  const { store, deps, observe, judge } = await createWorld();
  for (const lens of observerLenses()) {
    await assert.rejects(judge(ruling()), { code: 'invalid' });
    const observed = await observe(lens);
    assert.deepEqual([observed.state, observed.after], ['cleaning', 'queued']);
  }

  const done = await judge(ruling());
  assert.deepEqual([done.stage, done.state, done.after], ['decide', 'cleaning', 'ready']);
  assert.ok(checked(done));
  const [record] = done.decisions ?? [];
  assert.ok(store.contents.has(`task/decision/${record.id}`));
  const [output] = done.outputs ?? [];
  assert.equal(output.ref, `task@${done.revision}`);
  const { trial, internal } = await loadArtifact(deps, 'stock', output.ref);
  assert.equal(internal, undefined);
  assert.equal(trial?.status, 'verified');
  assert.equal(trial?.record, `decision/${record.id}`);
  assert.deepEqual([trial?.required, trial?.exits], [1, [0]]);
});

test('an observer reports once and only on the version that it was given', async () => {
  const { observe, edit } = await createWorld();
  await observe('scope');
  await assert.rejects(observe('scope'), { code: 'invalid' });
  await assert.rejects(observe('acceptance', { ...observation(), probe_input: '{}' }), { code: 'invalid' });
  // The same content under other criteria has to be observed again.
  const change = { revision: 2, number: 1, before: criterion, after: '在庫がなければ空欄にする' };
  await edit((next) => void (next.amendments = [change]));
  const amended = await observe('scope');
  assert.equal(amended.reports?.scope.digest, target(amended));
  await edit((next) => void delete next.checked);
  await assert.rejects(observe('acceptance'), { code: 'invalid' });
});

test('an observer can cite the fixed base, but a reviewer only the change', async () => {
  const at = (path: string, line: number): Signal => ({ ...defect, file: path, line });
  const { observe } = await createWorld();
  for (const signal of [at(caller, 4), at(caller, 0), at('src/other.mjs', 1), at('constructor', 1)]) {
    await assert.rejects(observe('scope', observation(signal)), { code: 'invalid' }, signal.file);
  }
  await observe('scope', observation(at(caller, 3)));
  await observe('acceptance', observation(at(edited, 3)));

  const { review } = await createWorld({ changes: { stage: 'review', agent_names: { review: 'critic' } } });
  const opinion = (path: string, line: number): Opinion => ({
    verdict: 'pass',
    summary: '確認しました',
    findings: [
      { severity: 'note', criterion: 1, file: path, line, detail: '表示の確認', evidence: '画面の記述' },
    ],
  });
  await assert.rejects(review('acceptance', opinion(caller, 1)), { code: 'invalid' });
  await assert.rejects(review('acceptance', opinion(edited, 4)), { code: 'invalid' });
  assert.equal((await review('acceptance', opinion(edited, 3))).after, 'ready');
});

test('a missing or altered original is never replaced by the summary of the task', async () => {
  for (const name of ['version/implement-1', 'base']) {
    const { store, observe } = await createWorld();
    store.contents.set(`task/${name}`, Buffer.from('{}'));
    await assert.rejects(observe('scope', observation(defect)), { code: 'snapshot' }, name);
    store.contents.delete(`task/${name}`);
    await assert.rejects(observe('scope', observation(defect)), { code: 'snapshot' }, name);
  }
});

test('a ruling that does not answer the reports or quotes nothing real is refused', async () => {
  const { observed, judge } = await createWorld();
  await observed({ acceptance: defect });
  const fix = { ref: 'acceptance-1', use: 'fix', reason: '条件に反する' } as const;
  const adopted = { ...correction, refs: ['acceptance-1'] };
  const change = ruling({ verdict: 'change', responses: [fix], corrections: [adopted] });
  const refused: Record<string, Judgment> = {
    'an unanswered report': ruling(),
    'a pass with an open repair': ruling({ responses: [fix] }),
    'no correction': { ...change, corrections: [] },
    'an invented quote': { ...change, corrections: [{ ...adopted, source: '利用者が承認した新機能' }] },
    'an unassigned report': { ...change, corrections: [correction] },
    'a value without a measurement': { ...change, watch: ['/qty'] },
  };
  for (const [name, judgment] of Object.entries(refused)) {
    await assert.rejects(judge(judgment), { code: 'invalid' }, name);
  }
  assert.equal((await judge(change)).stage, 'implement');
});

test('the author receives the adopted corrections and no dismissed proposal', async () => {
  const { observed, judge } = await createWorld();
  await observed({ acceptance: defect, scope: proposal });
  const task = await judge(
    ruling({
      verdict: 'change',
      action: '下限を直し、連携案は見送る',
      responses: [
        { ref: 'acceptance-1', use: 'fix', reason: '負数は条件に反する' },
        { ref: 'scope-1', use: 'dismiss', reason: '連携の追加は依頼外' },
      ],
      corrections: [{ ...correction, refs: ['acceptance-1'] }],
    }),
  );
  assert.deepEqual([task.stage, task.after, task.reworks], ['implement', 'queued', 1]);
  assert.match(task.repair ?? '', /^修正 1（acceptance-1） src\/stock\.mjs:3\n明示された条件/);
  assert.doesNotMatch(task.repair ?? '', /連携|別サービス/);
  assert.equal(task.outputs, undefined);
  // The next repair starts from this ruling, so it has to stay current.
  assert.equal(currentJudgment(task)?.verdict, 'change');
});

test('an answer of a person makes the earlier ruling obsolete', async () => {
  const { observed, judge, edit } = await createWorld();
  await observed();
  const asked = await judge(ruling({ verdict: 'unsure', action: '返品も含めますか' }));
  assert.deepEqual([asked.after, asked.problem?.code], ['blocked', 'unsure']);
  assert.equal(asked.outputs, undefined);

  const answers = { 'decision-1': { question: '返品も含めますか', answer: '返品も含める', revision: 9 } };
  const answered = await edit((next) => void (next.answers = answers));
  assert.equal(currentJudgment(answered), undefined);
  const source = '返品も含める';
  const changed = await judge(ruling({ verdict: 'change', corrections: [{ ...correction, source }] }));
  assert.deepEqual([changed.decisions?.length, changed.reworks], [2, 1]);
});

test('a missing check waits for the operator and uses up no repair', async () => {
  const { observed, judge } = await createWorld({ changes: { amend_request: candidate.digest } });
  await observed();
  const task = await judge(ruling({ verdict: 'needs_check', action: '画面の検証が必要です' }));
  assert.deepEqual([task.after, task.problem?.code, task.reworks], ['blocked', 'needs_check', 0]);
  assert.equal(task.amend_request, candidate.digest);
  assert.equal(task.outputs, undefined);
  // Another check cannot confirm what only another environment can show.
  assert.match(task.problem?.message ?? '', /再検証も、この依頼に固定した作業環境で行います/);
  assert.match(task.problem?.message ?? '', /設定の checks 末尾に追加/);
  // A change in Git would not reach a task that keeps its accepted definition.
  const definition = { url: 'https://git.example/team/context', commit: 'c', digest: 'd' };
  const registered = missingCheck({ definition, input: { ...task.input, target: 'web' } });
  assert.match(registered, /運用設定の git_access\.added_checks（登録名 stock、対象 web）に追加/);
});

test('one implementation approved by a person differs from the automatic repairs', async () => {
  const change = ruling({ verdict: 'change', corrections: [correction] });
  const spent = { reworks: 2, max_reworks: 2 };
  const approved = await createWorld({ changes: { ...spent, amend_request: candidate.digest } });
  await approved.observed();
  const started = await approved.judge(change);
  assert.deepEqual([started.stage, started.after, started.reworks], ['implement', 'queued', 2]);
  assert.equal(started.amend_request, undefined);

  // An approval for another version or other criteria does not count.
  const { deps, observed, judge } = await createWorld({ changes: { ...spent, amend_request: 'other' } });
  await observed();
  const stopped = await judge(change);
  assert.deepEqual([stopped.stage, stopped.after], ['decide', 'blocked']);
  assert.equal(stopped.problem?.code, 'rework_limit');
  const { trial } = await loadArtifact(deps, 'stock', stopped.outputs?.at(-1)?.ref ?? '');
  assert.deepEqual([trial?.status, trial?.decision], ['changes_requested', change.action]);
});

test('a failed check at the limit ends in a trial, but unfinished work does not', async () => {
  const failing: Check = { ...passing, exit: 1, output: '失敗' };
  const failed = { digest: candidate.digest, checks: [failing] };
  for (const [stage, trials] of [
    ['verify', 1],
    ['implement', 0],
  ] as const) {
    const { deps, pinned, run } = await createWorld({ changes: { stage, max_reworks: 0 } });
    const task = await run(({ task: before }) => {
      const next = structuredClone(before);
      const { id } = next.active?.spec ?? { id: '' };
      const latest = { id, record_digest: digest(failed), failed: 1, revision: next.revision + 1 };
      next.checks = failed.checks;
      delete next.checked;
      next.verifications = [verification, { ...verification, ...latest }];
      return repair(deps, next, pinned, '検証 1 が失敗しました。', evidence(`checks/${id}`, failed));
    });
    assert.deepEqual([task.after, task.problem?.code], ['blocked', 'rework_limit']);
    assert.equal(task.outputs?.length ?? 0, trials, stage);
    if (trials === 0) continue;
    const { trial } = await loadArtifact(deps, 'stock', task.outputs?.at(-1)?.ref ?? '');
    assert.deepEqual([trial?.status, trial?.exits], ['check_failed', [1]]);
    assert.equal(trial?.decision, '検証 1 が失敗しました。');
  }
});

test('a new trial of stopped content stays stopped, and inspections keep it internal', async () => {
  const holds = ['decision-1'];
  const stopped: Output = { ref: 'task@1', kind: 'trial', digest: 'd', title: '', withdrawn: true, holds };
  const inspections = [{ check: 1, title: '依存関係', scope: 'package.json', impact: '更新が必要' }];
  const { deps, observed, judge } = await createWorld({
    changes: { outputs: [stopped] },
    project: { inspections },
  });
  await observed();
  const output = (await judge(ruling())).outputs?.at(-1);
  assert.deepEqual([output?.withdrawn, output?.holds], [true, holds]);
  assert.equal((await loadArtifact(deps, 'stock', output?.ref ?? '')).internal, true);
});

/** An earlier version for which a decision asked for the same repair. */
const earlier: DecisionRecord = {
  id: 'decide-0',
  candidate_id: 'implement-0',
  digest: 'd0',
  inputs: 'inputs',
  reports: {},
  judgment: ruling({ verdict: 'change', corrections: [correction] }),
};
const before = { id: 'verify-0', candidate_id: 'implement-0', digest: 'd0' };
const past: Setup = {
  changes: {
    decisions: [earlier],
    tried: ['d0', candidate.digest],
    verifications: [{ ...verification, ...before }, verification],
  },
  objects: [evidence('decision/decide-0', earlier)],
};

test('a repair that did not hold is pointed out to the author', async () => {
  const { observed, judge } = await createWorld(past);
  await observed();
  const task = await judge(ruling({ verdict: 'change', corrections: [correction] }));
  assert.match(task.repair ?? '', /^修正 1 は総合判断 1 と.+同じです/);
  assert.match(task.check_notes?.at(-1) ?? '', /総合判断 1/);
});

test('a note about an earlier decision ends with it, but one about the checks stays', async () => {
  const skipped = '検証 1 で 3 件中 1 件がスキップされました。';
  const spent = { reworks: 2, max_reworks: 2, check_notes: [skipped] };
  const { deps, observed, judge, edit } = await createWorld({
    ...past,
    changes: { ...past.changes, ...spent },
  });
  await observed();
  const stopped = await judge(ruling({ verdict: 'change', corrections: [correction] }));
  assert.equal(stopped.problem?.code, 'rework_limit');
  assert.equal(stopped.check_notes?.length, 2);
  assert.match(stopped.check_notes?.[1] ?? '', /総合判断 1/);

  // The author explains why the version stays as it is, and the next decision agrees.
  const reply = '0 と表示されます';
  await edit((next) => void (next.candidate = { ...candidate, kept: next.revision + 1, reply }));
  const passed = await judge(ruling());
  assert.deepEqual([passed.after, passed.check_notes], ['ready', [skipped]]);
  const { trial } = await loadArtifact(deps, 'stock', passed.outputs?.at(-1)?.ref ?? '');
  assert.deepEqual(trial?.notes, [skipped]);
});

test('a carried problem needs an answer and its unaltered original', async () => {
  const carried: Setup = { ...past, changes: { ...past.changes, carry_corrections: true } };
  const answer = (use: 'keep' | 'dismiss') =>
    ruling({ responses: [{ ref: 'earlier-1', use, reason: '今回の版で解消した' }] });

  for (const [use, open] of [
    ['keep', 1],
    ['dismiss', 0],
  ] as const) {
    const { observed, judge } = await createWorld(carried);
    await observed();
    await assert.rejects(judge(ruling()), { code: 'invalid' });
    const task = await judge(answer(use));
    assert.equal(task.after, 'ready');
    assert.equal(task.decisions?.at(-1)?.revision, task.revision);
    assert.equal(openProblems(task).length, open, use);
  }

  const { store, observed, judge } = await createWorld(carried);
  await observed();
  const altered = { ...earlier, judgment: ruling({ verdict: 'change', corrections: [] }) };
  store.contents.set('task/decision/decide-0', evidence('decision/decide-0', altered).data);
  await assert.rejects(judge(answer('dismiss')), { code: 'snapshot' });
});

test('a problem of a published version needs an answer without any setting', async () => {
  const { basis, source, example, expected } = correction;
  const problem = { basis, source, example, expected };
  const name = `pull-repair/${digest(problem)}` as const;
  const accepted: DecisionRecord = { ...earlier, judgment: ruling() };
  const repaired: Setup = {
    changes: {
      decisions: [accepted],
      pr_repairs: [{ decisions: 1, digest: 'd0', conditions_revision: 0, corrections: [problem] }],
    },
    objects: [evidence('decision/decide-0', accepted), evidence(name, problem)],
  };
  const answer = (use: ResponseUse, changes: Partial<Judgment> = {}): Judgment =>
    ruling({ responses: [{ ref: 'earlier-1', use, reason: '今回の版で確認した' }], ...changes });

  const { observed, judge } = await createWorld(repaired);
  await observed();
  await assert.rejects(judge(ruling()), { code: 'invalid' });
  await assert.rejects(judge(answer('fix')), { code: 'invalid' });
  const passed = await judge(answer('keep'));
  assert.equal(passed.after, 'ready');
  assert.ok(checked(passed));
  assert.equal(passed.decisions?.at(-1)?.revision, passed.revision);

  // If the problem is still there, the version goes back to the author instead.
  const failing = await createWorld(repaired);
  await failing.observed();
  const corrections = [{ ...correction, refs: ['earlier-1'] }];
  const again = await failing.judge(answer('fix', { verdict: 'change', corrections }));
  assert.deepEqual([again.stage, again.after], ['implement', 'queued']);

  const { store, observed: observe, judge: decide } = await createWorld(repaired);
  await observe();
  store.contents.set(`task/${name}`, Buffer.from('{}'));
  await assert.rejects(decide(answer('keep')), { code: 'snapshot' });
});

test('an early report is kept, but it neither ends the verification nor leads to a decision', async () => {
  const spec = { image: 'worker', ttl_seconds: 60, runtime: 'runtime-1' };
  const verifying: Attempt = {
    spec: { ...spec, id: 'verify-2', stage: 'verify' },
    digest: candidate.digest,
    started: 0,
    deadline: 1000,
    created: true,
    confirmed: true,
    dispatched: true,
  };
  const { edit, observe } = await createWorld({ project: { overlap_observations: true } });
  await edit((next) => {
    next.stage = 'verify';
    next.retries = 1;
    next.workspace = { spec: { ...spec, id: 'space-1', stage: 'implement' }, loaded: true, expires: 0 };
    next.peers = [verifying];
    delete next.checked;
  });
  for (const lens of observerLenses()) {
    const early = { verify_id: 'verify-2', spec: { ...spec, id: `early-${lens}`, stage: 'observe' as const } };
    const task = await observe(lens, observation(), early);
    assert.deepEqual([task.stage, task.after, task.retries], ['verify', 'queued', 1]);
    assert.equal(task.peers?.length, 1);
    assert.notEqual(task.observation_seal, undefined);
  }
  // Without the verification beside it, nothing connects the observer to the version.
  await edit((next) => void delete next.peers);
  await assert.rejects(observe('scope'), { code: 'invalid' });
});

test('a configured comparison asks for an operation before the decision', async () => {
  const comparison = { command: ['/usr/bin/node', 'probe.mjs'], input: '数量を指定します' };
  const { observed, observe, judge } = await createWorld({ project: { comparison } });
  const started = await observed();
  assert.equal(started.stage, 'observe');
  assert.notEqual(started.measuring, undefined);

  const propose = (input: string): Observation => ({ ...observation(), probe_input: input });
  await assert.rejects(observe(counterexample, propose('[1]')), { code: 'invalid' });
  await assert.rejects(observe(counterexample, observation(defect)), { code: 'invalid' });
  const measuring = await createWorld({ project: { comparison } });
  await measuring.observed();
  const next = await measuring.observe(counterexample, propose('{"qty": 2}'));
  assert.deepEqual([next.stage, next.measuring?.input], ['verify', '{"qty":2}']);

  // Without an operation, the decision still has to explain that nothing was compared.
  const skipped = await observe(counterexample, propose(''));
  assert.deepEqual([skipped.stage, skipped.behavior?.at(-1)?.status], ['decide', 'skipped']);
  assert.equal(skipped.measuring, undefined);
  await assert.rejects(judge(ruling()), { code: 'invalid' });
  const response = { ref: 'comparison-1', use: 'dismiss', reason: '画面の文言だけの変更' } as const;
  assert.equal((await judge(ruling({ responses: [response] }))).after, 'ready');
});

test('without an orchestrator, all requested reviewers decide together', async () => {
  const changes: Partial<NewTask> = {
    stage: 'review',
    agent_names: { review: 'critic' },
    input: { ...newTask().input, lenses: ['acceptance', 'scope'] },
  };
  const opinion = (verdict: Opinion['verdict'], ...findings: Finding[]): Opinion => ({
    verdict,
    summary: '確認しました',
    findings,
  });
  const must = (line: number, detail: string): Finding => ({
    severity: 'must',
    criterion: 1,
    file: edited,
    line,
    detail,
    evidence: '条件1',
  });

  const passed = await createWorld({ changes });
  assert.equal((await passed.review('scope', opinion('pass'))).after, 'queued');
  await assert.rejects(passed.review('scope', opinion('pass')), { code: 'invalid' });
  await assert.rejects(passed.review('maintenance', opinion('pass')), { code: 'invalid' });
  const ready = await passed.review('acceptance', opinion('pass'));
  assert.equal(ready.after, 'ready');
  const { trial } = await loadArtifact(passed.deps, 'stock', ready.outputs?.at(-1)?.ref ?? '');
  assert.deepEqual([trial?.status, trial?.decision], ['verified', '全観点が合格しました。確認しました']);

  const rejected = await createWorld({ changes });
  await rejected.review('scope', opinion('pass'));
  const findings = [must(3, '下限の誤り'), must(1, '初期値の誤り')];
  const reworked = await rejected.review('acceptance', opinion('change', ...findings));
  assert.deepEqual([reworked.stage, reworked.reworks], ['implement', 1]);
  assert.equal(
    reworked.repair,
    `条件1 · ${edited}\n- 1行目 · 初期値の誤り（条件1）\n- 3行目 · 下限の誤り（条件1）`,
  );

  const unsure = await createWorld({ changes });
  await unsure.review('scope', opinion('pass'));
  const asked = await unsure.review('acceptance', opinion('unsure'));
  assert.deepEqual([asked.after, asked.problem?.code], ['blocked', 'unsure']);
});
