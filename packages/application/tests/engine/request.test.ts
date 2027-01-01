import assert from 'node:assert/strict';
import test from 'node:test';

import type { Auth } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Request, Spec } from '@sacty/contracts/job';
import type { DecisionRecord, Deliverable, Stage } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Pinned, PinnedProject, Preparation, Space } from '@sacty/contracts/task';
import { validateRequest } from '@sacty/domain/job';
import { inspectionReport } from '@sacty/domain/project';

import { evidence } from '../../src/evidence.js';
import { addInspection, addResponse } from '../../src/outputs.js';
import type { NewTask } from '../../src/tasks.js';
import { pack, packed } from '../pack-support.js';
import { newTask } from '../support.js';
import {
  attemptId,
  candidate,
  check,
  compared,
  comparison,
  createWorld,
  files,
  operation,
  passed,
  pinned,
  reported,
  sample,
  secret,
  type Setup,
  version,
} from './input-support.js';
import { attempt } from './step-support.js';

const [unit, lint] = pinned.project.checks;
const silent = { title: '', request: '', criteria: [] };
const environment: Preparation = {
  name: 'node',
  image: 'worker',
  reason: '',
  survey: { commit: 'c0ffee', files: 1, bytes: 1, tests: 0, languages: ['JavaScript'] },
};
const choices = [
  { name: 'node', context: 'base' },
  { name: 'go', context: 'base' },
];
const inspections = [{ check: 2, title: '依存関係', scope: 'package.json', impact: '更新が必要' }];

const runtime = 'e'.repeat(32);
const space: Space = {
  spec: { id: 'f'.repeat(32), runtime, image: 'worker', stage: 'implement', ttl_seconds: 180 },
  loaded: true,
  expires: 1_800_000,
};
const manifest_digest = digest('manifest');

function sharedSpec(stage: Stage, id = attemptId): Spec {
  return { id, runtime, image: 'worker', stage, ttl_seconds: 180 };
}

/** The state in which each stage starts, and the stage whose rules apply to it. */
const stages: Record<Stage, Setup & { rules?: Stage }> = {
  choose: {
    changes: { stage: 'choose', environment },
    fixed: { selection: { then: 'implement', choices, profiles: {}, contexts: {}, checks: [] } },
  },
  respond: { changes: { stage: 'respond' }, rules: 'respond' },
  plan: { changes: { stage: 'plan' }, rules: 'plan' },
  replan: { changes: { stage: 'replan', work_order: { trigger: '前提が変わりました' } }, rules: 'plan' },
  implement: { changes: { stage: 'implement' }, rules: 'implement' },
  verify: { changes: { stage: 'verify', candidate } },
  review: {
    changes: { ...passed, stage: 'review', agent_names: { review: 'critic' } },
    attempt: { lens: 'acceptance' },
    rules: 'review',
  },
  observe: { changes: { ...passed, stage: 'observe' }, attempt: { lens: 'scope' }, rules: 'review' },
  decide: { changes: { ...passed, stage: 'decide', reports: reported() }, rules: 'decide' },
};

/** What may not change when a request is sent again after a lost reply. */
function lasting(request: Request) {
  return { ...request, credential: undefined, timeout_seconds: 0 };
}

test('every stage has one valid request, and only the time left and the secret can change', async () => {
  for (const [stage, { rules, ...setup }] of Object.entries(stages)) {
    const { outside, request } = await createWorld(setup);
    const first = await request();
    validateRequest(first);
    assert.deepEqual([first.stage, first.timeout_seconds], [stage, 60]);
    const followed = first.context.rules.map(({ source }) => source);
    assert.deepEqual(followed, rules === undefined ? [] : [rules], stage);
    const credential = stage === 'verify' ? undefined : { mode: 'api-key', value: secret };
    assert.deepEqual(first.credential, credential, stage);

    outside.now = 100_000;
    outside.resolve = async () => 'renewed-secret';
    const second = await request();
    assert.equal(second.timeout_seconds, 21);
    assert.deepEqual(lasting(second), lasting(first), stage);
  }
});

