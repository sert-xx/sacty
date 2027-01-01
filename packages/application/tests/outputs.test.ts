import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Reference } from '@sacty/contracts/job';
import type { DecisionRecord, Deliverable } from '@sacty/contracts/policy';
import type { FixedDefinition } from '@sacty/contracts/project';
import { StoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type {
  CheckRecord,
  Feedback,
  Pinned,
  PinnedProject,
  Task,
  Verification,
  Version,
} from '@sacty/contracts/task';
import { type GitRules, inspectionReport, unfinishedInspection } from '@sacty/domain/project';
import { failureFingerprint } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { original } from '../src/history.js';
import {
  addInspection,
  addResponse,
  addTrial,
  bindEvidence,
  checkSources,
  confirmTransfer,
  createStudy,
  findStudy,
  loadArtifact,
  recordedTrial,
  requireInspections,
  resolveReferences,
  visibleAnswers,
  visibleReferences,
} from '../src/outputs.js';
import { openTasks, type NewTask } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings } from './support.js';

const event = { kind: 'saved', detail: '' };
const stock: PinnedProject = { path: '/synthetic', branch: 'main', checks: [], max_files: 0, max_lines: 0 };
const audited: PinnedProject = {
  ...stock,
  checks: [['npm', 'run', 'audit']],
  inspections: [{ check: 1, title: '依存関係', scope: 'package.json', impact: '更新が必要' }],
};
const audit: Check = {
  command: ['npm', 'run', 'audit'],
  exit: 1,
  output: '非公開の検査ログ',
  truncated: false,
  duration_ms: 1,
};

function response(answer: string, changes: Partial<Deliverable> = {}): Deliverable {
  return {
    reason: '調査の依頼のため',
    answer,
    evidence: [],
    assumptions: [],
    unknowns: ['運用は未確認'],
    ...changes,
  };
}

interface Delivery {
  from?: string[];
  project?: Partial<PinnedProject>;
  fixed?: Partial<Pinned>;
  changes?: Partial<NewTask>;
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
      orchestrator: 'lead',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 2,
    },
    projects: { stock, other: stock },
    providers: {},
    agents: {},
  };
  const deps = { tasks, settings: async () => ({ config, revision: 0 }) };

  async function deliver(
    id: string,
    build: (draft: NewTask) => StoredObject[],
    { from = [], project, fixed, changes }: Delivery = {},
  ): Promise<Task> {
    const pinned = { ...pinnedSettings(60), ...fixed };
    pinned.project = { ...pinned.project, ...project };
    const input = { ...newTask().input, from };
    const draft = newTask({ id, state: 'delivered', input, pin_digest: digest(pinned), ...changes });
    const objects = [evidence('pin', pinned), ...build(draft)];
    return (await tasks.create({ key: id, input_hash: id }, draft, { event, objects })).task;
  }

  const research = (id: string, answer: string, delivery?: Delivery): Promise<Task> =>
    deliver(id, (draft) => [addResponse(draft, response(answer), {}, false)], delivery);

  async function edit(
    id: string,
    change: (next: Task) => StoredObject[] | Promise<StoredObject[]>,
  ): Promise<Task> {
    const stored = await tasks.get(id);
    const next = structuredClone(stored.task);
    const objects = await change(next);
    return (await tasks.save(stored, next, { event, objects })).task;
  }

  const share = (id: string, permitted: boolean, holds?: string[]): Promise<Task> =>
    edit(id, (next) => {
      for (const output of next.outputs ?? []) Object.assign(output, { withdrawn: !permitted, holds });
      return [];
    });

  /** Verifies one version. Unless it is the end of the work, there is no trial. */
  const attempt = (id: string, patch: string, exit = 0, end = true): Promise<Task> =>
    edit(id, async (next) => {
      const number = next.revision + 1;
      const data = Buffer.from(patch).toString('base64');
      const version: Version = { delta: { 'src/stock.ts': { data } }, patch };
      const candidate = { id: `implement-${number}`, digest: digest(version) };
      const output = exit === 0 ? '成功' : 'building\n  --- FAIL: TestView\n     details';
      const check: Check = { command: ['npm', 'test'], exit, output, truncated: false, duration_ms: 1 };
      const record: CheckRecord = { digest: candidate.digest, checks: [check] };
      const run: Verification = {
        id: `verify-${number}`,
        record_digest: digest(record),
        revision: number,
        candidate_id: candidate.id,
        digest: candidate.digest,
        count: 1,
        ...(exit !== 0 && { failed: 1, diagnostic: failureFingerprint(check) }),
      };
      next.candidate = { ...candidate, paths: ['src/stock.ts'], added: 1, deleted: 0, summary: '下限を追加' };
      next.checks = [check];
      next.verifications = [...(next.verifications ?? []), run];
      const objects = [evidence(`version/${candidate.id}`, version), evidence(`checks/${run.id}`, record)];

      let [, proof] = objects;
      if (exit === 0) {
        const decision: DecisionRecord = {
          id: `decide-${number}`,
          candidate_id: candidate.id,
          digest: candidate.digest,
          inputs: 'inputs',
          reports: {},
          judgment: { verdict: 'pass', action: '条件を満たします', responses: [] },
        };
        next.decisions = [...(next.decisions ?? []), decision];
        proof = evidence(`decision/${decision.id}`, decision);
        objects.push(proof);
      }
      if (end) {
        const status = exit === 0 ? 'verified' : 'check_failed';
        const outcome = { status, decision: '判断の理由', required: 1 } as const;
        objects.push(await addTrial(deps, next, await tasks.pinned(next), outcome, proof));
      }
      return objects;
    });

  const annotate = (id: string, ref: string, mode: Feedback['mode']): Promise<Task> =>
    edit(id, (next) => {
      const note: Feedback = { revision: next.revision + 1, ref, mode, reason: '前提が違う' };
      next.feedback = [...(next.feedback ?? []), note];
      return [evidence(`feedback/${note.revision}`, note)];
    });

  return { store, tasks, config, deps, deliver, research, edit, share, attempt, annotate };
}

