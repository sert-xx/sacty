import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, ContextVersion, GitLayer, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { DecisionRecord, Deliverable } from '@sacty/contracts/policy';
import type { PriceList, PriceSource } from '@sacty/contracts/pricing';
import { StoreError, type Event, type Object as StoredObject, type Store } from '@sacty/contracts/store';
import type {
  AttemptRecord,
  Feedback,
  FeedbackMode,
  Input,
  Pinned,
  SharingMode,
  Task,
  Version,
} from '@sacty/contracts/task';
import { bindObservation, observerLenses } from '@sacty/domain/policy';
import { judgmentBasis, target } from '@sacty/domain/task';
import { recordVerification } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { addInspection, addResponse, addTrial } from '../src/outputs.js';
import type { Contexts } from '../src/ports.js';
import { createRecords } from '../src/records.js';
import { openTasks } from '../src/tasks.js';
import { watchedFailure } from '../src/watches.js';
import { memoryStore, newTask, pinnedSettings, requester, reviewer } from './support.js';

const command = ['npm', 'test'];
const stock: Project = { path: '/synthetic', branch: 'main', checks: [command], max_files: 0, max_lines: 0 };
const agent = { provider: 'codex' } as const;
const auth = { mode: 'subscription' } as const;
const layer: GitLayer = {
  name: 'team',
  github: 'example/rules',
  ref: 'refs/heads/main',
  decisions: true,
  write: 'pull_request',
};
const versions: ContextVersion[] = [
  {
    name: 'team',
    github: 'example/rules',
    ref: 'refs/heads/main',
    decisions: true,
    commit: 'c1',
    digest: 'd1',
  },
];
const pinned: Pinned = {
  ...pinnedSettings(60),
  versions,
  project: { ...stock, pages: undefined },
  roles: { respond: { agent, auth }, decide: { agent, auth } },
};
const nothing = { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [] };
const quote = '残数は出庫後に減る';
const event = { kind: 'changed', detail: '' };

const unused = async (): Promise<never> => {
  throw new Error('この試験では使いません');
};

/** Every operation of these tests comes from the same person, who has not made the request. */
function recordsFor(deps: Parameters<typeof createRecords>[0]) {
  const records = createRecords(deps);
  return {
    ...records,
    annotate: (id: string, feedback: Feedback, signal?: AbortSignal) =>
      records.annotate(id, feedback, reviewer, signal),
    sharing: (ref: string, revision: number, mode: SharingMode, signal?: AbortSignal) =>
      records.sharing(ref, revision, mode, reviewer, signal),
  };
}

