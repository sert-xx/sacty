import assert from 'node:assert/strict';
import test from 'node:test';

import type { Agent, Auth, Backend, Bundle, Config, ContextVersion, Denial } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Citation, DecisionRecord, Deliverable } from '@sacty/contracts/policy';
import type { FixedDefinition } from '@sacty/contracts/project';
import { StoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type {
  Artifact,
  ContextChange,
  ContextEdit,
  ContextRecord,
  Feedback,
  KnowledgeRequest,
  Pinned,
  Task,
} from '@sacty/contracts/task';

import { decisionNotice } from '../src/decision-source.js';
import { evidence } from '../src/evidence.js';
import { citesRecord, lessonText } from '../src/guidance/draft.js';
import { createGuidance } from '../src/guidance.js';
import { original } from '../src/history.js';
import { createStudy } from '../src/outputs.js';
import type { Contexts, ContextSelection, ProjectReading, Projects } from '../src/ports.js';
import { openTasks, type NewTask, type Tasks } from '../src/tasks.js';
import { pack, packed } from './pack-support.js';
import { memoryStore, newTask, pinnedSettings, reviewer } from './support.js';

const auth: Auth = { mode: 'api-key', secret: 'synthetic-ref' };
const lead: Agent = { provider: 'claude', model: 'synthetic-model' };
const version: ContextVersion = {
  name: 'team',
  github: 'example/rules',
  ref: 'refs/heads/main',
  commit: 'a'.repeat(40),
  digest: 'd'.repeat(64),
  decisions: true,
};
const fixed: Pinned = {
  ...pinnedSettings(60),
  context: bundle('初版'),
  versions: [version],
  roles: { respond: { agent: lead, auth }, decide: { agent: lead, auth } },
};
const later: ContextVersion = { ...version, commit: 'c'.repeat(40) };

const id = 'a'.repeat(32);
const sourceId = 'b'.repeat(32);
const question = 'モデルが書いた質問';
const words = '管理番号 ABC123 は非公開。在庫が負なら 0 と表示してください。';
const request: KnowledgeRequest = {
  revision: 1,
  layer: 'team',
  name: 'floor',
  ref: 'answer-first',
  when: '在庫の一覧',
  rule: '負の数を 0 と表示する。',
};
const lesson: KnowledgeRequest = { revision: 1, layer: 'team', name: 'display' };
const url = 'https://github.com/example/rules/pull/7';
const nothing: Deliverable = { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [] };

function bundle(text: string): Bundle {
  return { implement: { rules: [{ source: 'team/instructions/common.md', text }], skills: {} } };
}

function changeOf({ file, text, layer, commit }: ContextEdit, seed: string): ContextChange {
  return {
    preview: digest([file, text, layer, seed]),
    base: commit,
    path: file,
    diff: `+${text}`,
    policy: 'pull_request',
    digest: 'composed',
  };
}

/** Every proposal of these tests comes from the same person. */
function guidanceFor(deps: Parameters<typeof createGuidance>[0]) {
  const guidance = createGuidance(deps);
  return {
    ...guidance,
    proposeKnowledge: (target: string, input: KnowledgeRequest, signal?: AbortSignal) =>
      guidance.proposeKnowledge(target, input, reviewer, signal),
  };
}

function createWorld() {
  const store = memoryStore();
  const tasks = openTasks(store);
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
    projects: { stock: { ...fixed.project, pages: undefined } },
    contexts: { base: {} },
    providers: { claude: { auth } },
    agents: { lead },
    backends: { local: fixed.backend },
  };
  const inForce = { config, revision: 1 };
  const loads: ContextSelection[] = [];
  const writes: ContextEdit[] = [];
  /** What other people and processes do between the last comparison and the write. */
  const meanwhile = { act: async (): Promise<void> => {} };

  const contexts: Contexts = {
    layers: () => [],
    async load(_config, names, selection) {
      loads.push(selection);
      const stages = bundle('第二版');
      return Object.fromEntries(
        names.map((name) => [name, { stages, digest: digest(stages), versions: [later] }]),
      );
    },
    files: async () => ({ layers: [], documents: [] }),
    edit: async ({ revision }, edit) => changeOf(edit, `settings ${revision}`),
    async propose(_settings, edit, proposal) {
      const change = changeOf(edit, proposal.evidence);
      if (edit.preview === undefined) return change;
      if (edit.preview !== change.preview) {
        throw Object.assign(new Error('規約が更新されました'), { code: 'conflict' });
      }
      await meanwhile.act();
      await proposal.permit();
      writes.push(edit);
      return { ...change, commit: 'e'.repeat(40), url };
    },
  };
  const deps = {
    tasks,
    contexts,
    settings: async () => ({ ...inForce }),
    compareDecisions: (before: Bundle, after: Bundle, project: string) => ({
      changed: [project, digest(before), digest(after)],
    }),
  };

  /** A paused task with one answer, unless the changes state something else. */
  async function accept(
    changes: Partial<NewTask> = {},
    pinned: Pinned = fixed,
    objects: StoredObject[] = [],
  ): Promise<Task> {
    const task = newTask({
      id,
      state: 'paused',
      stage: 'implement',
      context_digest: digest(pinned.context),
      context_versions: pinned.versions,
      pin_digest: digest(pinned),
      answers: { first: { question, answer: words, revision: 1 } },
      ...changes,
    });
    const change = { event: { kind: 'created', detail: '' }, objects: [evidence('pin', pinned), ...objects] };
    return (await tasks.create({ key: task.id, input_hash: task.id }, task, change)).task;
  }

  /** Delivers a result that the other task can refer to. */
  async function deliverSource(internal?: boolean): Promise<string> {
    const ref = `${sourceId}@1`;
    const content = { ...nothing, answer: '残数は出庫後に減る' };
    const source_text = '調査結果';
    const artifact: Artifact = {
      ref,
      base: 'c0ffee',
      title: '調査',
      request: '',
      content,
      internal,
      source_text,
    };
    const outputs = [{ ref, kind: 'research' as const, digest: digest(artifact), title: '調査' }];
    await accept({ id: sourceId, state: 'delivered', stage: 'respond', outputs }, fixed, [
      evidence(`artifact/${ref}`, artifact),
    ]);
    return ref;
  }

  async function change(
    target: string,
    edit: (task: Task) => void,
    objects: StoredObject[] = [],
  ): Promise<void> {
    const stored = await tasks.get(target);
    const next = structuredClone(stored.task);
    edit(next);
    await tasks.save(stored, next, { event: { kind: 'changed', detail: '' }, objects });
  }

  return {
    store,
    tasks,
    config,
    inForce,
    loads,
    writes,
    meanwhile,
    contexts,
    deps,
    service: guidanceFor(deps),
    accept,
    deliverSource,
    change,
    get: async (): Promise<Task> => (await tasks.get(id)).task,
  };
}