test('selected outputs come first, and every origin follows once', async () => {
  const { deps, research } = createWorld();
  await research('root', '共通の出典');
  await research('a', '以前の試作', { from: ['root@1'] });
  await research('b', '追加の調査', { from: ['root@1'] });

  const { entries, internal, rules, uninspected } = await resolveReferences(deps, 'stock', ['b@1', 'a@1']);
  assert.deepEqual(
    entries.map(({ reference }) => [reference.ref, reference.ancestor]),
    [
      ['b@1', false],
      ['a@1', false],
      ['root@1', true],
    ],
  );
  const { source_text } = await loadArtifact(deps, 'stock', 'root@1');
  assert.equal(entries[2].reference.text, source_text);
  assert.match(source_text ?? '', /^調査結果\u3000共通の出典\n/);
  assert.deepEqual([internal, rules, uninspected], [false, [], false]);
});

test('only an output that the project has delivered can be selected', async () => {
  const { deps, research } = createWorld();
  await research('root', '共通の出典');
  for (const ref of ['missing@1', 'root@2', 'root@01', 'root', '@1', '']) {
    await assert.rejects(resolveReferences(deps, 'stock', [ref]), { code: 'reference' }, ref);
    await assert.rejects(loadArtifact(deps, 'stock', ref), { code: 'reference' }, ref);
  }
  await assert.rejects(resolveReferences(deps, 'other', ['root@1']), { code: 'reference' });
  await assert.rejects(loadArtifact(deps, 'other', 'root@1'), { code: 'reference' });
  assert.equal((await loadArtifact(deps, '', 'root@1')).ref, 'root@1');
  await assert.rejects(resolveReferences(deps, 'stock', ['root@1', 'root@1']), { code: 'invalid' });
});

test('a stopped origin stops every derived use until a person resumes it', async () => {
  const { deps, research, share } = createWorld();
  await research('source', '最初の結論');
  await research('derived', '派生', { from: ['source@1'] });
  const waiting = await research('waiting', '準備中', { from: ['derived@1'] });

  await share('source', false);
  await assert.rejects(resolveReferences(deps, 'stock', ['derived@1']), { code: 'sharing' });
  await assert.rejects(checkSources(deps, waiting), { code: 'sharing' });
  // The owner can still read the history.
  assert.equal((await loadArtifact(deps, 'stock', 'source@1')).content.answer, '最初の結論');

  await share('source', true);
  assert.equal((await checkSources(deps, waiting)).entries.length, 2);
});