function createWorld() {
  const memory = memoryStore();
  const history: (Event & { id: string })[] = [];
  const reads: string[] = [];
  const store: Store = {
    ...memory,
    shared: false,
    get(id) {
      reads.push(id);
      return memory.get(id);
    },
    async save(draft, change, objects) {
      const saved = await memory.save(draft, change, objects);
      history.push({ ...change, id: saved.id, revision: saved.revision, at: saved.updated });
      return saved;
    },
    revisions: async (limit) => (await memory.list(limit)).map(({ id, revision }) => ({ id, revision })),
    positions: unused,
    events: async (id) =>
      history
        .filter((item) => item.id === id)
        .map(({ revision, at, kind, detail }) => ({ revision, at, kind, detail })),
    objectOwners: async (name) =>
      [...memory.contents.keys()].filter((key) => key.endsWith(`/${name}`)).map((key) => key.split('/', 1)[0]),
    objectOwner: unused,
    workset: unused,
    scan: unused,
    page: unused,
    withLease: unused,
    close: unused,
  };
  const tasks = openTasks(store);
  const config: Config = {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'lead',
      plan_agent: 'lead',
      review_agent: 'lead',
      orchestrator: 'lead',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 2,
    },
    projects: { stock, other: stock },
    contexts: { base: {} },
    backends: { local: pinned.backend },
    providers: { codex: { auth } },
    agents: { lead: agent },
  };
  const layers = [layer];
  const contexts: Contexts = {
    layers: () => layers,
    load: unused,
    files: unused,
    edit: unused,
    propose: unused,
  };
  const deps = { tasks, store, contexts, settings: async () => ({ config, revision: 0 }), now: () => 0 };

  function draft(id: string, input: Partial<Input>, changes: Partial<Task>): Task {
    return {
      ...newTask({ id }),
      input: { ...newTask().input, ...input },
      pin_digest: digest(pinned),
      context_digest: digest(pinned.context),
      context_versions: versions,
      revision: 0,
      created: 0,
      updated: 0,
      ...changes,
    };
  }

  async function keep(next: Task, objects: StoredObject[]): Promise<Task> {
    const change = { event, objects: [evidence('pin', pinned), ...objects] };
    const task = { ...next, created_by: requester };
    return (await tasks.create({ key: next.id, input_hash: next.id }, task, change)).task;
  }

  /** A change whose only check has run, at the end of the work. */
  async function finish(id: string, check: Check, input: Partial<Input>): Promise<Task> {
    const version: Version = { delta: { 'src/stock.ts': { data: 'MA==' } }, patch: '+0\n' };
    const candidate = {
      id: 'edit',
      digest: digest(version),
      paths: ['src/stock.ts'],
      added: 1,
      deleted: 0,
      summary: '0 を表示する',
    };
    const checks = [check];
    const next = draft(id, input, { stage: 'verify', candidate, checks, checked: candidate.digest });
    next.check_seal = digest(checks);
    next.answers = { 'respond-1': { question: '単位は要りますか', answer: '個数で表示する', revision: 1 } };
    const spec = { id: 'verify', image: 'worker', stage: 'verify', ttl_seconds: 60 } as const;
    const attempt = { started: 1, deadline: 2, created: true, confirmed: true, dispatched: true };
    const active = { spec, digest: candidate.digest, ...attempt };
    const { verification } = recordVerification({ ...next, active }, checks, undefined);
    next.verifications = [verification];
    const record = evidence('checks/verify', { digest: candidate.digest, checks });
    const objects = [evidence('version/edit', version), record];
    if (check.exit !== 0) {
      next.state = 'blocked';
      next.problem = { code: 'rework_limit', message: '' };
      const outcome = { status: 'check_failed', decision: '検証に失敗', required: 1 } as const;
      return keep(next, [...objects, await addTrial(deps, next, pinned, outcome, record)]);
    }

    next.state = 'ready';
    next.stage = 'decide';
    const reports = observerLenses().map((lens) =>
      bindObservation({ summary: '確認しました', signals: [] }, lens, target(next)),
    );
    next.reports = Object.fromEntries(reports.map((report) => [report.lens, report]));
    const decision: DecisionRecord = {
      id: 'decide',
      candidate_id: candidate.id,
      digest: candidate.digest,
      ...judgmentBasis(next, []),
      judgment: { verdict: 'pass', action: '条件を満たします', responses: [] },
    };
    next.decisions = [decision];
    const ruling = evidence('decision/decide', decision);
    const outcome = { status: 'verified', decision: decision.judgment.action, required: 1 } as const;
    return keep(next, [...objects, ruling, await addTrial(deps, next, pinned, outcome, ruling)]);
  }

  /** Another person or process changes the task. */
  async function change(id: string, edit: (task: Task) => StoredObject[] | undefined): Promise<Task> {
    const stored = await tasks.get(id);
    const next = structuredClone(stored.task);
    const objects = edit(next) ?? [];
    return (await tasks.save(stored, next, { event, objects })).task;
  }

  return {
    memory,
    reads,
    config,
    layers,
    deps,
    records: recordsFor(deps),
    change,
    ready: (id: string, input: Partial<Input> = {}) =>
      finish(id, { command, exit: 0, output: '1 件成功', truncated: false, duration_ms: 1 }, input),
    blocked: (id: string, input: Partial<Input> = {}) =>
      finish(id, { command, exit: 1, output: 'FAIL 在庫 want 3', truncated: false, duration_ms: 1 }, input),
    deliver(id: string, content: Deliverable, from?: string[]): Promise<Task> {
      const next = draft(id, from === undefined ? {} : { from }, { state: 'delivered', stage: 'respond' });
      const references = from?.map((ref) => ({ ref, text: '' }));
      return keep(next, [addResponse(next, content, { references }, false)]);
    },
    recorded: (id: string, attempts: AttemptRecord[]) => keep(draft(id, {}, { attempts }), []),
    /** A later edition by the same task. */
    revise: (id: string, content: Deliverable) => change(id, (next) => [addResponse(next, content, {}, false)]),
    withoutSettings: () =>
      recordsFor({ ...deps, settings: async () => Promise.reject(new Error('接続できません')) }),
    async stop(ref: string): Promise<Task> {
      const { revision } = (await tasks.get(ref.split('@')[0])).task;
      return recordsFor(deps).sharing(ref, revision, 'stop');
    },
  };
}