type World = ReturnType<typeof createWorld>;

async function confirmed({ service }: World, input = request): Promise<KnowledgeRequest> {
  const { preview } = await service.proposeKnowledge(id, input);
  return { ...input, preview };
}

function withFrom(from: string[]): Partial<NewTask> {
  return { input: { ...newTask().input, from } };
}

test('the current guidance contains the decisions of a named project only', async () => {
  const { service, loads, config } = createWorld();
  const stages = bundle('第二版');
  const expected = { digest: digest(stages), stages, versions: [later] };
  assert.deepEqual(await service.projectContext('', 'base'), expected);
  assert.deepEqual(await service.projectContext('stock', 'base'), expected);
  assert.deepEqual(loads, [{}, { project: 'stock' }]);

  for (const [project, context] of [
    ['', 'other'],
    ['', 'constructor'],
    ['other', 'base'],
    ['constructor', 'base'],
  ]) {
    await assert.rejects(service.projectContext(project, context), { code: 'scope' });
  }
  config.projects.stock.contexts = ['another'];
  await assert.rejects(service.projectContext('stock', 'base'), { code: 'scope' });
  assert.equal(loads.length, 2);
});

test('the guidance of a task is the one that was fixed for it', async () => {
  const world = createWorld();
  const task = await world.accept();
  assert.deepEqual(await world.service.snapshotContext(id), {
    digest: task.context_digest,
    stages: fixed.context,
    versions: [version],
  });
  assert.equal(world.loads.length, 0);

  await world.change(id, (next) => (next.context_versions = [later]));
  await assert.rejects(world.service.snapshotContext(id), { code: 'snapshot' });
  await world.change(id, (next) => {
    next.context_versions = [version];
    next.context_digest = digest(bundle('第二版'));
  });
  await assert.rejects(world.service.snapshotContext(id), { code: 'snapshot' });
});