test('settings that no longer cover the earlier scope withdraw its use', async () => {
  const { deps, config, research } = createWorld();
  await research('source', '調査');
  const task = await research('task', '下書き', { from: ['source@1'] });
  const changes: Partial<Project>[] = [
    { source_paths: ['src'] },
    { path: '/another' },
    { github: 'example/another' },
    { branch: 'another' },
  ];
  for (const change of changes) {
    config.projects.stock = { ...stock, ...change };
    await assert.rejects(resolveReferences(deps, 'stock', ['task@1']), { code: 'sharing' });
    await assert.rejects(checkSources(deps, task), { code: 'sharing' });
    await assert.rejects(confirmTransfer(deps, task), { code: 'sharing' });
    assert.equal((await loadArtifact(deps, 'stock', 'task@1')).ref, 'task@1');
  }
  for (const change of [{ contexts: ['another'] }, { backends: ['another'] }]) {
    config.projects.stock = { ...stock, ...change };
    await assert.rejects(checkSources(deps, task), { code: 'sharing' });
    await confirmTransfer(deps, task);
  }
  delete config.projects.stock;
  await assert.rejects(checkSources(deps, task), { code: 'sharing' });

  config.projects.stock = stock;
  await checkSources(deps, task);
});

test('a narrow task fits into a wider project, but not the reverse', async () => {
  const { deps, config, research } = createWorld();
  await research('narrow', '調査', { project: { source_paths: ['src/view'] } });
  for (const [source_paths, permitted] of [
    [['src', 'test'], true],
    [undefined, true],
    [['src/model'], false],
  ] as const) {
    config.projects.stock = { ...stock, source_paths: source_paths && [...source_paths] };
    const use = resolveReferences(deps, 'stock', ['narrow@1']);
    if (permitted) assert.equal((await use).entries.length, 1);
    else await assert.rejects(use, { code: 'sharing' });
  }
});

test('a registered project hands a result over until its URL or a permission changes', async () => {
  const url = 'https://git.example/team/context';
  const [web, api] = ['https://git.example/team/web', 'https://git.example/team/api'];
  const version = { url, commit: 'c'.repeat(40), digest: 'd'.repeat(64) };
  const definition: FixedDefinition = {
    ...version,
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: { web: { repository: web }, api: { repository: api } },
    },
  };
  const { deps, config, deliver } = createWorld();
  const research = (id: string, target?: string): Promise<Task> => {
    const build = (draft: NewTask): StoredObject[] => [addResponse(draft, response('調査'), {}, false)];
    const input = { ...newTask().input, context: 'stock', target };
    return deliver(id, build, { fixed: { definition }, changes: { definition: version, input } });
  };
  const denied = new Set<string>();
  const git: GitRules = {
    sameRepository: (a, b) => a === b,
    permission: (repository) => (denied.has(repository) ? 'denied' : 'granted'),
    permitsDirectory: () => false,
    // A result stays usable wherever the local copy of its repository is by now.
    assignsCheckout: () => false,
  };
  const current = { tasks: deps.tasks, settings: async () => ({ config, revision: 0, git }) };
  await deliver('settings', (draft) => [addResponse(draft, response('以前の案件'), {}, false)]);
  await research('plan');
  const change = await research('change', 'web');

  // A result without code, or about another target, is still one of this project.
  config.projects = {};
  config.registrations = { stock: url };
  assert.equal((await resolveReferences(current, 'stock', ['plan@1', 'change@1'])).entries.length, 2);
  await checkSources(current, change);
  await confirmTransfer(current, change);
  // The same name in the settings file was another project.
  await assert.rejects(resolveReferences(current, 'stock', ['settings@1']), { code: 'sharing' });

  denied.add(web);
  await resolveReferences(current, 'stock', ['plan@1']);
  await assert.rejects(resolveReferences(current, 'stock', ['change@1']), { code: 'sharing' });
  await assert.rejects(checkSources(current, change), { code: 'sharing' });
  denied.clear();

  const replaced: Record<string, string>[] = [{ stock: api }, {}];
  for (const registrations of replaced) {
    config.registrations = registrations;
    await assert.rejects(resolveReferences(current, 'stock', ['plan@1']), { code: 'sharing' });
    await assert.rejects(confirmTransfer(current, change), { code: 'sharing' });
  }
  config.projects = { stock };
  await assert.rejects(resolveReferences(current, 'stock', ['plan@1']), { code: 'sharing' });
  await resolveReferences(current, 'stock', ['settings@1']);
});

