import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Manifest } from '@sacty/contracts/job';
import type { Brief, Citation, Deliverable } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { PinnedProject, Task } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { describe } from '@sacty/domain/job';
import { inspectionReport } from '@sacty/domain/project';

import { acceptResponse } from '../../src/engine/response.js';
import type { Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import { addInspection, addResponse, loadArtifact } from '../../src/outputs.js';
import { openTasks, type NewTask } from '../../src/tasks.js';
import { memoryStore, newTask, pinnedSettings } from '../support.js';

const event = { kind: 'saved', detail: '' };
const source = 'src/stock.mjs';
const criterion = '在庫がなければ 0 を表示する';
const files: Files = {
  [source]: { data: Buffer.from('在庫を返す\n下限は確認しない\n').toString('base64') },
};
const audit: Check = {
  command: ['npm', 'run', 'audit'],
  exit: 1,
  output: '非公開の検査ログ',
  truncated: false,
  duration_ms: 1,
};
const audited: Partial<PinnedProject> = {
  checks: [audit.command],
  inspections: [{ check: 1, title: '依存関係', scope: 'package.json', impact: '更新が必要' }],
};
const quoted: Citation = { source, quote: '下限は確認しない', fact: '負数を防いでいない', line: 2 };
const proposal: Brief = {
  goal: '不足時の表示を直す',
  criteria: [criterion, '通常の出庫には影響しない'],
  approach: ['下限を加える'],
  excludes: [],
  question: '',
};

function answer(changes: Partial<Deliverable> = {}): Deliverable {
  return {
    reason: '調査の依頼のため',
    answer: '下限の確認がありません',
    evidence: [quoted],
    assumptions: [],
    unknowns: [],
    ...changes,
  };
}

/** Without an answer of its own: a proposal, or only the name of the next step. */
function step(changes: Partial<Deliverable>): Deliverable {
  return answer({ answer: '', evidence: [], ...changes });
}

interface Setup {
  changes?: Partial<NewTask>;
  project?: Partial<PinnedProject>;
  from?: string[];
  objects?: StoredObject[];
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
    projects: {},
    providers: {},
    agents: {},
  };
  const settings = { config, revision: 0 };
  const deps = { tasks, settings: async () => settings };

  async function create(id: string, setup: Setup, build: (draft: NewTask) => StoredObject[] = () => []) {
    const { changes, project, from = [], objects = [] } = setup;
    const fixed = pinnedSettings(60);
    const pinned = { ...fixed, project: { ...fixed.project, ...project } };
    config.projects.stock ??= pinned.project;
    const draft = newTask({
      id,
      input: { ...newTask().input, from },
      pin_digest: digest(pinned),
      source_digest: digest(files),
      ...changes,
    });
    const originals = [evidence('pin', pinned), evidence('base', files), ...objects, ...build(draft)];
    const stored = await tasks.create({ key: id, input_hash: id }, draft, { event, objects: originals });
    return { stored, pinned };
  }

  /** A consultation whose worker has just answered. */
  async function consult(setup: Setup = {}) {
    const { stored: created, pinned } = await create('task', setup);
    let stored = created;
    let attempts = 0;
    return async (response: Deliverable): Promise<Task> => {
      attempts += 1;
      const running = structuredClone(stored.task);
      running.state = 'running';
      delete running.after;
      running.active = {
        spec: { id: `respond-${attempts}`, image: 'worker', stage: 'respond', ttl_seconds: 60 },
        digest: running.base,
        started: 0,
        deadline: 1000,
        created: true,
        confirmed: true,
        dispatched: true,
      };
      stored = await tasks.save(stored, running, { event });
      const turn: Turn = { task: stored.task, pinned, settings, slots: 1 };
      const usage = { input_tokens: 1, output_tokens: 1 };
      const { next, change } = await acceptResponse(deps, turn, { usage, response });
      stored = await tasks.save(stored, next, change);
      return stored.task;
    };
  }

  /** Stops or resumes the use of everything that a task has delivered. */
  async function share(id: string, withdrawn: boolean): Promise<void> {
    const stored = await tasks.get(id);
    const next = structuredClone(stored.task);
    for (const output of next.outputs ?? []) output.withdrawn = withdrawn;
    await tasks.save(stored, next, { event });
  }

  return { store, deps, create, consult, share };
}

test('an answer is delivered with quotes that exist at their lines', async () => {
  const { deps, consult } = createWorld();
  const reply = await consult({ changes: { guidance: '短くまとめる' } });
  const refused: Record<string, Citation> = {
    'another line': { ...quoted, line: 1 },
    'an invented quote': { ...quoted, quote: '下限を確認する' },
    'an unknown file': { ...quoted, source: 'src/other.mjs' },
  };
  for (const [name, citation] of Object.entries(refused)) {
    await assert.rejects(reply(answer({ evidence: [citation] })), { code: 'invalid' }, name);
  }

  const task = await reply(answer());
  assert.deepEqual([task.state, task.after], ['cleaning', 'delivered']);
  assert.deepEqual([task.route_reason, task.guidance], ['調査の依頼のため', undefined]);
  const [output] = task.outputs ?? [];
  assert.deepEqual([output.kind, output.ref], ['research', `task@${task.revision}`]);
  const { content, internal } = await loadArtifact(deps, 'stock', output.ref);
  assert.deepEqual([content.evidence, internal], [[quoted], undefined]);
});