test('a proposal and a decision are told where the checks run, and no other work is', async () => {
  const tools = { node: '24', git: '' };
  const registered = { image: 'registry.example/worker', description: '画面', context: 'team', tools };
  const sent = async (stage: Stage, fixed: Partial<Pinned>): Promise<Request> => {
    const { changes, fixed: usual, attempt: started } = stages[stage];
    const setup = { changes: { ...changes, environment }, fixed: { ...usual, ...fixed }, attempt: started };
    const { request } = await createWorld(setup);
    return request();
  };
  for (const stage of ['respond', 'plan', 'decide'] as const) {
    const { input } = await sent(stage, { environment: registered });
    assert.deepEqual(input.environment, { name: 'node', tools }, stage);
    // Unknown tools are left out, so that they do not look like an empty list.
    const unlisted = await sent(stage, { environment: { image: 'worker' } });
    assert.deepEqual(unlisted.input.environment, { name: 'node' }, stage);
    const { request } = await createWorld(stages[stage]);
    assert.equal((await request()).input.environment, undefined, stage);
  }
  for (const stage of ['choose', 'replan', 'implement', 'review', 'observe'] as const) {
    const { input } = await sent(stage, { environment: registered });
    assert.equal(input.environment, undefined, stage);
  }
});

test('every worker that reads the source is told which part of it was sent', async () => {
  const source_paths = ['src'];
  for (const [stage, { changes, ...setup }] of Object.entries(stages)) {
    const limited = { ...setup, changes: { ...changes, source_paths }, project: { source_paths } };
    const { input } = await (await createWorld(limited)).request();
    const unread = stage === 'choose' || stage === 'verify';
    assert.deepEqual(input.source_paths, unread ? undefined : source_paths, stage);
    const whole = await (await createWorld({ ...setup, changes })).request();
    assert.equal(whole.input.source_paths, undefined, stage);
  }
});

test('an observer is told neither what others think nor what was decided', async () => {
  const defect = { file: 'src/stock.mjs', line: 1, fact: '負数になる', impact: '誤表示', uncertainty: '' };
  const { acceptance } = reported({ acceptance: [defect] });
  const ruling: DecisionRecord = {
    id: 'decide-0',
    candidate_id: 'implement-0',
    digest: 'd0',
    inputs: 'inputs',
    reports: {},
    judgment: { verdict: 'unsure', action: '返品の扱いを確認する', responses: [] },
  };
  const changes: Partial<NewTask> = {
    ...passed,
    stage: 'observe',
    reports: { acceptance },
    decisions: [ruling],
    repair: '前の判断の指示',
    observer_retries: { scope: '形式が不正です。' },
  };
  for (const overlapping of [false, true]) {
    const project = { overlap_observations: overlapping };
    const { request } = await createWorld({ changes, project, attempt: { lens: 'scope' } });
    const { input } = await request();
    const opinions = [defect.fact, ruling.judgment.action, '前の判断の指示', candidate.summary];
    for (const opinion of opinions) assert.ok(!JSON.stringify(input).includes(opinion), opinion);
    assert.equal(input.repair, '前回の観測を取得できませんでした。形式が不正です。');
    // A report that can precede the checks must not depend on them.
    const seen = [input.code_only, input.evidence?.length];
    assert.deepEqual(seen, overlapping ? [true, undefined] : [undefined, 2]);
  }
});

test('an early observer only exists beside the verification of the same version', async () => {
  const verifying = attempt('b', { spec: sharedSpec('verify', 'b'.repeat(32)), digest: candidate.digest });
  const { edit, request, problem } = await createWorld({
    changes: {
      candidate,
      manifest_digest,
      workspace: space,
      stage: 'verify',
      peers: [verifying],
      retries: 1,
      problem: { code: 'invalid_output', message: '検証の応答が不正です。' },
    },
    project: { overlap_observations: true },
    attempt: { lens: 'scope', verify_id: verifying.spec.id, spec: sharedSpec('observe') },
  });
  const { stage, input, files: sent, workspace } = await request();
  assert.deepEqual([stage, input.code_only], ['observe', true]);
  assert.deepEqual([input.evidence, input.repair], [undefined, undefined]);
  assert.deepEqual([sent, workspace], [{}, { digest: manifest_digest, delta: version.delta }]);

  await edit((next) => void delete next.peers);
  assert.equal((await problem()).code, 'snapshot');
});

test('a verification only receives registered commands and the version that they check', async () => {
  const browser = ['npm', 'run', 'browser'];
  const checks_on_change = [
    { paths: ['src'], command: browser },
    { paths: ['docs'], command: ['npm', 'run', 'docs'] },
  ];
  const fixed: Partial<Pinned> = { environment: { image: 'worker', checks_on_change } };
  const project = { collect_failures: true };
  const changed = await createWorld({ changes: { stage: 'verify', candidate, environment }, fixed, project });
  const sent = await changed.request();
  assert.deepEqual(sent.checks, [unit, lint, browser]);
  assert.deepEqual([sent.input, sent.agent], [silent, { provider: '' }]);
  assert.deepEqual([sent.collect_failures, sent.progress], [true, false]);
  assert.deepEqual(sent.files, { ...files, ...version.delta });

  const checking = { ...environment, checking: true };
  const base = await createWorld({ changes: { stage: 'verify', environment: checking }, fixed, project });
  const unchanged = await base.request();
  assert.deepEqual([unchanged.checks, unchanged.collect_failures], [[unit, lint], false]);
  assert.deepEqual(unchanged.files, files);

  const nothing = await createWorld({ changes: { stage: 'verify' } });
  assert.equal((await nothing.problem()).code, 'snapshot');
});