test('a lost or altered original is never passed on', async () => {
  const { deps, store, research, attempt } = createWorld();
  await research('source', '調査');
  await attempt('source', '+0');
  const { outputs = [] } = await research('task', '続き', { from: ['source@2'] });
  assert.equal(outputs[0].ref, 'task@1');

  const names = ['pin', 'artifact/source@2', 'version/implement-2', 'decision/decide-2'];
  for (const name of names) {
    const key = `source/${name}`;
    const data = store.contents.get(key);
    assert.ok(data, name);
    store.contents.delete(key);
    await assert.rejects(resolveReferences(deps, 'stock', ['task@1']), { code: 'snapshot' }, name);
    store.contents.set(key, Buffer.from('{}'));
    await assert.rejects(resolveReferences(deps, 'stock', ['task@1']), { code: 'snapshot' }, name);
    store.contents.set(key, data);
  }
  await resolveReferences(deps, 'stock', ['task@1']);
});

test('a lost task is a wrong reference only for the person who selects it', async () => {
  const { deps, store, research } = createWorld();
  await research('source', '調査');
  const task = await research('task', '続き', { from: ['source@1'] });
  store.records.delete('source');
  await assert.rejects(resolveReferences(deps, 'stock', ['source@1']), { code: 'reference' });
  await assert.rejects(resolveReferences(deps, 'stock', ['task@1']), { code: 'snapshot' });
  await assert.rejects(checkSources(deps, task), { code: 'snapshot' });
});

test('a failed connection or an interruption says nothing about the sources', async () => {
  const { deps, store, research } = createWorld();
  await research('source', '調査');
  const task = await research('task', '続き', { from: ['source@1'] });

  const unreachable = async (): Promise<never> => {
    throw new StoreError('database');
  };
  for (const broken of [{ get: unreachable }, { object: unreachable }]) {
    const tasks = openTasks({ ...store, ...broken });
    await assert.rejects(checkSources({ ...deps, tasks }, task), { code: 'database' });
  }
  const settings = async (): Promise<never> => {
    throw new Error('設定元に接続できません');
  };
  await assert.rejects(checkSources({ ...deps, settings }, task), { code: 'external' });
  await assert.rejects(checkSources(deps, task, AbortSignal.abort()), { name: 'AbortError' });
});

test('findings of an inspection stay out of texts for other readers', async () => {
  const { deps, deliver, research } = createWorld();
  const report = inspectionReport(audited, [audit]);
  const input = { ...newTask().input, request: '非公開の依頼' };
  await deliver('inspection', (draft) => [addInspection(draft, report)], { changes: { input } });
  await research('public', '公開済みの仕様');
  await research('branch', '案内の根拠', { from: ['public@1'] });

  const sources = await resolveReferences(deps, 'stock', ['inspection@1', 'branch@1']);
  const hidden = visibleReferences(sources, 'page');
  assert.deepEqual(
    hidden.map(({ ref, withheld }) => [ref, withheld === true]),
    [
      ['inspection@1', true],
      ['branch@1', false],
      ['public@1', false],
    ],
  );
  assert.doesNotMatch(hidden[0].text, /違いあり/);
  assert.equal(sources.internal, true);

  const [{ text }] = visibleReferences(sources, 'research');
  assert.match(text, /違いあり（終了コード 1）\u3000依存関係\n/);
  assert.doesNotMatch(text, /非公開|audit/);
});

test('a page passes on its own text, but not the inspection behind it', async () => {
  const { deps, deliver, research } = createWorld();
  const report = inspectionReport(audited, [audit]);
  await research('origin', '点検の前の調査');
  await deliver('inspection', (draft) => [addInspection(draft, report)], { from: ['origin@1'] });
  const page = { title: '利用案内', intro: '在庫の見方です。', sections: [] };
  const content = response('', { page, unknowns: ['非公開の点検に由来'] });
  await deliver('page', (draft) => [addResponse(draft, content, {}, true)], { from: ['inspection@1'] });

  const sources = await resolveReferences(deps, 'stock', ['page@1']);
  const visible = visibleReferences(sources, 'ask');
  assert.equal(visible[0].text, '下書き　利用案内\n概要　在庫の見方です。\n');
  assert.equal(visible[0].withheld, undefined);
  // The quoted lines keep their numbers.
  assert.ok(sources.entries[0].reference.text.startsWith(visible[0].text));
  // An origin that was only reached through the inspection is not public either.
  assert.deepEqual(
    visible.slice(1).map(({ ref, withheld }) => [ref, withheld]),
    [
      ['inspection@1', true],
      ['origin@1', true],
    ],
  );
});