test('the guidance of a task tells how it was composed, but not where on this host it was read', async () => {
  const world = createWorld();
  const context_record: ContextRecord = {
    format: 'sacty-v1',
    reader: 1,
    items: [{ kind: 'rule', source: 'team/rules.md', use: 'adopted' }],
    warnings: [{ source: 'team/mcp.yaml', message: 'この機能は使えません' }],
  };
  await world.accept({}, { ...fixed, context_record, context_origins: ['/srv/private-rules'] });
  const material = await world.service.snapshotContext(id);
  assert.deepEqual(material.record, context_record);
  assert.ok(!JSON.stringify(material).includes('private-rules'));
});

/** A world whose project "shop" is defined in Git. */
function withRegistered(guidance: ProjectReading['guidance'], changes: Partial<ProjectReading> = {}) {
  const world = createWorld();
  world.config.registrations = { shop: 'https://git.example.org/team/shop.git' };
  const definition: FixedDefinition = {
    url: 'https://git.example.org/team/shop.git',
    commit: 'f'.repeat(40),
    digest: 'definition',
    definition: {
      name: '店舗',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: {},
    },
  };
  const projects: Projects = {
    read: async () => ({ definition, warnings: [], faults: {}, guidance, ...changes }),
    resolve: async () => assert.fail('a preview decides nothing'),
  };
  return { ...world, service: guidanceFor({ ...world.deps, projects }) };
}

test('a registered project shows its definition, its guidance and what is still missing', async () => {
  const stages = bundle('Git の規約');
  const snapshot = { stages, digest: digest(stages), versions: [later], origins: ['/srv/private-rules'] };
  const { config, loads, service } = withRegistered({ snapshot }, { warnings: ['使わないファイル'] });
  const shown = await service.previewProject('shop');
  const context = { stages, digest: digest(stages), versions: [later] };
  assert.deepEqual([shown.definition.name, shown.context], ['店舗', context]);
  assert.deepEqual(shown.warnings, ['使わないファイル']);
  assert.ok(!JSON.stringify(shown).includes('private-rules'));

  // The name of the project stands for its guidance. The settings have none for it.
  assert.deepEqual(await service.projectContext('shop', 'shop'), context);
  await assert.rejects(service.projectContext('shop', 'base'), { code: 'scope', message: /登録名/ });
  assert.deepEqual(loads, []);

  config.providers = {};
  config.backends = {};
  const { stops = [], warnings } = await service.previewProject('shop');
  assert.deepEqual([stops.length, warnings], [2, ['使わないファイル']]);
  assert.match(stops[0].message, /AI の接続先がない.*providers/);
  assert.match(stops[1].message, /sacty-base .*運用者/);
  assert.match(stops[1].reasons?.join() ?? '', /backends/);
  await assert.rejects(createGuidance(createWorld().deps).previewProject('stock'), { code: 'settings' });
});

test('a preview tells what the CLI in use does with prohibitions, without changing the guidance', async () => {
  const denials: Denial[] = [
    { provider: 'claude', source: 'team/agents/claude/settings.json', rule: 'Read(./private/**)' },
    { provider: 'codex', source: 'team/agents/codex/rules/a.rules', command: ['git', 'push'] },
  ];
  const stages: Bundle = { implement: { rules: [], skills: {}, denials } };
  const snapshot = { stages, digest: digest(stages), versions: [later] };
  const { config, service } = withRegistered({ snapshot });
  const before = await service.previewProject('shop');
  assert.equal(before.warnings, undefined);

  config.agents.author = { provider: 'codex' };
  const { context, preview, warnings = [] } = await service.previewProject('shop');
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /^Claude Code 用の禁止 1 件は、使う CLI（Codex）には適用しません/);
  assert.match(warnings[1], /^実装では、.*直接の呼び出しだけを Codex が拒否します/);
  assert.deepEqual([context, preview], [before.context, before.preview]);

  // With both connected, the preview speaks about the one that may take over as well.
  config.alternates = { author: { provider: 'claude' } };
  const connected = await service.previewProject('shop');
  assert.match(connected.warnings?.[0] ?? '', /Claude Code が引き継いだ工程では適用します/);
  assert.equal(connected.preview, before.preview);
});

