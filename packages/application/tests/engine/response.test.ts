import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, Denial, ProviderName } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Manifest } from '@sacty/contracts/job';
import type { Brief, Citation, Deliverable } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Assignment, Pinned, PinnedProject, Task, UsedAgent } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { describe, guideSource } from '@sacty/domain/job';
import { inspectionReport } from '@sacty/domain/project';
import { createFile } from '@sacty/domain/worktree';

import { acceptResponse } from '../../src/engine/response.js';
import type { Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import { addInspection, addResponse, loadArtifact } from '../../src/outputs.js';
import { packObjects } from '../../src/pack.js';
import { openTasks, type NewTask } from '../../src/tasks.js';
import { pack, packed, plainPack } from '../pack-support.js';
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
const table = 'skills/audit/references/stock.csv';
const skills: Files = { ...pack, [table]: createFile(Buffer.from('品名,在庫\nりんご,3\n')) };
const counted: Citation = { source: guideSource(table), quote: 'りんご,3', fact: '表の在庫数', line: 2 };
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
  /** The files of the packed skills that the worker receives. */
  skills?: Files;
  denials?: Denial[];
  from?: string[];
  objects?: StoredObject[];
  alternates?: Pinned['alternates'];
  /** The agent that the attempt was reserved for. */
  agent?: UsedAgent;
}

/** The consultation starts with Claude Code. */
function settingsWith({ alternates, denials, skills: given }: Setup): Pinned {
  const plain = pinnedSettings(60);
  const material = given === undefined ? { rules: [], skills: {} } : packed(given).material;
  return {
    ...plain,
    backend: { ...plain.backend, workspace: 'task' },
    context: { respond: { ...material, denials } },
    roles: { respond: { agent: { provider: 'claude' }, auth: { mode: 'subscription' } } },
    ...(alternates !== undefined && { alternates }),
  };
}

/** A base that only the runtime has read. */
function fetched(entries: Manifest['entries']): Setup {
  const manifest: Manifest = { commit: newTask().base, entries };
  const github = 'example/stock';
  return {
    changes: { remote_source: true, github, manifest_digest: digest(manifest) },
    project: { source: 'github', path: '', github },
    objects: [evidence('manifest', manifest)],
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
  const deps = { store, tasks, settings: async () => settings };

  async function create(id: string, setup: Setup, build: (draft: NewTask) => StoredObject[] = () => []) {
    const { changes, project, skills: given, from = [], objects = [] } = setup;
    const fixed = settingsWith(setup);
    const packs = given === undefined ? {} : { [packed(given).name]: given };
    const pinned = { ...fixed, project: { ...fixed.project, ...project } };
    config.projects.stock ??= pinned.project;
    const draft = newTask({
      id,
      input: { ...newTask().input, from },
      pin_digest: digest(pinned),
      source_digest: digest(files),
      ...changes,
    });
    const originals = [
      evidence('pin', pinned),
      evidence('base', files),
      ...packObjects(pinned, packs),
      ...objects,
      ...build(draft),
    ];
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
        ...(setup.agent !== undefined && { agent: setup.agent }),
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
    'a skill that the task does not have': counted,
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
  const reply = await createWorld().consult(fetched({ [source]: describe(files[source]) }));
  await assert.rejects(reply(answer({ evidence: [{ ...quoted, line: 3 }] })), { code: 'invalid' });
  assert.equal((await reply(answer())).after, 'delivered');
});

test('a quote from a skill has to be in the files that were fixed for the task', async () => {
  // The project has another version at the same path. It must not stand in for the skill.
  const newer = createFile(Buffer.from('品名,在庫\nりんご,5\n'));
  const setups: Setup[] = [{ skills }, { skills, ...fetched({ [table]: describe(newer) }) }];
  const refused: Record<string, Citation> = {
    'another version': { ...counted, quote: 'りんご,5' },
    'another line': { ...counted, line: 1 },
    'a protected file, which no pack contains': {
      ...counted,
      source: guideSource('skills/audit/.env.example'),
    },
  };
  for (const setup of setups) {
    const reply = await createWorld().consult(setup);
    for (const [name, citation] of Object.entries(refused)) {
      await assert.rejects(reply(answer({ evidence: [citation] })), { code: 'invalid' }, name);
    }
    const task = await reply(answer({ evidence: [counted] }));
    assert.equal(task.after, 'delivered');
  }
});

/** Rules for the CLI of the consultation, beside one that stops only the other CLI. */
function forbid(...rules: string[]): Denial[] {
  const place = 'team/agents';
  const other: Denial = { provider: 'codex', source: place, unenforceable: '操作前の hooks は使えません' };
  return [other, ...rules.map((rule): Denial => ({ provider: 'claude', source: place, rule }))];
}

test('a quote from a file that the rules hide from its worker is not adopted', async () => {
  const cases: [rule: string, setup: Setup, citation: Citation][] = [
    ['Read(./src/**)', {}, quoted],
    ['Read(./src/**)', fetched({ [source]: describe(files[source]) }), quoted],
    ['Read(//**/*.csv)', { skills }, counted],
    ['Read', { skills }, counted],
  ];
  // Neither a rule for editing nor one for the workspace hides these files.
  const harmless = forbid('Edit(./src/**)', 'Read(./skills/**)', 'Read(./private/**)');
  for (const [rule, setup, citation] of cases) {
    const response = answer({ evidence: [citation] });
    const hidden = await createWorld().consult({ ...setup, denials: forbid(rule) });
    await assert.rejects(hidden(response), { code: 'invalid' }, rule);
    const visible = await createWorld().consult({ ...setup, denials: harmless });
    assert.equal((await visible(response)).after, 'delivered', rule);
  }
});

test('after a handover, a quote is judged by the rules of the side that has answered', async () => {
  const codex: Assignment = { agent: { provider: 'codex' }, auth: { mode: 'subscription' } };
  const cases: [ProviderName | undefined, boolean][] = [
    [undefined, false],
    ['claude', false],
    ['codex', true],
  ];
  for (const [provider, adopted] of cases) {
    const agent = provider && { provider, auth: 'subscription' as const };
    const setup: Setup = { denials: [{ provider: 'claude', source: 'team/agents', rule: 'Read(./src/**)' }] };
    const reply = await createWorld().consult({ ...setup, alternates: { respond: codex }, agent });
    if (adopted) assert.equal((await reply(answer())).after, 'delivered');
    else await assert.rejects(reply(answer()), { code: 'invalid' }, provider);
  }
});

test('a rule for files does not reach the text of the request', async () => {
  const asked: Citation = { source: '@request', quote: criterion, fact: '依頼の条件', line: 3 };
  const reply = await createWorld().consult({ denials: forbid('Read(*request*)') });
  assert.equal((await reply(answer({ evidence: [asked] }))).after, 'delivered');
});

test('an answer is not accepted while the fixed skills are missing or altered', async () => {
  const { store, consult } = createWorld();
  const reply = await consult({ skills });
  const response = answer({ evidence: [counted] });
  const place = `task/pack/${packed(skills).name}`;
  const original = store.contents.get(place) ?? assert.fail();

  store.contents.delete(place);
  await assert.rejects(reply(response), { code: 'snapshot' });
  // The quoted line is still there. Only the script has lost its executable bit.
  store.contents.set(place, Buffer.from(JSON.stringify({ ...skills, ...plainPack })));
  await assert.rejects(reply(response), { code: 'snapshot' });

  store.contents.set(place, original);
  assert.equal((await reply(response)).after, 'delivered');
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