test('earlier corrections stay with internal work', () => {
  const answers = {
    a: { question: '', answer: '点検についての補足', revision: 3 },
    b: { question: '', answer: '購入者向け', revision: 5 },
  };
  const task: Task = { ...newTask({ answers, private_through: 4 }), revision: 5, created: 0, updated: 0 };
  assert.deepEqual(visibleAnswers(task, { internal: true }, 'page'), { b: answers.b });
  assert.deepEqual(visibleAnswers(task, { internal: true }, 'research'), answers);
  assert.deepEqual(visibleAnswers(task, { internal: false }, 'page'), answers);
  assert.deepEqual(visibleAnswers({ ...task, private_through: undefined }, { internal: true }, 'ask'), answers);
});

test('a change relies only on inspections that still exist and had a result', async () => {
  const { deps, deliver } = createWorld();
  await deliver('found', (draft) => [addInspection(draft, inspectionReport(audited, [audit]))]);
  await deliver('failed', (draft) => [addInspection(draft, unfinishedInspection(audited, '中断しました。'))]);

  const found = await resolveReferences(deps, 'stock', ['found@1']);
  requireInspections(found, audited);
  const extended = { ...audited, checks: [['npm', 'test'], ...audited.checks] };
  const moved = (audited.inspections ?? []).map((inspection) => ({ ...inspection, check: 2 }));
  requireInspections(found, { ...extended, inspections: moved });
  for (const project of [stock, { ...audited, checks: [['npm', 'test']] }, { ...audited, branch: 'another' }]) {
    assert.throws(() => requireInspections(found, project), { code: 'scope' });
  }

  const failed = await resolveReferences(deps, 'stock', ['failed@1']);
  assert.throws(() => requireInspections(failed, audited), { code: 'scope' });
  requireInspections({ rules: [], uninspected: false }, stock);
});

test('a trial is history that names its version, its evidence and its outcome', async () => {
  const { deps, tasks, research, edit, attempt } = createWorld();
  await research('work', '提案の根拠');
  await edit('work', (next) => {
    const citation = { source: '@request', quote: '在庫', fact: '対象の表示' };
    next.proposal_evidence = [
      { ...citation, condition: '在庫がなければ 0 を表示する' },
      { ...citation, condition: '置き換えた条件' },
      citation,
    ];
    return [];
  });
  const task = await attempt('work', '+0', 2);

  const output = task.outputs?.at(-1);
  assert.ok(output);
  assert.equal(output.ref, 'work@3');
  assert.equal(output.kind, 'trial');
  assert.equal(output.title, '検証不成立・レビュー前　在庫を表示する');
  const { trial, internal, source_text = '' } = await loadArtifact(deps, 'stock', 'work@3');
  assert.ok(trial);
  assert.equal(trial.digest, task.candidate?.digest);
  assert.equal(trial.record, 'checks/verify-3');
  assert.deepEqual([trial.exits, trial.required, trial.criteria], [[2], 1, task.input.criteria]);
  assert.deepEqual(
    trial.basis?.map(({ condition }) => condition),
    ['在庫がなければ 0 を表示する', undefined],
  );
  assert.equal(internal, undefined);
  assert.match(source_text, /1 件中 1 件を実行。終了コード 2\n/);
  assert.match(source_text, /マージや利用者への提供は確認していません/);
  assert.doesNotMatch(source_text, /TestView/);

  const empty = structuredClone(task);
  delete empty.candidate;
  const outcome = { status: 'verified', decision: '', required: 1 } as const;
  const proof = evidence('checks/none', { digest: '', checks: [] });
  await assert.rejects(addTrial(deps, empty, await tasks.pinned(task), outcome, proof), TypeError);
  assert.equal(empty.outputs?.length, 2);
});