test('a preview tells which backends can receive the files of a skill, before a request is refused', async () => {
  const stages: Bundle = { implement: packed(pack).material };
  const snapshot = { stages, digest: digest(stages), versions: [later] };
  const { config, service } = withRegistered({ snapshot });
  const separate: Backend = { kind: 'docker', image: 'worker' };
  const shared: Backend = { ...separate, workspace: 'task' };
  const look = async (backends: Record<string, Backend>) => {
    config.backends = backends;
    return service.previewProject('shop');
  };

  const free = await look({ local: shared });
  assert.deepEqual([free.pack_backends, free.stops], [undefined, undefined]);
  const some = await look({ local: separate, shared });
  assert.deepEqual([some.pack_backends, some.stops], [['shared'], undefined]);
  // The operator can change this at any time, so it is not part of what a person confirms.
  assert.equal(some.preview, free.preview);

  const none = await look({ local: separate });
  assert.equal(none.pack_backends, undefined);
  assert.match(none.stops?.[0].message ?? '', /補助ファイル.*相談も含めて.*workspace: task/);
});

test('guidance that cannot be used is a finding of the preview, but no guidance', async () => {
  for (const [fault, code] of [
    [{ code: 'invalid', message: '継承が循環しています' }, 'scope'],
    [{ code: 'unreachable', message: '取得元に接続できません' }, 'external'],
  ] as const) {
    const { service } = withRegistered({ fault });
    assert.deepEqual((await service.previewProject('shop')).context_fault, fault);
    await assert.rejects(service.projectContext('shop', 'shop'), { code, message: fault.message });
  }
});

test('missing evidence is not an empty guidance, and a failed store is neither', async () => {
  const world = createWorld();
  await world.accept();
  world.store.contents.delete(`${id}/pin`);
  await assert.rejects(world.service.snapshotContext(id), { code: 'snapshot' });
  await assert.rejects(world.service.decisionChanges(id), { code: 'snapshot' });

  const object = async (): Promise<never> => {
    throw new StoreError('database');
  };
  const service = createGuidance({ ...world.deps, tasks: openTasks({ ...world.store, object }) });
  await assert.rejects(service.snapshotContext(id), { code: 'database' });
});

test('changed decisions are reported without updating the task', async () => {
  const world = createWorld();
  const task = await world.accept();
  assert.deepEqual(await world.service.decisionChanges(id), {
    changed: ['stock', digest(fixed.context), digest(bundle('第二版'))],
    versions: [later],
  });
  assert.deepEqual(world.loads, [{ project: 'stock' }]);
  assert.deepEqual(await world.get(), task);

  world.config.projects = {};
  await assert.rejects(world.service.decisionChanges(id), { code: 'scope' });
});

test('a preview shows the words of the person beside the proposed text and writes nothing', async () => {
  const world = createWorld();
  const task = await world.accept();
  const preview = await world.service.proposeKnowledge(id, request);
  assert.deepEqual(preview, {
    ...changeOf(
      {
        profile: 'base',
        layer: 'team',
        commit: version.commit,
        file: 'decisions/stock/floor.md',
        text: '# 在庫の一覧\n\n負の数を 0 と表示する。\n',
      },
      '',
    ),
    preview: preview.preview,
    project: 'stock',
    source: id,
    ref: 'answer-first',
    edition: `${id}@1`,
    assignment: words,
    evidence: [],
    repository: 'example/rules',
    branch: 'refs/heads/main',
    origin_commit: version.commit,
  });
  assert.doesNotMatch(preview.diff, /ABC123/);
  assert.doesNotMatch(JSON.stringify(preview), new RegExp(question));
  assert.deepEqual(await world.get(), task);
  assert.equal(world.writes.length, 0);
});