test('a proposal waits for an approval and binds its quotes to the text of a criterion', async () => {
  const { store, consult } = createWorld();
  const reply = await consult();
  const citation = { criterion: 1, source: '@request', quote: criterion, fact: '依頼の条件', line: 3 };
  const task = await reply(step({ proposal, evidence: [citation] }));
  assert.equal(task.after, 'proposal');
  assert.deepEqual(task.brief, proposal);
  assert.equal(task.proposal_evidence?.[0].condition, criterion);
  assert.equal(task.candidate, undefined);
  assert.equal(task.outputs?.at(-1)?.kind, 'plan');
  assert.ok(store.contents.has(`task/proposal/${task.active?.spec.id}`));
});

test('an inspection runs registered checks, or reports that there are none', async () => {
  const registered = await createWorld().consult({ project: audited });
  const started = await registered(step({ inspect: true }));
  assert.deepEqual([started.stage, started.after, started.inspecting], ['verify', 'queued', true]);
  assert.equal(started.outputs, undefined);

  const unregistered = await createWorld().consult();
  const ended = await unregistered(step({ inspect: true }));
  assert.deepEqual([ended.stage, ended.after], ['respond', 'delivered']);
  assert.equal(ended.outputs?.at(-1)?.kind, 'inspect');
});

test('a source that a person stops during the consultation is not used', async () => {
  const { deps, create, consult, share } = createWorld();
  const research = answer({ evidence: [], unknowns: ['運用は未確認'] });
  await create('source', {}, (draft) => [addResponse(draft, research, {}, false)]);
  const reply = await consult({ from: ['source@1'] });
  const { source_text = '' } = await loadArtifact(deps, 'stock', 'source@1');
  const quote = '下限の確認がありません';
  const line = source_text.split('\n').findIndex((text) => text.includes(quote)) + 1;
  const response = answer({ evidence: [{ source: '@1', quote, fact: '以前の調査', line }] });

  await share('source', true);
  await assert.rejects(reply(response), { code: 'sharing' });
  await share('source', false);
  const task = await reply(response);
  const artifact = await loadArtifact(deps, 'stock', task.outputs?.at(-1)?.ref ?? '');
  assert.deepEqual(artifact.cited, { '@1': 'source@1' });
});

test('findings of an inspection only reach internal work', async () => {
  const report = inspectionReport({ ...pinnedSettings(60).project, ...audited }, [audit]);
  const proposing = step({ proposal });
  // A proposal that was made without the findings is made again with them.
  for (const [first, second, mode, after] of [
    [step({ use_inspection: 'research' }), answer(), 'research', 'delivered'],
    [proposing, proposing, 'plan', 'proposal'],
  ] as const) {
    const { deps, create, consult } = createWorld();
    await create('source', { project: audited }, (draft) => [addInspection(draft, report)]);
    const reply = await consult({ project: audited, from: ['source@1'] });
    const requested = await reply(first);
    assert.deepEqual([requested.after, requested.internal_mode], ['queued', mode]);
    assert.deepEqual([requested.brief, requested.outputs], [undefined, undefined]);

    const task = await reply(second);
    assert.equal(task.after, after);
    const { internal } = await loadArtifact(deps, 'stock', task.outputs?.at(-1)?.ref ?? '');
    assert.equal(internal, true);
  }
});

test('a fetched base is only known by its manifest', async () => {
  const entries = { [source]: describe(files[source]) };
  const manifest: Manifest = { commit: newTask().base, entries };
  const github = 'example/stock';
  const reply = await createWorld().consult({
    changes: { remote_source: true, github, manifest_digest: digest(manifest) },
    project: { source: 'github', path: '', github },
    objects: [evidence('manifest', manifest)],
  });
  await assert.rejects(reply(answer({ evidence: [{ ...quoted, line: 3 }] })), { code: 'invalid' });
  assert.equal((await reply(answer())).after, 'delivered');
});

test('an answer is refused outside a consultation or for another kind of project', async () => {
  const candidate = { id: 'implement-1', digest: 'd1', paths: [], added: 0, deleted: 0, summary: '' };
  const others: Setup[] = [
    { changes: { candidate } },
    { changes: { notes_only: true } },
    { changes: { agent_names: { respond: 'lead' } } },
  ];
  for (const setup of others) {
    const reply = await createWorld().consult(setup);
    await assert.rejects(reply(answer()), { code: 'invalid' });
  }
});