test('a stopped content stays stopped under a new candidate', async () => {
  const { research, share, attempt } = createWorld();
  await research('work', '調査');
  await attempt('work', '+0');
  await share('work', false, ['decision-1']);

  const another = await attempt('work', '+欠品');
  assert.equal(another.outputs?.at(-1)?.withdrawn, undefined);
  const again = await attempt('work', '+0');
  assert.equal(again.outputs?.at(-1)?.ref, 'work@5');
  assert.equal(again.outputs?.at(-1)?.withdrawn, true);
  assert.deepEqual(again.outputs?.at(-1)?.holds, ['decision-1']);
});

test('a trial is internal if its origin is, or if nobody can tell', async () => {
  const { deps, store, deliver, research, share, attempt } = createWorld();
  await research('open', '調査');
  await research('lost', '調査');
  await deliver('inspection', (draft) => [addInspection(draft, inspectionReport(audited, [audit]))]);
  await research('from-open', '', { from: ['open@1'] });
  await research('from-lost', '', { from: ['lost@1'] });
  await research('from-inspection', '', { from: ['inspection@1'] });
  await research('audited', '', { project: audited });
  store.contents.delete('lost/artifact/lost@1');
  // A temporary stop does not make the content confidential.
  await share('open', false);

  for (const [id, expected] of [
    ['from-open', undefined],
    ['from-lost', true],
    ['from-inspection', true],
    ['audited', true],
  ] as const) {
    await attempt(id, '+0');
    assert.equal((await loadArtifact(deps, 'stock', `${id}@2`)).internal, expected, id);
  }
});

test('a decision and a final failure name their trial, an intermediate result does not', async () => {
  const { deps, research, attempt } = createWorld();
  await research('work', '調査');
  await attempt('work', '+1', 1, false);
  await attempt('work', '+2');
  const task = await attempt('work', '+3', 1);
  const trialOf = async (kind: 'decision' | 'check', ref: string, revision?: number) =>
    (await recordedTrial(deps, task, { kind, ref, revision }))?.ref;

  assert.equal(await trialOf('decision', 'decision-1'), 'work@3');
  assert.equal(await trialOf('check', 'check-4-1', 4), 'work@4');
  assert.equal(await trialOf('check', 'check-2-1', 2), undefined);
  assert.equal(await trialOf('check', 'check-3-1', 3), undefined);
  await assert.rejects(trialOf('decision', 'decision-2'), { code: 'snapshot' });
  await assert.rejects(trialOf('check', 'check-9-1', 9), { code: 'snapshot' });
});

/** A lesson from an intermediate failure, whose first later outcome is a passing trial. */
async function learned() {
  const world = createWorld();
  const { deps, research, attempt } = world;
  await research('work', '調査');
  await attempt('work', '+1', 1, false);
  const work = await attempt('work', '+2');
  const entry = await original(deps, work, 'check-2-1');
  const study = createStudy(entry);
  const lesson = await research('lesson', '項目名と値を組で確かめる。', {
    from: ['work@3'],
    changes: { study },
  });
  return { ...world, work, entry, study, lesson };
}

test('a lesson starts from one line of a failure or a decision', async () => {
  const { deps, work, entry, attempt } = await learned();
  assert.deepEqual(await findStudy(deps, work, entry), { trial: 'work@3', quote: '--- FAIL: TestView' });
  assert.deepEqual(await findStudy(deps, work, await original(deps, work, 'decision-1')), {
    trial: 'work@3',
    quote: '条件を満たします',
  });
  for (const ref of ['request', 'check-3-1']) {
    assert.equal(await findStudy(deps, work, await original(deps, work, ref)), undefined, ref);
  }
  // Nothing has come out of the last failure yet.
  const later = await attempt('work', '+3', 1, false);
  assert.equal(await findStudy(deps, later, await original(deps, later, 'check-4-1')), undefined);
});

test('withdrawing the record stops the lesson and everything derived from it', async () => {
  const { deps, entry, lesson, research, annotate } = await learned();
  const derived = await research('derived', '応用', { from: ['lesson@1'] });
  assert.equal((await checkSources(deps, lesson)).entries.length, 1);
  assert.equal((await checkSources(deps, derived)).entries.length, 2);

  // The trial itself stays usable, so only the record shows the withdrawal.
  const withdrawn = await annotate('work', 'check-2-1', 'withdraw');
  await resolveReferences(deps, 'stock', ['work@3']);
  assert.equal(await findStudy(deps, withdrawn, entry), undefined);
  await assert.rejects(checkSources(deps, lesson), { code: 'sharing' });
  await assert.rejects(checkSources(deps, derived), { code: 'sharing' });
  await assert.rejects(resolveReferences(deps, 'stock', ['lesson@1']), { code: 'sharing' });

  await annotate('work', 'check-2-1', 'clear');
  await checkSources(deps, derived);
});