test('a verification reports its progress only if observers could start beside its last check', async () => {
  const changes: Partial<NewTask> = { stage: 'verify', candidate, manifest_digest, workspace: space };
  const cases: [Partial<PinnedProject>, boolean][] = [
    [{ overlap_observations: true }, true],
    [{ overlap_observations: false }, false],
    [{ overlap_observations: true, checks: [unit] }, false],
  ];
  for (const [project, progress] of cases) {
    const { request } = await createWorld({ changes, project, attempt: { spec: sharedSpec('verify') } });
    assert.equal((await request()).progress, progress, JSON.stringify(project));
  }
});

test('an inspection runs its registered checks on the base only', async () => {
  const changes: Partial<NewTask> = { stage: 'verify', inspecting: true };
  const { edit, request, problem } = await createWorld({ changes, project: { inspections } });
  const { checks, input, files: sent } = await request();
  assert.deepEqual([checks, input, sent], [[lint], { ...silent, mode: 'inspect' }, files]);
  await edit((next) => void (next.candidate = candidate));
  assert.equal((await problem()).code, 'snapshot');
});

test('a comparison runs one operation on the base and then on the version', async () => {
  const changes: Partial<NewTask> = { ...passed, reports: reported() };
  const project = { comparison };
  const proposing = await createWorld({
    changes: { ...changes, stage: 'observe' },
    project,
    attempt: { lens: 'counterexample' },
  });
  await proposing.edit((next) => void (next.measuring = compared(next)));
  assert.equal((await proposing.request()).input.probe_guide, comparison.input);

  const measuring = await createWorld({ changes: { ...changes, stage: 'verify' }, project });
  await measuring.edit((next) => {
    next.measuring = compared(next, { ...operation, id: 'measure-1' });
    return [evidence('behavior/measure-1', next.measuring)];
  });
  const before = await measuring.request();
  assert.deepEqual([before.checks, before.probe_input], [[comparison.command], operation.input]);
  assert.deepEqual([before.input, before.files], [{ ...silent, mode: 'measure' }, files]);

  await measuring.edit((next) => {
    next.measuring = compared(next, { ...operation, id: 'measure-2', before: sample('{"left":1}') });
    return [evidence('behavior/measure-2', next.measuring)];
  });
  assert.deepEqual((await measuring.request()).files, { ...files, ...version.delta });
  measuring.store.contents.set('task/behavior/measure-2', Buffer.from('{}'));
  assert.equal((await measuring.problem()).code, 'snapshot');
});

test('a source that a person has stopped is not sent any more', async () => {
  const input = { ...newTask().input, from: ['source@1'] };
  const content: Deliverable = {
    reason: '調査の依頼のため',
    answer: '下限の確認がない',
    evidence: [],
    assumptions: [],
    unknowns: ['運用は未確認'],
  };
  for (const stage of ['implement', 'plan'] as const) {
    const { deliver, withdraw, request, problem } = await createWorld({ changes: { stage, input } });
    await deliver('source', (draft) => addResponse(draft, content, {}, false));
    const [reference] = (await request()).input.references ?? [];
    assert.equal(reference.ref, 'source@1');
    assert.match(reference.text, /下限の確認がない/);
    await withdraw('source');
    assert.equal((await problem()).code, 'reference');
  }
});

test('a change needs the inspections that it answers, but a plan does not', async () => {
  const input = { ...newTask().input, from: ['source@1'] };
  for (const stage of ['implement', 'plan'] as const) {
    const world = await createWorld({ changes: { stage, input }, project: { inspections } });
    const audited = { ...pinned.project, inspections };
    const report = inspectionReport(audited, [check(lint, 1, '非公開の検査ログ')]);
    await world.deliver('source', (draft) => addInspection(draft, report));
    assert.doesNotMatch(JSON.stringify(await world.request()), /非公開の検査ログ/);

    world.config.projects.stock = pinned.project;
    if (stage === 'plan') assert.equal((await world.request()).stage, 'plan');
    else assert.equal((await world.problem()).code, 'inspection_basis');
  }
});