test('a confirmed proposal is written once and leaves a receipt', async () => {
  const world = createWorld();
  await world.accept();
  const input = await confirmed(world);
  const { preview = '' } = input;
  const sent = await world.service.proposeKnowledge(id, input);
  assert.deepEqual([sent.url, sent.commit], [url, 'e'.repeat(40)]);

  const task = await world.get();
  const receipt = { ...input, edition: `${id}@1`, base: version.commit, commit: 'e'.repeat(40), url };
  assert.deepEqual(task.knowledge_prs, [receipt]);
  assert.equal(task.state, 'paused');
  assert.deepEqual(await world.tasks.read(task, `knowledge/${preview}`, digest(receipt)), receipt);
  assert.equal(world.store.events.at(-1)?.kind, 'knowledge_pr');
  // Sacty tells who proposed it. Whoever reads Git does not learn it from the proposal.
  assert.deepEqual(task.acts, [{ revision: 2, by: reviewer }]);
  assert.doesNotMatch(JSON.stringify([world.writes, sent, receipt]), /user-3|確認者/);

  // The person did not receive the reply and repeats the request.
  const repeated = await world.service.proposeKnowledge(id, input);
  assert.deepEqual([repeated.url, repeated.edition, repeated.path], [url, `${id}@1`, '']);
  assert.deepEqual(await world.get(), task);
  assert.equal(world.writes.length, 1);

  for (const other of [request, { ...input, name: 'other' }, { ...input, rule: '別の決定。' }]) {
    await assert.rejects(world.service.proposeKnowledge(id, other), { code: 'conflict' });
  }
  assert.equal(world.writes.length, 1);
});

test('only the displayed proposal can be written', async () => {
  const world = createWorld();
  const task = await world.accept();
  const input = await confirmed(world);
  for (const other of [
    { ...input, name: 'other' },
    { ...input, when: '別の場面' },
    { ...input, rule: '別の決定。' },
    { ...input, preview: '0'.repeat(64) },
    { ...input, revision: 2 },
  ]) {
    await assert.rejects(world.service.proposeKnowledge(id, other), { code: 'conflict' });
  }
  for (const other of [
    { ...input, name: '../unsafe' },
    { ...input, rule: '' },
    { ...input, ref: '' },
    { ...input, when: '見出し\n\n本文' },
    { ...input, preview: 'damaged' },
    Object.assign({}, input, { created_by: 'someone' }),
  ]) {
    await assert.rejects(world.service.proposeKnowledge(id, other), { code: 'invalid' });
  }
  await assert.rejects(world.service.proposeKnowledge(id, { ...input, layer: 'other' }), { code: 'scope' });
  assert.deepEqual(await world.get(), task);
  assert.equal(world.writes.length, 0);
});

test('a layer outside of GitHub accepts no proposal', async () => {
  const world = createWorld();
  await world.accept({}, { ...fixed, versions: [{ ...version, github: undefined }] });
  await assert.rejects(world.service.proposeKnowledge(id, request), { code: 'scope' });
});

test('anything that changes before the write stops it', async () => {
  const interruptions: [string, (world: World) => Promise<void> | void][] = [
    ['conflict', ({ change }) => change(id, (task) => (task.state = 'canceled'))],
    ['conflict', ({ inForce }) => void (inForce.revision += 1)],
    ['scope', ({ config }) => void (config.contexts = {})],
    ['scope', ({ config }) => void (config.projects.stock.source_paths = ['docs'])],
    ['sharing', ({ change }) => change(sourceId, ({ outputs = [] }) => void (outputs[0].withdrawn = true))],
  ];
  for (const [code, interrupt] of interruptions) {
    const world = createWorld();
    await world.accept(withFrom([await world.deliverSource()]));
    const input = await confirmed(world);
    world.meanwhile.act = async () => interrupt(world);
    await assert.rejects(world.service.proposeKnowledge(id, input), { code });
    assert.equal(world.writes.length, 0);
    assert.equal((await world.get()).knowledge_prs, undefined);
  }
});