test('a look passes over the stop of a person, but over no lost record and no other trial', async () => {
  const { deps, config, store, study, lesson, research, annotate, share } = await learned();
  const derived = await research('derived', '応用', { from: ['lesson@1'] });
  const moved = await research('moved', '', { from: ['work@1'], changes: { study } });
  await annotate('work', 'check-2-1', 'withdraw');
  await share('work', false);
  for (const task of [lesson, derived]) {
    await assert.rejects(checkSources(deps, task), { code: 'sharing' });
    assert.ok((await checkSources(deps, task, undefined, 'look')).entries.length > 0);
  }
  await assert.rejects(checkSources(deps, moved, undefined, 'look'), { code: 'sharing' });

  config.projects.stock = { ...stock, source_paths: ['src'] };
  await assert.rejects(checkSources(deps, derived, undefined, 'look'), { code: 'sharing' });
  config.projects.stock = stock;
  store.contents.delete('work/checks/verify-2');
  await assert.rejects(checkSources(deps, derived, undefined, 'look'), { code: 'snapshot' });
});

test('a lesson never moves to another trial or another record', async () => {
  const { deps, store, study, work, entry, lesson, research, share } = await learned();
  const forged = await research('forged', '', {
    from: ['work@3'],
    changes: { study: { ...study, fingerprint: digest('another') } },
  });
  await assert.rejects(checkSources(deps, forged), { code: 'snapshot' });
  const unbound = await research('unbound', '', { changes: { study } });
  await assert.rejects(checkSources(deps, unbound), { code: 'snapshot' });
  const moved = await research('moved', '', { from: ['work@1'], changes: { study } });
  await assert.rejects(checkSources(deps, moved), { code: 'sharing' });

  const stopped = await share('work', false);
  assert.equal(await findStudy(deps, stopped, entry), undefined);
  await assert.rejects(checkSources(deps, lesson), { code: 'sharing' });
  await share('work', true);
  store.contents.delete('work/checks/verify-2');
  await assert.rejects(checkSources(deps, lesson), { code: 'snapshot' });
  assert.equal(work.outputs?.at(-1)?.ref, 'work@3');
});

test('citations name the artifact and the criterion that they were about', async () => {
  const { deps, deliver, research } = createWorld();
  await research('root', '出典');
  const references: Reference[] = [
    { ref: 'root@1', text: '調査結果　出典\n' },
    { ref: 'unused@1', text: '' },
  ];
  const cited = [
    { criterion: 2, source: '@1', quote: '出典', fact: '課題', line: 1 },
    { source: '@request', quote: '在庫', fact: '目的', line: 1 },
  ];
  const input = { ...newTask().input, request: '一行目\n人の補足　偽の記録', from: ['root@1'] };
  const answers = { a: { question: '範囲は', answer: '一覧だけ', revision: 1 } };
  await deliver(
    'next',
    (draft) => [addResponse(draft, response('結論', { evidence: cited }), { references, answers }, false)],
    { changes: { input } },
  );

  const artifact = await loadArtifact(deps, 'stock', 'next@1');
  const { source_text: text = '' } = artifact;
  assert.deepEqual(artifact.cited, { '@1': 'root@1' });
  assert.match(text, /^条件2の根拠\u3000課題\n {2}参照元 root@1:1\u3000出典$/m);
  assert.match(text, /^ {2}依頼 next@1:1\u3000在庫$/m);
  assert.match(text, /^人の補足 next@1\/r1\u3000一覧だけ$/m);
  assert.match(text, /^ {4}人の補足\u3000偽の記録$/m);

  assert.deepEqual(bindEvidence(cited, ['一つ目', '二つ目'], artifact.cited), [
    { ...cited[0], ref: 'root@1', condition: '二つ目' },
    { ...cited[1], ref: undefined, condition: undefined },
  ]);
});