test('altered originals and other rules are never sent', async () => {
  for (const name of ['base', `version/${candidate.id}`]) {
    const { store, problem } = await createWorld({ changes: { stage: 'implement', candidate } });
    store.contents.set(`task/${name}`, Buffer.from('{}'));
    assert.equal((await problem()).code, 'snapshot', name);
    store.contents.delete(`task/${name}`);
    assert.equal((await problem()).code, 'snapshot', name);
  }
  const { problem } = await createWorld({ changes: { stage: 'implement', context_digest: 'other' } });
  assert.equal((await problem()).code, 'snapshot');
});

test('no problem shows a secret, and each one has the code of its cause', async () => {
  const { outside, problem } = await createWorld({ changes: { stage: 'implement' } });
  const failures = [
    async () => '',
    async () => `${secret}\n`,
    async () => {
      throw new Error(`${secret} は失効しています`);
    },
  ];
  for (const resolve of failures) {
    outside.resolve = resolve;
    const { code, message } = await problem();
    assert.equal(code, 'auth');
    assert.ok(!message.includes(secret));
  }
  outside.now = 120_500;
  assert.equal((await problem()).code, 'deadline');

  const input = { ...newTask().input, criteria: [] };
  const incomplete = await createWorld({ changes: { stage: 'implement', input } });
  const refused = { code: 'request', message: '受け入れ条件は1〜5件です。' };
  assert.deepEqual(await incomplete.problem(), refused);
});

test('a failed store, an interruption and a mistake in the code are not problems of the task', async () => {
  const { store, outside, build } = await createWorld({ changes: { stage: 'implement' } });
  const controller = new AbortController();
  outside.resolve = async () => {
    controller.abort();
    throw new Error('読み取りを中断しました');
  };
  await assert.rejects(build(controller.signal), { name: 'AbortError' });
  outside.resolve = async () => {
    throw new TypeError('value is not a function');
  };
  await assert.rejects(build(), TypeError);
  store.object = async () => {
    throw new StoreError('database');
  };
  await assert.rejects(build(), { code: 'database' });
});

test('a credential takes over the connection, but no reference', async () => {
  const login = JSON.stringify({ tokens: { access_token: secret } });
  const connections: [Auth, unknown][] = [
    [{ mode: 'runtime' }, { mode: 'runtime', value: '' }],
    [
      { mode: 'subscription', auth_file: '/synthetic/auth.json' },
      { mode: 'subscription', value: login },
    ],
    [
      { mode: 'openai-compatible', secret: 'env:MODEL_KEY', base_url: 'https://models.example/v1' },
      { mode: 'openai-compatible', value: secret, base_url: 'https://models.example/v1' },
    ],
  ];
  for (const [auth, credential] of connections) {
    const fixed: Partial<Pinned> = { roles: { implement: { agent: { provider: 'codex' }, auth } } };
    const { outside, request } = await createWorld({ changes: { stage: 'implement' }, fixed });
    outside.subscription = async (path) => (path === '/synthetic/auth.json' ? login : '');
    assert.deepEqual((await request()).credential, credential);
  }
});

test('an aid ends when the current settings withdraw it', async () => {
  const project = { discovery: true };
  const { config, request } = await createWorld({ changes: { stage: 'implement' }, project });
  assert.equal((await request()).discovery, true);
  config.projects.stock = pinned.project;
  assert.equal((await request()).discovery, false);
});

test('a request only names packed skills, which need a shared environment', async () => {
  const { material } = packed(pack);
  const fixed: Partial<Pinned> = { context: { implement: material } };
  const changes: Partial<NewTask> = { stage: 'implement', manifest_digest, workspace: space };
  const shared = await createWorld({ changes, fixed, attempt: { spec: sharedSpec('implement') } });
  const sent = await shared.request();
  assert.deepEqual(sent.context, material);
  for (const { data } of Object.values(pack)) assert.ok(!JSON.stringify(sent).includes(data));

  const separate = await createWorld({ changes: { stage: 'implement' }, fixed });
  const { code, message } = await separate.problem();
  assert.equal(code, 'request');
  assert.match(message, /workspace: task/);
});

test('a shared environment only receives the difference to the base that it holds', async () => {
  const changes: Partial<NewTask> = { stage: 'implement', manifest_digest, workspace: space };
  const spec = sharedSpec('implement');
  const shared = await createWorld({ changes, attempt: { spec } });
  const { files: sent, workspace } = await shared.request();
  assert.deepEqual([sent, workspace], [{}, { digest: manifest_digest, delta: {} }]);

  const refused: Setup[] = [
    { changes: { ...changes, workspace: { ...space, loaded: false } }, attempt: { spec } },
    // The attempt was reserved for another environment.
    { changes },
    { changes: { stage: 'implement', remote_source: true } },
  ];
  for (const setup of refused) {
    const { problem } = await createWorld(setup);
    assert.equal((await problem()).code, 'snapshot');
  }
});