test('only the current words of the person become a decision', async () => {
  const world = createWorld();
  const [criterion = ''] = newTask().input.criteria ?? [];
  const first = { revision: 1, number: 1, before: criterion, after: '「在庫なし」と表示する' };
  const second = { revision: 2, number: 1, before: first.after, after: '数字の 0 だけを表示する' };
  await world.accept({ amendments: [first] }, fixed, [evidence('amendment/1', first)]);
  await world.change(id, (task) => task.amendments?.push(second), [evidence('amendment/2', second)]);

  const propose = (ref: string) => world.service.proposeKnowledge(id, { ...request, revision: 2, ref });
  const current = await propose('amend-2');
  assert.equal(current.assignment, second.after);
  assert.equal(current.edition, `${id}@2`);
  for (const ref of ['amend-1', 'request']) await assert.rejects(propose(ref), { code: 'invalid' });
  for (const ref of ['answer-other', 'answer-constructor', 'amend-3']) {
    await assert.rejects(propose(ref), { code: 'not_found' });
  }

  world.store.contents.set(`${id}/amendment/2`, Buffer.from('{}'));
  await assert.rejects(propose('amend-2'), { code: 'snapshot' });
});

test('words that the person has withdrawn are not proposed', async () => {
  const world = createWorld();
  const note: Feedback = { revision: 1, ref: 'answer-first', mode: 'withdraw', reason: '誤り' };
  await world.accept({ feedback: [note] }, fixed, [evidence('feedback/1', note)]);
  await assert.rejects(world.service.proposeKnowledge(id, request), { code: 'invalid' });
});

test('a task that is working, internal or stopped shares no decision', async () => {
  const output = { ref: `${id}@1`, kind: 'trial' as const, digest: 'v1', title: '試作' };
  const pending = { target: 'guide', ref: `${id}@1`, revision: 1, preview: 'p1', edition: 'e1' };
  const cases: [string, Partial<NewTask>][] = [
    ['action', { state: 'queued' }],
    ['action', { state: 'canceled' }],
    ['action', { page_pending: pending }],
    ['action', { agent_names: { respond: 'lead' } }],
    ['sharing', { inspecting: true }],
    ['sharing', { internal_mode: 'plan' }],
    ['sharing', { private_through: 1 }],
    ['sharing', { outputs: [{ ...output, withdrawn: true }] }],
  ];
  for (const [code, changes] of cases) {
    const world = createWorld();
    await world.accept(changes);
    await assert.rejects(world.service.proposeKnowledge(id, request), { code }, JSON.stringify(changes));
  }
});

test('nothing that derives from an inspection is shared', async () => {
  const world = createWorld();
  await world.accept(withFrom([await world.deliverSource(true)]));
  await assert.rejects(world.service.proposeKnowledge(id, request), { code: 'sharing' });

  const inspected = createWorld();
  const inspections = [{ check: 1, title: '権限', scope: '全体', impact: '漏えい' }];
  await inspected.accept({}, { ...fixed, project: { ...fixed.project, inspections } });
  await assert.rejects(inspected.service.proposeKnowledge(id, request), { code: 'sharing' });
});

test('the receipt of a written proposal is not lost silently', async () => {
  const lost = createWorld();
  await lost.accept();
  const input = await confirmed(lost);
  const save: Tasks['save'] = async (...change) => {
    await lost.tasks.save(...change);
    throw new StoreError('database');
  };
  const service = guidanceFor({ ...lost.deps, tasks: { ...lost.tasks, save } });
  assert.equal((await service.proposeKnowledge(id, input)).url, url);
  assert.equal((await lost.get()).knowledge_prs?.length, 1);

  const failed = createWorld();
  await failed.accept();
  const again = await confirmed(failed);
  const unsaved = async (): Promise<never> => {
    throw new StoreError('database');
  };
  const other = guidanceFor({ ...failed.deps, tasks: { ...failed.tasks, save: unsaved } });
  await assert.rejects(other.proposeKnowledge(id, again), {
    code: 'external',
    message: /pull\/7 .*履歴には保存できません/,
  });
});

