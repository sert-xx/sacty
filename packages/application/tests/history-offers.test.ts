import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, ContextVersion, GitLayer, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { DecisionRecord } from '@sacty/contracts/policy';
import { StoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { Journal, Pinned, Task, Version } from '@sacty/contracts/task';

import { evidence } from '../src/evidence.js';
import { prepareDraft } from '../src/guidance/draft.js';
import { deriveLesson } from '../src/intake/study.js';
import { addResponse, addTrial, resolveReferences } from '../src/outputs.js';
import type { Contexts } from '../src/ports.js';
import { openJournal } from '../src/records/journal.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings } from './support.js';

const event = { kind: 'saved', detail: '' };
const auth = { mode: 'subscription' } as const;
const agent = { provider: 'codex' } as const;
const repository = { name: 'team', github: 'example/rules', ref: 'refs/heads/main', decisions: true };
const layer: GitLayer = { ...repository, write: 'pull_request' };
const version: ContextVersion = { ...repository, commit: 'c1', digest: 'd1' };
const stock: Project = { path: '/synthetic', branch: 'main', checks: [], max_files: 0, max_lines: 0 };
const pinned: Pinned = {
  ...pinnedSettings(60),
  versions: [version],
  roles: { respond: { agent, auth }, decide: { agent, auth } },
};

const [criterion = ''] = newTask().input.criteria ?? [];
const first = { revision: 1, number: 1, before: criterion, after: '在庫がなければ欠品と表示する' };
const second = { revision: 2, number: 1, before: first.after, after: '在庫がなければ入荷日を表示する' };
const words = '個数で表示する';
const ruling = '入荷日がない場合の表示を確認してください';

const unused = async (): Promise<never> => {
  throw new Error('この試験では使いません');
};

/** A blocked task with an answer, two amendments and a decision on a trial that derives from another task. */
async function createWorld() {
  const store = memoryStore();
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
    projects: { stock },
    contexts: { base: {} },
    backends: { local: pinned.backend },
    providers: { codex: { auth } },
    agents: { lead: agent },
  };
  const contexts: Contexts = {
    layers: () => [layer],
    load: unused,
    files: unused,
    edit: unused,
    propose: unused,
  };
  const deps = { tasks, contexts, settings: async () => ({ config, revision: 0 }) };
  const fixed = {
    pin_digest: digest(pinned),
    context_digest: digest(pinned.context),
    context_versions: [version],
  };

  async function change(
    id: string,
    edit: (next: Task) => StoredObject[] | void | Promise<StoredObject[]>,
  ): Promise<void> {
    const stored = await tasks.get(id);
    const next = structuredClone(stored.task);
    const objects = (await edit(next)) ?? [];
    await tasks.save(stored, next, { event, objects });
  }

  const origin = newTask({ ...fixed, id: 'origin', state: 'delivered' });
  const content = { reason: '', answer: '残数は出庫後に減る', evidence: [], assumptions: [], unknowns: [] };
  const answered = addResponse(origin, content, {}, false);
  const originRequest = { key: 'origin', input_hash: 'origin' };
  await tasks.create(originRequest, origin, { event, objects: [evidence('pin', pinned), answered] });

  const work = newTask({
    ...fixed,
    id: 'work',
    input: { ...newTask().input, from: ['origin@1'] },
    answers: { 'respond-1': { question: '単位は要りますか', answer: words, revision: 1 } },
  });
  const workRequest = { key: 'work', input_hash: 'work' };
  await tasks.create(workRequest, work, { event, objects: [evidence('pin', pinned)] });
  await change('work', async (next) => {
    const candidateVersion: Version = { delta: { 'src/stock.ts': { data: 'MA==' } }, patch: '+0\n' };
    const candidate = { id: 'edit', digest: digest(candidateVersion), paths: ['src/stock.ts'] };
    const check: Check = {
      command: ['npm', 'test'],
      exit: 0,
      output: '1 件成功',
      truncated: false,
      duration_ms: 1,
    };
    const decision: DecisionRecord = {
      id: 'decide',
      conditions_revision: second.revision,
      candidate_id: candidate.id,
      digest: candidate.digest,
      inputs: 'inputs',
      reports: {},
      judgment: { verdict: 'unsure', action: ruling, responses: [] },
    };
    next.state = 'blocked';
    next.stage = 'decide';
    next.amendments = [first, second];
    next.candidate = { ...candidate, added: 1, deleted: 0, summary: '' };
    next.checks = [check];
    next.decisions = [decision];
    const record = evidence('decision/decide', decision);
    const outcome = { status: 'changes_requested', decision: ruling, required: 1 } as const;
    return [
      evidence('amendment/1', first),
      evidence('amendment/2', second),
      evidence('version/edit', candidateVersion),
      record,
      await addTrial(deps, next, pinned, outcome, record),
    ];
  });

  return {
    store,
    config,
    deps,
    change,
    open: (ref: string): Promise<Journal> => openJournal(deps, 'work', { ref }),

    /** What a proposal to Git would show as the words of the person. */
    async propose(ref: string): Promise<string> {
      const { task } = await tasks.get('work');
      const text = { when: '在庫の一覧', rule: '個数で表示する。' };
      const request = { revision: task.revision, layer: 'team', name: 'unit', ref, ...text };
      return (await prepareDraft(deps, task, request)).origin.assignment;
    },

    /** The trial and the quote that a request for a lesson would start from. */
    async learn(ref: string): Promise<[trial: string, quote: string]> {
      const { task } = await tasks.get('work');
      const { input } = await deriveLesson(deps, task, { revision: task.revision, ref });
      const { project, request = '', from = [] } = input;
      await resolveReferences(deps, project, from);
      return [from[0], request.split('\n', 1)[0]];
    },
  };
}