type World = ReturnType<typeof createWorld>;

function assess({ records }: World, { id, revision }: Task, ref: string, mode: FeedbackMode): Promise<Task> {
  return records.annotate(id, { revision, ref, mode, reason: '前提が誤っていました' });
}

test('only the displayed and confirmed change is delivered', async () => {
  const world = createWorld();
  const { records } = world;
  const { candidate } = await world.ready('a');
  assert.ok(candidate);
  assert.equal(await records.patch('a', true), '+0\n');
  assert.equal(await records.patchAt('a', true, candidate.digest), '+0\n');
  for (const other of ['', 'other']) {
    await assert.rejects(records.patchAt('a', false, other), { code: 'conflict' });
  }

  await world.blocked('b');
  assert.equal(await records.patch('b', false), '+0\n');
  await assert.rejects(records.patch('b', true), { code: 'not_ready' });
  // An open publication holds back every decision, but not the approved change itself.
  await world.change('a', (next) => void (next.state = 'publishing'));
  assert.equal(await records.patchAt('a', true, candidate.digest), '+0\n');
  await world.change('a', (next) => void (next.state = 'queued'));
  await assert.rejects(records.patch('a', true), { code: 'not_ready' });
  await world.deliver('c', { ...nothing, answer: quote });
  await assert.rejects(records.patch('c', false), { code: 'not_ready' });
});

test('a change with missing or altered evidence is never delivered', async () => {
  const world = createWorld();
  await world.ready('a');
  const { contents } = world.memory;
  for (const name of ['version/edit', 'checks/verify', 'decision/decide', 'pin']) {
    const original = contents.get(`a/${name}`);
    assert.ok(original);
    contents.set(`a/${name}`, Buffer.from('{}'));
    await assert.rejects(world.records.patch('a', true), { code: 'snapshot' }, name);
    contents.delete(`a/${name}`);
    await assert.rejects(world.records.patch('a', true), { code: 'snapshot' }, name);
    contents.set(`a/${name}`, original);
  }
  await world.change('a', ({ verifications = [] }) => void (verifications[0].record_digest = 'other'));
  await assert.rejects(world.records.patch('a', true), { code: 'snapshot' });
});

test('a stopped source blocks the delivery, but not the view of the change', async () => {
  const world = createWorld();
  await world.deliver('origin', { ...nothing, answer: quote });
  await world.ready('a', { from: ['origin@1'] });
  assert.equal(await world.records.patch('a', true), '+0\n');
  await assert.rejects(world.withoutSettings().patch('a', true), { code: 'external' });
  await world.stop('origin@1');
  await assert.rejects(world.records.patch('a', true), { code: 'sharing' });
  assert.equal(await world.records.patch('a', false), '+0\n');
});

test('a published change tells about a stop, and is not handed over meanwhile', async () => {
  const world = createWorld();
  await world.deliver('origin', { ...nothing, answer: quote });
  await world.ready('a', { from: ['origin@1'] });
  const publish = (next: Task): undefined =>
    void Object.assign(next, { state: 'published', pr_status: 'open' });
  await world.change('a', publish);
  assert.equal((await world.records.detail('a')).source_warning, undefined);
  await world.stop('origin@1');
  assert.match((await world.records.detail('a')).source_warning ?? '', /引き継ぎが停止中/);
  await assert.rejects(world.records.patch('a', true), { code: 'sharing' });

  // Nor does a merge lift the stop.
  await world.ready('b');
  await world.change('b', publish);
  await world.stop('b@1');
  await world.change('b', (next) => void (next.pr_status = 'merged'));
  const { source_warning, task } = await world.records.detail('b');
  assert.deepEqual([source_warning, task.outputs?.at(-1)?.withdrawn], [undefined, true]);
  await assert.rejects(world.records.patch('b', true), { code: 'sharing' });
});