test('a cancellation after the write keeps the receipt', async () => {
  const world = createWorld();
  await world.accept();
  const input = await confirmed(world);
  const caller = new AbortController();
  const { propose } = world.contexts;
  world.contexts.propose = async (...args) => {
    const change = await propose(...args);
    caller.abort();
    return change;
  };
  await world.service.proposeKnowledge(id, input, caller.signal);
  assert.equal((await world.get()).knowledge_prs?.length, 1);
});

/** Delivers a lesson from a decision of another task, with everything that it relies on. */
async function deliverLesson({ accept, deps }: World): Promise<void> {
  const from = `${sourceId}@1`;
  const action = '負の在庫を 0 と表示していない。';
  const record: DecisionRecord = {
    id: 'r1',
    candidate_id: 'v1',
    digest: 'v1',
    inputs: 'i1',
    reports: {},
    judgment: { verdict: 'change', action, responses: [] },
  };
  const candidate = { delta: {}, patch: '' };
  const trial: Artifact = {
    ref: from,
    base: 'c0ffee',
    title: '試作',
    request: '',
    source_text: '試作結果',
    content: nothing,
    trial: {
      candidate: 'v1',
      digest: digest(candidate),
      status: 'changes_requested',
      summary: '',
      decision: action,
      criteria: [],
      required: 0,
      exits: [],
      record: 'decision/r1',
      record_digest: digest(record),
    },
  };
  const outputs: Task['outputs'] = [{ ref: from, kind: 'trial', digest: digest(trial), title: '試作' }];
  const source = await accept({ id: sourceId, state: 'blocked', decisions: [record], outputs }, fixed, [
    evidence('decision/r1', record),
    evidence('version/v1', candidate),
    evidence(`artifact/${from}`, trial),
  ]);

  const input = { ...newTask().input, mode: 'research' as const, request: `${action}\n補足の行`, from: [from] };
  const artifact: Artifact = {
    ref: `${id}@1`,
    base: 'c0ffee',
    title: '知識案',
    request: input.request,
    from: [from],
    content: {
      ...nothing,
      answer: '表示を確かめる。負の数も試す。',
      evidence: [{ source: '@request', line: 2, quote: '負の在庫', fact: '表示の誤り' }],
      assumptions: ['仮説'],
    },
  };
  await accept(
    {
      input,
      state: 'delivered',
      stage: 'respond',
      study: createStudy(await original(deps, source, 'decision-1')),
      outputs: [{ ref: artifact.ref, kind: 'research', digest: digest(artifact), title: '知識案' }],
    },
    fixed,
    [evidence(`artifact/${artifact.ref}`, artifact)],
  );
}

test('a lesson is proposed together with the evidence of its study', async () => {
  const world = createWorld();
  await deliverLesson(world);
  const preview = await world.service.proposeKnowledge(id, lesson);
  assert.equal(preview.path, 'knowledge/display.md');
  assert.equal(preview.diff, '+# 表示を確かめる。\n\n負の数も試す。\n');
  assert.deepEqual([preview.source, preview.ref, preview.edition], [`${sourceId}@1`, 'decision-1', `${id}@1`]);
  assert.deepEqual([preview.evidence[0]?.quote, preview.assumptions], ['負の在庫', ['仮説']]);
  assert.deepEqual([preview.project, preview.origin_commit], [undefined, undefined]);

  await world.service.proposeKnowledge(id, { ...lesson, preview: preview.preview });
  assert.equal((await world.get()).knowledge_prs?.[0]?.edition, `${id}@1`);
});

test('a lesson is not proposed once the record behind it is rejected', async () => {
  const world = createWorld();
  await deliverLesson(world);
  const input = await confirmed(world, lesson);
  const note: Feedback = { revision: 2, ref: 'decision-1', mode: 'reject', reason: '誤り' };
  world.meanwhile.act = () =>
    world.change(sourceId, (task) => (task.feedback = [note]), [evidence('feedback/2', note)]);
  await assert.rejects(world.service.proposeKnowledge(id, input), { code: 'sharing' });
  assert.equal(world.writes.length, 0);
});