type World = Awaited<ReturnType<typeof createWorld>>;

function offers({ decision_text, study_trial, study_quote }: Journal): (string | undefined)[] {
  return [decision_text, study_trial, study_quote];
}

test('an offer is exactly what the next step starts from', async () => {
  const { open, propose, learn } = await createWorld();
  for (const [ref, text] of [
    ['answer-respond-1', words],
    ['amend-2', second.after],
  ]) {
    assert.deepEqual(offers(await open(ref)), [text, undefined, undefined], ref);
    assert.equal(await propose(ref), text);
  }
  assert.deepEqual(offers(await open('decision-1')), [undefined, 'work@2', ruling]);
  assert.deepEqual(await learn('decision-1'), ['work@2', ruling]);

  // Neither the request nor a criterion that a person has replaced states a current decision.
  for (const ref of ['request', 'amend-1']) {
    assert.deepEqual(offers(await open(ref)), [undefined, undefined, undefined], ref);
    await assert.rejects(propose(ref), { code: 'invalid' }, ref);
    await assert.rejects(learn(ref), { code: 'invalid' }, ref);
  }
});

test('a record stays readable without an offer that the next step would refuse', async () => {
  const answer = 'answer-respond-1';
  const decision = 'decision-1';
  const stop =
    (id: string) =>
    ({ change }: World): Promise<void> =>
      change(id, ({ outputs = [] }) => void (outputs[0].withdrawn = true));
  const narrow = ({ config }: World): void => {
    config.projects.stock = { ...stock, source_paths: ['src'] };
  };
  const cases: [ref: string, code: string, interrupt: (world: World) => Promise<void> | void][] = [
    [answer, 'sharing', stop('origin')],
    [answer, 'sharing', stop('work')],
    [answer, 'sharing', ({ change }) => change('work', (next) => void (next.private_through = 1))],
    [answer, 'action', ({ change }) => change('work', (next) => void (next.state = 'running'))],
    [answer, 'scope', narrow],
    [answer, 'scope', ({ config }) => void (config.contexts = {})],
    [answer, 'snapshot', ({ store }) => void store.contents.delete('work/pin')],
    [answer, 'snapshot', ({ store }) => void store.contents.set('origin/artifact/origin@1', Buffer.from('{}'))],
    [decision, 'invalid', stop('work')],
    [
      decision,
      'invalid',
      ({ change }) =>
        change('work', (next) => {
          const note = { revision: next.revision + 1, ref: decision, mode: 'reject', reason: '誤り' } as const;
          next.feedback = [note];
          return [evidence(`feedback/${note.revision}`, note)];
        }),
    ],
    [decision, 'sharing', narrow],
    [decision, 'snapshot', ({ store }) => void store.contents.delete('work/version/edit')],
  ];
  for (const [ref, code, interrupt] of cases) {
    const world = await createWorld();
    await interrupt(world);
    const journal = await world.open(ref);
    const label = `${ref} ${code}`;
    assert.deepEqual(
      journal.entries.map((entry) => entry.ref),
      [ref],
      label,
    );
    assert.deepEqual(offers(journal), [undefined, undefined, undefined], label);
    await assert.rejects(ref === decision ? world.learn(ref) : world.propose(ref), { code }, label);
  }
});

test('without an orchestrator no lesson is offered', async () => {
  const { config, open } = await createWorld();
  delete config.defaults.orchestrator;
  assert.deepEqual(offers(await open('decision-1')), [undefined, undefined, undefined]);
});

test('a failed store is reported and not taken for a missing permission', async () => {
  const { store, deps } = await createWorld();
  const cases = [
    ['answer-respond-1', 'work/pin'],
    ['answer-respond-1', 'origin/artifact/origin@1'],
    ['decision-1', 'work/artifact/work@2'],
    ['decision-1', 'work/version/edit'],
  ];
  for (const [ref, unreachable] of cases) {
    const tasks = openTasks({
      ...store,
      async object(id, name) {
        if (`${id}/${name}` === unreachable) throw new StoreError('database');
        return store.object(id, name);
      },
    });
    await assert.rejects(openJournal({ ...deps, tasks }, 'work', { ref }), { code: 'database' }, unreachable);
  }

  const tasks = openTasks({
    ...store,
    async get(id) {
      if (id === 'origin') throw new StoreError('database');
      return store.get(id);
    },
  });
  await assert.rejects(openJournal({ ...deps, tasks }, 'work', { ref: 'answer-respond-1' }), {
    code: 'database',
  });
});