test('a withdrawn permission blocks the delivery until it is restored, but not the view', async () => {
  const world = createWorld();
  const { config, records } = world;
  await world.ready('a');
  await world.change('a', (next) => void (next.state = 'approved'));
  const { stock: permitted, ...others } = config.projects;
  const withdrawn = [
    others,
    { ...others, stock: { ...permitted, path: '/another' } },
    { ...others, stock: { ...permitted, source_paths: ['docs'] } },
  ];
  for (const projects of withdrawn) {
    config.projects = projects;
    const refused = { code: 'scope', message: /許可されていません.*元の内容に戻し/ };
    await assert.rejects(records.patch('a', true), refused);
    assert.equal(await records.patch('a', false), '+0\n');
  }
  await assert.rejects(world.withoutSettings().patch('a', true), { code: 'external' });

  // Nothing runs for a patch, so it needs neither an agent nor a place to run.
  Object.assign(config, { projects: { ...others, stock: permitted }, agents: {}, providers: {}, backends: {} });
  assert.equal(await records.patch('a', true), '+0\n');
  assert.equal((await records.get('a')).state, 'approved');
});

test('a rejection stops one version and keeps its original record', async () => {
  const world = createWorld();
  const { records } = world;
  const before = await world.ready('a');
  const rejected = await assess(world, before, 'decision-1', 'reject');
  assert.equal(rejected.state, 'ready');
  assert.deepEqual(rejected.decisions, before.decisions);
  assert.equal(rejected.outputs?.[0].withdrawn, true);
  assert.deepEqual(rejected.outputs?.[0].holds, ['decision-1']);
  assert.deepEqual(rejected.created_by, requester);

  const { actions, judgment } = await records.detail('a');
  assert.equal(judgment?.verdict, 'pass');
  assert.ok(!actions.includes('accept'));
  await assert.rejects(records.patch('a', true), { code: 'sharing' });
  await assert.rejects(records.sharing('a@1', rejected.revision, 'resume'), {
    code: 'action',
    message: /解除/,
  });
  assert.equal((await records.artifact('stock', 'a@1')).trial?.record, 'decision/decide');
  await assert.rejects(assess(world, before, 'decision-1', 'clear'), { code: 'conflict' });

  // Removing the objection does not share the version again by itself.
  const cleared = await assess(world, rejected, 'decision-1', 'clear');
  assert.equal(cleared.outputs?.[0].withdrawn, true);
  assert.equal(cleared.outputs?.[0].holds, undefined);
  await records.sharing('a@1', cleared.revision, 'resume');
  assert.equal(await records.patch('a', true), '+0\n');
  assert.deepEqual(
    (await records.detail('a')).history.map(({ kind, by }) => [kind, by]),
    [
      ['changed', undefined],
      ['feedback', reviewer],
      ['feedback', reviewer],
      ['sharing', reviewer],
    ],
  );
  const [entry] = (await records.recall('a', { ref: 'decision-1' })).entries;
  assert.deepEqual(
    entry.notes?.map(({ mode }) => mode),
    ['reject', 'clear'],
  );
});

test('the history tells that a rejection has ended the approval', async () => {
  const world = createWorld();
  await world.ready('a');
  const problem = { code: 'publish', message: '公開できませんでした' };
  const approved = await world.change('a', (next) => void Object.assign(next, { state: 'approved', problem }));
  const rejected = await assess(world, approved, 'decision-1', 'reject');
  assert.deepEqual([rejected.state, rejected.problem], ['ready', undefined]);
  const recorded = (await world.deps.store.events('a')).at(-1);
  assert.match(recorded?.detail ?? '', /^decision-1.*この版の承認を取り消しました$/);
});