test('only a delivered study can propose a lesson', async () => {
  const study = { ref: 'decision-1', fingerprint: 'seal' };
  const output = { ref: `${id}@1`, kind: 'research' as const, digest: 'v1', title: '知識案' };
  const from = withFrom([`${sourceId}@1`]);
  const cases: [string, Partial<NewTask>][] = [
    ['action', { ...from, state: 'delivered', outputs: [output] }],
    ['action', { ...from, study, outputs: [output] }],
    ['action', { ...from, study, state: 'delivered' }],
    ['action', { ...from, study, state: 'delivered', outputs: [{ ...output, kind: 'page' }] }],
    ['sharing', { ...from, study, state: 'delivered', outputs: [{ ...output, withdrawn: true }] }],
  ];
  for (const [code, changes] of cases) {
    const world = createWorld();
    await world.accept(changes);
    await assert.rejects(world.service.proposeKnowledge(id, lesson), { code });
  }
});

test('a lesson has to quote the selected record', () => {
  const input = { ...newTask().input, mode: 'research' as const, request: '負の在庫を表示した。\n補足の行' };
  const cites = (citation: Partial<Citation>, changes: Partial<Artifact> = {}): boolean => {
    const quoted = { source: '@request', line: 2, quote: '負の在庫', fact: '', ...citation };
    const content = { reason: '', answer: '', evidence: [quoted], assumptions: [], unknowns: [] };
    const artifact = { ref: `${id}@1`, base: 'c0ffee', title: '', request: input.request, content };
    return citesRecord({ input }, { ...artifact, ...changes });
  };
  assert.equal(cites({}), true);
  for (const other of [{ quote: ' ' }, { quote: '。' }, { quote: '補足の行' }, { line: 3 }, { source: '@1' }]) {
    assert.equal(cites(other), false, JSON.stringify(other));
  }
  assert.equal(cites({}, { request: '負の在庫' }), false);
});

test('a short opening sentence becomes the heading of a lesson', () => {
  assert.equal(lessonText('表示を確かめる。 負の数も試す。'), '# 表示を確かめる。\n\n負の数も試す。\n');
  for (const answer of ['一文だけ。', '句点なし', '。先頭が句点', `${'長'.repeat(91)}。続き`]) {
    assert.equal(lessonText(answer), `${answer}\n`);
  }
});

test('a later instruction is pointed out after a decision was proposed', () => {
  const answers = { first: { question: '', answer: words, revision: 1 } };
  const receipt = { ...request, edition: `${id}@1`, base: 'a', commit: 'b', url };
  const task: Task = { ...newTask({ answers }), revision: 5, created: 0, updated: 0 };
  assert.equal(decisionNotice(task), undefined);
  assert.equal(decisionNotice({ ...task, knowledge_prs: [receipt] }), undefined);

  const extended = { ...answers, second: { question: '', answer: '今回は別', revision: 3 } };
  assert.match(
    decisionNotice({ ...task, answers: extended, knowledge_prs: [receipt] }) ?? '',
    /今回だけの例外/,
  );
  const amendments = [{ revision: 4, number: 1, after: '別の条件' }];
  assert.ok(decisionNotice({ ...task, amendments, knowledge_prs: [receipt] }));
  // A lesson does not state what the person decided.
  const derived = { ...receipt, ref: undefined };
  assert.equal(decisionNotice({ ...task, amendments, knowledge_prs: [derived] }), undefined);
});

test('an edit is checked and compared under the settings in force', async () => {
  const world = createWorld();
  const edit: ContextEdit = {
    profile: 'base',
    layer: 'team',
    commit: version.commit,
    file: 'instructions/common.md',
    text: '新しい規約\n',
  };
  assert.deepEqual(await world.service.editContext(edit), changeOf(edit, 'settings 1'));
  world.inForce.revision = 2;
  assert.deepEqual(await world.service.editContext(edit), changeOf(edit, 'settings 2'));
  for (const other of [
    { ...edit, file: '../common.md' },
    { ...edit, commit: 'main' },
    { ...edit, text: ' ' },
  ]) {
    await assert.rejects(world.service.editContext(other), { code: 'invalid' });
  }

  assert.deepEqual(await world.service.contextFiles('base'), { layers: [], documents: [] });
  await assert.rejects(world.service.contextFiles('other'), { code: 'scope' });
});