test('an assessment that does not fit the record changes nothing', async () => {
  const world = createWorld();
  const task = await world.ready('a');
  const { revision } = task;
  const reason = '理由';
  const attempts: [Feedback, string][] = [
    [{ revision, ref: 'request', mode: 'reject', reason }, 'action'],
    [{ revision, ref: 'check-1-1', mode: 'withdraw', reason }, 'action'],
    [{ revision, ref: 'decision-1', mode: 'watch', reason }, 'action'],
    [{ revision, ref: 'decision-1', mode: 'clear', reason }, 'action'],
    [{ revision, ref: 'decision-23', mode: 'reject', reason }, 'not_found'],
    [{ revision, ref: '../other', mode: 'reject', reason }, 'not_found'],
    [{ revision, ref: 'decision-1', mode: 'reject', reason: ' ' }, 'invalid'],
    [{ revision, ref: 'decision-1', mode: 'reject', reason: '1\n2' }, 'invalid'],
    [{ revision: revision + 1, ref: 'decision-1', mode: 'reject', reason }, 'conflict'],
  ];
  for (const [feedback, code] of attempts) {
    await assert.rejects(world.records.annotate('a', feedback), { code }, JSON.stringify(feedback));
  }
  const forged = { revision, ref: 'decision-1', mode: 'reject', reason, created_by: requester } as const;
  await assert.rejects(world.records.annotate('a', forged), { code: 'invalid' });
  const valid = { revision, ref: 'decision-1', mode: 'reject', reason } as const;
  await assert.rejects(world.records.annotate('a', valid, AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual(await world.records.get('a'), task);
});

test('a stop needs no settings, but sharing again does', async () => {
  const world = createWorld();
  const offline = world.withoutSettings();
  const task = await world.ready('a');
  const stopped = await offline.sharing('a@1', task.revision, 'stop');
  assert.equal(stopped.outputs?.[0].withdrawn, true);
  await assert.rejects(offline.sharing('a@1', stopped.revision, 'resume'), { code: 'external' });
  world.config.projects.stock = { ...stock, source_paths: ['docs'] };
  await assert.rejects(world.records.sharing('a@1', stopped.revision, 'resume'), { code: 'sharing' });
  world.config.projects.stock = stock;
  const resumed = await world.records.sharing('a@1', stopped.revision, 'resume');
  assert.equal(resumed.outputs?.[0].withdrawn, undefined);
  const { revision } = resumed;
  const feedback = { revision, ref: 'decision-1', mode: 'reject', reason: '理由' } as const;
  assert.equal((await offline.annotate('a', feedback)).outputs?.[0].withdrawn, true);
});

test('sharing changes only the displayed state of a known result', async () => {
  const world = createWorld();
  const { records } = world;
  const { revision } = await world.deliver('a', { ...nothing, answer: quote });
  await assert.rejects(records.sharing('a@1', revision + 1, 'stop'), { code: 'conflict' });
  await assert.rejects(records.sharing('a@1', revision, 'resume'), { code: 'action' });
  for (const ref of ['a@2', 'missing@1', '../a']) {
    await assert.rejects(records.sharing(ref, revision, 'stop'), { code: 'reference' });
  }
  const pending = { target: 'guide', ref: 'a@1', revision, preview: 'p', edition: 'e' };
  const publishing = await world.change('a', (next) => void (next.page_pending = pending));
  await assert.rejects(records.sharing('a@1', publishing.revision, 'stop'), { code: 'action' });
  assert.equal((await records.get('a')).revision, publishing.revision);
});

test('a withdrawn check stops the trial that failed on it, not a later one of the change', async () => {
  const world = createWorld();
  const [failed] = (await world.blocked('a')).outputs ?? [];
  const task = await world.change('a', (next) => void (next.outputs = [failed, { ...failed, ref: 'a@2' }]));
  const stopped = await assess(world, task, 'check-1-1', 'withdraw');
  assert.deepEqual(
    stopped.outputs?.map(({ withdrawn, holds }) => [withdrawn, holds]),
    [
      [true, ['check-1-1']],
      [undefined, undefined],
    ],
  );
  assert.deepEqual(stopped.verifications, task.verifications);

  // To resume the change does not lift the objection to that run.
  const paused = await world.stop('a@2');
  const resumed = await world.records.sharing('a@2', paused.revision, 'resume');
  assert.deepEqual(
    resumed.outputs?.map(({ withdrawn }) => withdrawn),
    [true, undefined],
  );
});

test('to clear a log never lifts the stop that a person made before it', async () => {
  const world = createWorld();
  await world.blocked('a');
  const stopped = await assess(world, await world.stop('a@1'), 'check-1-1', 'withdraw');
  assert.deepEqual(stopped.outputs?.[0].holds, ['check-1-1']);
  const refused = { code: 'action', message: /解除/ };
  await assert.rejects(world.records.sharing('a@1', stopped.revision, 'resume'), refused);

  const cleared = await assess(world, stopped, 'check-1-1', 'clear');
  assert.deepEqual([cleared.outputs?.[0].withdrawn, cleared.outputs?.[0].holds], [true, undefined]);
  const resumed = await world.records.sharing('a@1', cleared.revision, 'resume');
  assert.equal(resumed.outputs?.[0].withdrawn, undefined);
});

test('a watched failure is found by another task until a person stops it', async () => {
  const world = createWorld();
  const { deps, config } = world;
  const first = await world.blocked('a');
  const other = await world.blocked('b');
  const diagnostic = first.verifications?.[0].diagnostic ?? '';
  const find = (task: Task, wanted = diagnostic) => watchedFailure(deps, task, pinned, wanted);
  assert.equal(await find(other), undefined);

  const watched = await assess(world, first, 'check-1-1', 'watch');
  assert.equal(watched.outputs?.[0].withdrawn, undefined);
  assert.deepEqual(await find(other), { task: 'a', ref: 'check-1-1' });
  assert.equal(await find(watched), undefined);
  assert.equal(await find(other, 'another'), undefined);
  assert.equal(await find(other, ''), undefined);
  assert.equal(await find(await world.blocked('c', { project: 'other' })), undefined);

  config.projects.stock = { ...stock, source_paths: ['docs'] };
  assert.equal(await find(other), undefined);
  config.projects.stock = stock;
  const store = { ...deps.store, objectOwners: async () => Promise.reject(new StoreError('database')) };
  await assert.rejects(watchedFailure({ ...deps, store }, other, pinned, diagnostic), { code: 'database' });

  // The key stays, but the last assessment decides.
  const cleared = await assess(world, watched, 'check-1-1', 'clear');
  assert.equal(await find(other), undefined);
  const again = await assess(world, cleared, 'check-1-1', 'watch');
  assert.deepEqual(await find(other), { task: 'a', ref: 'check-1-1' });
  await assess(world, again, 'check-1-1', 'withdraw');
  assert.equal(await find(other), undefined);
});

test('the detail shows one state of the task with its creator and evidence', async () => {
  const world = createWorld();
  const task = await world.ready('a');
  const later = { revision: task.revision + 1, at: 1, kind: 'later', detail: '' };
  const { events } = world.deps.store;
  const store = { ...world.deps.store, events: async (id: string) => [...(await events(id)), later] };
  const detail = await createRecords({ ...world.deps, store }).detail('a');
  assert.deepEqual(detail.task, task);
  assert.deepEqual(detail.task.created_by, requester);
  assert.deepEqual(
    detail.history.map(({ kind }) => kind),
    ['changed'],
  );
  assert.deepEqual(detail.criteria, task.input.criteria);
  assert.equal(detail.decision.verdict, 'pass');
  assert.ok(detail.actions.includes('accept'));
  for (const absent of [
    'artifact',
    'source_changes',
    'source_warning',
    'exchange',
    'pull_posts',
    'revised',
    'withdrawn',
    'comparisons',
  ]) {
    assert.ok(!Object.hasOwn(detail, absent), absent);
  }

  // The clients show this selection, so it names the operators as the history does.
  const kinds = ['candidate', 'revise', 'rework_limit', 'revise'];
  const asked = kinds.map((kind) => ({ revision: task.revision, at: 1, kind, detail: '' }));
  const revising = { ...store, events: async () => [...asked, later] };
  const { exchange, history } = await createRecords({ ...world.deps, store: revising }).detail('a');
  assert.deepEqual(exchange, { origin: history[1], asked: history[3] });
  assert.equal(exchange?.origin?.by, null);

  await world.deliver('b', { ...nothing, answer: quote });
  assert.equal((await world.records.detail('b')).artifact?.content.answer, quote);
  world.memory.contents.delete('b/artifact/b@1');
  await assert.rejects(world.records.detail('b'), { code: 'snapshot' });
  await assert.rejects(world.records.detail('missing'), { code: 'not_found' });
});

test('the detail adds up the stored amounts without a price of the operator', async () => {
  const world = createWorld();
  const { records } = world;
  const sources: PriceSource[] = [
    { provider: 'codex', url: 'https://example.com/prices', confirmed: '2026-01-01', terms: '標準料金' },
  ];
  const common: PriceList = {
    codex: { special: { rates: { input: 0.8125 }, overridden: true } },
    claude: {},
  };
  world.config.pricing = { edition: 'e1', sources: { e1: sources }, common };
  const first: AttemptRecord = {
    id: 'first',
    revision: 1,
    stage: 'respond',
    digest: 'd1',
    agent: { provider: 'codex', auth: 'api-key' },
    started: 1,
    usage: { status: 'reported', usd: 0.5, edition: 'e1' },
  };
  const lost: AttemptRecord = { ...first, id: 'lost', code: 'lost', usage: { status: 'unobserved' } };
  await world.recorded('a', [first, lost]);
  const detail = await records.detail('a');
  const known = { attempts: 2, usd: 0.5, unknown: 1, partial: 0, subscription: 0, reported: 0 };
  assert.deepEqual(detail.cost, { ...known, editions: [{ name: 'e1', sources }] });
  assert.doesNotMatch(JSON.stringify(detail), /0\.8125/);
  // The amounts do not depend on the settings in force.
  const offline = await world.withoutSettings().detail('a');
  assert.deepEqual(offline.cost, { ...known, editions: [{ name: 'e1' }] });

  await world.recorded('b', []);
  const { cost } = await records.detail('b');
  assert.deepEqual([cost?.attempts, cost?.usd], [0, undefined]);
  // Nothing is known about a task from before these records.
  await world.ready('c');
  assert.equal(Object.hasOwn(await records.detail('c'), 'cost'), false);
});

test('a later edition of a source is shown without changing the reader', async () => {
  const cases: [string, Partial<Deliverable>, number | undefined][] = [
    ['same', { answer: `${quote}。例外はない` }, 1],
    ['moved', { answer: '別の結論', assumptions: [quote] }, 2],
    ['ambiguous', { answer: quote, assumptions: [quote] }, undefined],
    ['missing', { answer: '別の結論' }, undefined],
  ];
  for (const [position, content, line] of cases) {
    const world = createWorld();
    const { records } = world;
    await world.deliver('a', { ...nothing, answer: quote });
    const citation = { source: '@1', quote, fact: '現状の動作', line: 1 };
    const reader = await world.deliver('b', { ...nothing, answer: '結論', evidence: [citation] }, ['a@1']);
    assert.equal((await records.detail('b')).source_changes, undefined);

    await world.revise('a', { ...nothing, ...content });
    const detail = await records.detail('b');
    assert.deepEqual(detail.task, reader);
    assert.equal(detail.source_warning, undefined);
    const [change, ...others] = detail.source_changes ?? [];
    assert.equal(others.length, 0);
    assert.deepEqual([change.ref, change.latest, change.status], ['a@1', 'a@2', 'compared']);
    assert.equal(change.before?.summary, quote);
    const [found] = change.quotes ?? [];
    assert.deepEqual([found.position, found.new_line, found.used_by], [position, line, undefined]);

    await world.stop('a@2');
    const [stopped] = (await records.detail('b')).source_changes ?? [];
    assert.deepEqual(stopped, { ref: 'a@1', latest: 'a@2', status: 'withdrawn' });
    await world.stop('a@1');
    const revoked = await records.detail('b');
    assert.match(revoked.source_warning ?? '', /停止中/);
    assert.equal(revoked.source_changes, undefined);
  }
});

test('a change behind another source names the result that cites it', async () => {
  const world = createWorld();
  await world.deliver('a', { ...nothing, answer: quote });
  const citation = { source: '@1', quote, fact: '現状の動作', line: 1 };
  await world.deliver('b', { ...nothing, answer: '中間の結論', evidence: [citation] }, ['a@1']);
  await world.deliver('c', { ...nothing, answer: '結論' }, ['b@1']);
  await world.revise('a', { ...nothing, answer: '別の結論' });
  const [change] = (await world.records.detail('c')).source_changes ?? [];
  assert.equal(change.ancestor, true);
  assert.deepEqual(
    change.quotes?.map(({ used_by, position }) => [used_by, position]),
    [['b@1', 'missing']],
  );
});

test('a later inspection is announced without its findings', async () => {
  const world = createWorld();
  await world.deliver('a', { ...nothing, answer: quote });
  await world.deliver('b', { ...nothing, answer: '結論' }, ['a@1']);
  const report = { summary: '非公開の要約', items: [], limit: '非公開の範囲' };
  await world.change('a', (next) => [addInspection(next, report)]);
  const { source_changes } = await world.records.detail('b');
  assert.deepEqual(source_changes, [{ ref: 'a@1', latest: 'a@2', status: 'internal' }]);
});

test('unreadable settings hide the sources, not the task', async () => {
  const world = createWorld();
  await world.deliver('a', { ...nothing, answer: quote });
  await world.deliver('b', { ...nothing, answer: '結論' }, ['a@1']);
  const { artifact, source_warning } = await world.withoutSettings().detail('b');
  assert.equal(artifact?.content.answer, '結論');
  assert.equal(source_warning, '接続できません');
});

test('an artifact is found only in its own project', async () => {
  const world = createWorld();
  await world.deliver('a', { ...nothing, answer: quote });
  await world.stop('a@1');
  for (const project of ['', 'stock']) {
    assert.equal((await world.records.artifact(project, 'a@1')).content.answer, quote);
  }
  for (const [project, ref] of [
    ['other', 'a@1'],
    ['', 'a@9'],
    ['', 'missing@1'],
  ]) {
    await assert.rejects(world.records.artifact(project, ref), { code: 'reference' });
  }
});

test('an opened record offers only what the settings and the person permit', async () => {
  const world = createWorld();
  const { records, layers } = world;
  const task = await world.ready('a');
  const answer = { ref: 'answer-respond-1' };
  const ruling = { ref: 'decision-1' };
  assert.equal((await records.recall('a', answer)).decision_text, '個数で表示する');
  const lesson = await records.recall('a', ruling);
  assert.deepEqual([lesson.study_trial, lesson.study_quote], ['a@1', '条件を満たします']);
  assert.equal((await records.recall('a', {})).decision_text, undefined);

  for (const change of [{ write: 'direct' }, { ref: 'refs/heads/next' }, { decisions: false }] as const) {
    layers[0] = { ...layer, ...change };
    assert.equal((await records.recall('a', answer)).decision_text, undefined);
  }
  layers[0] = layer;
  const offline = await world.withoutSettings().recall('a', ruling);
  assert.equal(offline.entries[0].ref, 'decision-1');
  assert.equal(offline.study_trial, undefined);

  await assess(world, task, 'decision-1', 'reject');
  assert.equal((await records.recall('a', ruling)).study_trial, undefined);
  assert.equal((await records.recall('a', answer)).decision_text, undefined);
});

test('a damaged task is named beside the others until it is restored', async () => {
  const world = createWorld();
  const { records, memory, reads } = world;
  await world.ready('a');
  await world.ready('b');
  const record = memory.records.get('a');
  assert.ok(record);
  memory.records.set('a', { ...record, body: {} as Task });
  reads.length = 0;

  for (let poll = 0; poll < 2; poll += 1) {
    const [intact, damaged] = await records.rows(10);
    assert.ok('title' in intact && 'damaged' in damaged);
    assert.deepEqual([intact.id, damaged.id, damaged.state], ['b', 'a', 'ready']);
    assert.match(damaged.damaged, /タスク a .*バックアップ/);
  }
  assert.deepEqual(reads, ['b', 'a', 'a']);
  await assert.rejects(records.detail('a'), { code: 'damaged' });

  // The revision is the same as before the damage.
  memory.records.set('a', record);
  const [, restored] = await records.rows(10);
  assert.ok('title' in restored);

  const store = { ...world.deps.store, get: async () => Promise.reject(new StoreError('database')) };
  const unreachable = createRecords({ ...world.deps, store, tasks: openTasks(store) });
  await assert.rejects(unreachable.rows(10), { code: 'database' });
});

test('the list reads a task again only after a change and never shows a request', async () => {
  const world = createWorld();
  const { records, reads } = world;
  await world.deliver('a', { ...nothing, answer: '非公開の結論' });
  await world.ready('b', { request: '非公開の本文' });
  await world.stop('a@1');
  reads.length = 0;

  const first = await records.rows(10);
  assert.deepEqual(
    first.map(({ id }) => id),
    ['a', 'b'],
  );
  const [delivered] = first;
  assert.ok('outputs' in delivered);
  assert.deepEqual(delivered.outputs, [{ ref: 'a@1', kind: 'research', withdrawn: true }]);
  assert.deepEqual(delivered.created_by, requester);
  assert.doesNotMatch(JSON.stringify(first), /非公開/);
  assert.deepEqual(reads.splice(0), ['a', 'b']);
  assert.deepEqual(await records.rows(10), first);
  assert.deepEqual(reads, []);

  await world.change('b', (next) => void (next.state = 'approved'));
  reads.length = 0;
  const [approved] = await records.rows(1);
  assert.equal(approved.state, 'approved');
  assert.deepEqual(reads, ['b']);
  assert.ok('standing' in approved);
  assert.deepEqual(approved.standing, { group: 'result', code: 'approved' });
  assert.deepEqual((await records.detail('b')).standing, approved.standing);
  assert.deepEqual(
    (await records.list(1)).map(({ id }) => id),
    ['b'],
  );
});
