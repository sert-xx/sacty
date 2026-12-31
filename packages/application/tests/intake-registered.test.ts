import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, Denial, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { FixedDefinition } from '@sacty/contracts/project';
import { StoreError } from '@sacty/contracts/store';
import type {
  CheckRecord,
  ContextSnapshot,
  Creator,
  NewInput,
  State,
  Task,
  Version,
} from '@sacty/contracts/task';
import { parseIssueUrl } from '@sacty/domain/input';
import { allowed, type GitRules } from '@sacty/domain/project';
import { failureFingerprint } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { fixedContext } from '../src/fixed-context.js';
import { createIntake } from '../src/intake.js';
import { addResponse, addTrial } from '../src/outputs.js';
import { readPack } from '../src/pack.js';
import type { ProjectGuidance, Projects, Settings } from '../src/ports.js';
import { previewProject } from '../src/projects.js';
import { issueKey, openTasks } from '../src/tasks.js';
import { pack, packed } from './pack-support.js';
import { memoryStore, newTask, requester } from './support.js';

type Dependencies = Parameters<typeof createIntake>[0];

const url = 'https://git.example/team/context';
const parent = 'https://git.example/team/parent';
const shop = 'https://github.com/example/shop';
const issue_url = `${shop}/issues/3`;
const commit = 'b'.repeat(40);
const unit = ['node', '--test'];
const colleague: Creator = { ...requester, id: 'user-2', name: '同僚' };
const author: Creator = { id: '7', name: 'issue-author', source: 'github' };

const question: NewInput = { project: 'sacty', title: '在庫の数え方を知りたい' };
const criteria = ['在庫がなければ 0 を表示する'];
const change: NewInput = { project: 'sacty', title: '在庫を表示する', mode: 'quick', criteria };

const notes: Project = {
  source: 'notes',
  path: '',
  branch: '',
  checks: [],
  max_files: 0,
  max_lines: 0,
};
const { name: packName, material } = packed(pack);

function configured(): Config {
  return {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      orchestrator: 'lead',
      timeout_seconds: 600,
      concurrency: 1,
      max_reworks: 2,
    },
    projects: {},
    registrations: { sacty: url },
    environments: { web: { image: 'web:1', selectable_checks: [unit] } },
    providers: { claude: { auth: { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' } } },
    agents: {
      lead: { provider: 'claude', model: 'lead-model' },
      author: { provider: 'claude', model: 'author-model' },
      reviewer: { provider: 'claude', model: 'reviewer-model' },
      gather: { provider: 'claude', model: 'gather-model' },
    },
    backends: {
      local: { kind: 'docker', image: 'worker:1', workspace: 'task' },
      separate: { kind: 'docker', image: 'worker:1' },
    },
  };
}

function createWorld() {
  const store = memoryStore();
  const tasks = openTasks(store);
  const config = configured();
  /** What the repository of the project contains now. */
  const git = { reachable: true, edition: 1, base: 'sacty-base', anonymous: false, denials: [] as Denial[] };
  const denied = new Set<string>();
  /** What the operator has not granted, although everyone may be able to read it. */
  const unlisted = new Set<string>();
  const rules: GitRules = {
    sameRepository: (a, b) => a === b,
    permission(repository) {
      if (denied.has(repository)) return 'denied';
      return unlisted.has(repository) ? 'anonymous' : 'granted';
    },
    permitsDirectory: () => false,
    assignsCheckout: () => false,
  };
  const settings: { -readonly [Key in keyof Settings]: Settings[Key] } = { config, revision: 0, git: rules };
  /** What was read outside the process, in order. */
  const reads: string[] = [];
  const unused = (): never => assert.fail('登録したプロジェクトの受付では使わない操作です');

  const define = (): FixedDefinition => ({
    url: config.registrations?.sacty ?? url,
    commit: String(git.edition).repeat(40),
    digest: digest(git.edition),
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: git.base,
      targets: {
        web: { repository: shop, environments: ['web', 'java'], allowed_paths: ['src'], checks: [unit] },
      },
    },
  });
  const guide = (): ProjectGuidance => {
    const rules = git.denials.length === 0 ? material : { ...material, denials: git.denials };
    const stages = { respond: rules, plan: rules, implement: rules };
    const snapshot: ContextSnapshot = {
      stages,
      versions: [],
      digest: digest(stages),
      record: { format: 'sacty-v1', reader: 1, items: [], warnings: [] },
      origins: [url, parent],
    };
    if (git.anonymous) snapshot.anonymous = true;
    return { snapshot, pack };
  };
  const unreachable = { fault: { code: 'unreachable', message: '定義を取得できません' } } as const;
  const projects: Projects = {
    async read() {
      if (!git.reachable) return unreachable;
      return { definition: define(), guidance: guide(), warnings: [], faults: {} };
    },
    async resolve(_config, _name, { mode, target, issue, issue_url: link }) {
      reads.push('definition');
      if (!git.reachable) return unreachable;
      const number = link === undefined ? issue : parseIssueUrl(link).number;
      const asks = mode === 'ask' || mode === 'research';
      const selected = target ?? (asks && number === undefined ? undefined : 'web');
      const fixed = { definition: define(), guidance: guide() };
      if (selected === undefined) return { ...fixed, project: notes };
      const code: Project = {
        ...notes,
        source: 'github',
        branch: 'main',
        github: 'example/shop',
        checks: asks ? [] : [unit],
        allowed_paths: ['src'],
        ...(!asks && { environments: ['web'] }),
      };
      const excluded = asks ? undefined : { java: '未登録' };
      return { ...fixed, project: code, target: selected, issue: number, commit, excluded };
    },
  };

  const deps: Dependencies = {
    tasks,
    projects,
    store: {
      async objectOwner(name) {
        const key = [...store.contents.keys()].find((stored) => stored.endsWith(`/${name}`));
        if (key === undefined) throw new StoreError('not_found');
        return key.split('/', 1)[0];
      },
    },
    settings: async () => settings,
    sources: {
      resolve: unused,
      capture: unused,
      async survey({ environments: candidates = [] }, version) {
        reads.push(`survey ${version}`);
        const report = { commit: version, files: 1, bytes: 1, tests: 0, candidates, missing: {} };
        const requirements = { required: [], likely: [], open: [] };
        return { report, requirements, missing: () => [], describePlaces: unused };
      },
    },
    contexts: { layers: unused, load: unused, files: unused, edit: unused, propose: unused },
    github: {
      async issue(repository, number) {
        reads.push(`issue ${repository} ${number}`);
        return { title: '在庫の表示', body: '', url: issue_url, author };
      },
      publish: unused,
    },
  };
  const intake = createIntake(deps);
  return { store, tasks, config, git, denied, unlisted, settings, reads, projects, deps, intake };
}

type World = ReturnType<typeof createWorld>;

/** Whether the task may take its next step under the settings in force. */
async function stands({ tasks, settings }: World, task: Task): Promise<boolean> {
  const { pinned } = await fixedContext(tasks, task);
  return allowed(task, pinned, settings);
}

/** Ends a question with an answer, as the engine does. */
async function answer({ tasks }: World, id: string): Promise<string> {
  const stored = await tasks.get(id);
  const next = structuredClone(stored.task);
  next.state = 'delivered';
  const content = { reason: '調査のため', answer: '調査の結果', evidence: [], assumptions: [], unknowns: [] };
  const artifact = addResponse(next, content, {}, false);
  const event = { kind: 'delivered', detail: '' };
  const { task } = await tasks.save(stored, next, { event, objects: [artifact] });
  return task.outputs?.[0].ref ?? '';
}

test('a registered project is fixed with its definition, guidance and target', async () => {
  const world = createWorld();
  const { deps, intake, reads, store, tasks } = world;
  const task = await intake.create(change, 'key', requester);

  assert.deepEqual(task.definition, { url, commit: '1'.repeat(40), digest: digest(1) });
  assert.deepEqual([task.input.target, task.input.context, task.base], ['web', 'sacty', commit]);
  assert.deepEqual([task.input.environment, task.environment?.method], ['web', 'single']);
  assert.deepEqual(task.environment?.survey.missing, { java: ['未登録'] });
  assert.deepEqual(reads, ['definition', `survey ${commit}`]);

  const pinned = await tasks.pinned(task);
  assert.equal(pinned.definition?.definition.targets.web.repository, shop);
  assert.deepEqual([pinned.project.checks, pinned.backend.image], [[unit], 'web:1']);
  assert.equal(pinned.context_record?.format, 'sacty-v1');
  assert.deepEqual(pinned.context_origins, [url, parent]);
  assert.deepEqual(await readPack({ store }, task, packName), pack);
  // Where the guidance was inherited from may only be visible to the operator.
  assert.doesNotMatch(JSON.stringify(task), /team\/parent/);
  assert.equal(await stands(world, task), true);

  await assert.rejects(createIntake({ ...deps, projects: undefined }).create(change, 'other', requester), {
    code: 'settings',
  });
});

test('a change of a registered target becomes a draft, but no question about it does', async () => {
  const { intake, store } = createWorld();
  const task = await intake.create(change, 'change', requester);
  assert.deepEqual([task.github, task.pr_first], ['example/shop', true]);
  assert.match(store.events.at(-1)?.detail ?? '', /example\/shop へドラフト PR/);

  const others: NewInput[] = [
    question,
    // It reads the code, but gets no environment for a change.
    { ...question, target: 'web' },
    { project: 'sacty', title: '環境の確認', mode: 'prepare' },
  ];
  for (const [i, input] of others.entries()) {
    const other = await intake.create(input, `other-${i}`, requester);
    assert.equal('pr_first' in other, false, JSON.stringify(input));
    assert.doesNotMatch(store.events.at(-1)?.detail ?? '', /ドラフト PR/);
  }
});

test('a survey is about the selected target and never picks one of several', async () => {
  const { config, deps, intake, projects, reads, store } = createWorld();
  // A survey asks no agent, so it needs no login.
  config.agents = {};
  const message = '対象を1件に決められません';
  const several: Projects = {
    ...projects,
    async resolve(settings, name, request, signal) {
      assert.equal(request.mode, 'prepare');
      if (request.target === undefined) return { fault: { code: 'ambiguous', message } };
      return projects.resolve(settings, name, request, signal);
    },
  };
  const { survey } = createIntake({ ...deps, projects: several });
  await assert.rejects(survey('sacty'), { code: 'scope', message });
  assert.deepEqual(reads, []);

  const found = await survey('sacty', undefined, 'web');
  assert.deepEqual([found.commit, found.candidates, found.missing], [commit, ['web'], { java: ['未登録'] }]);
  assert.deepEqual(reads, ['definition', `survey ${commit}`]);
  // The only target needs no selection.
  assert.deepEqual(await intake.survey('sacty'), found);
  assert.deepEqual(await survey('sacty', undefined, 'web', 'local'), found);

  // No request gets the code into an environment of this backend, so none of them fits.
  const separate = await survey('sacty', undefined, 'web', 'separate');
  assert.deepEqual([separate.backend, separate.candidates], ['separate', []]);
  assert.match(separate.missing?.web[0] ?? '', /workspace: task/);
  assert.equal(store.records.size, 0);
});

test('a new version of the definition only reaches new requests', async () => {
  const world = createWorld();
  const { git, intake, store, tasks } = world;
  const first = await intake.create(change, 'first', requester);
  const fixed = await tasks.pinned(first);

  git.edition = 2;
  assert.deepEqual(await intake.create(change, 'first', requester), first);
  const second = await intake.create(change, 'second', requester);
  assert.deepEqual(
    [first, second].map(({ definition }) => definition?.commit[0]),
    ['1', '2'],
  );
  assert.deepEqual(await tasks.pinned(first), fixed);

  // Without Git, an accepted request goes on and a new one is never based on an earlier version.
  git.reachable = false;
  assert.deepEqual(await intake.create(change, 'first', requester), first);
  assert.equal(await stands(world, first), true);
  await assert.rejects(intake.create(change, 'third', requester), { code: 'external' });
  assert.equal(store.records.size, 2);
});

test('another registration or a withdrawn permission stops an accepted request', async () => {
  const world = createWorld();
  const { config, denied, intake } = world;
  const task = await intake.create(change, 'key', requester);
  const others: Config['registrations'][] = [{}, { sacty: parent }];
  for (const registrations of others) {
    config.registrations = registrations;
    assert.equal(await stands(world, task), false);
  }
  config.registrations = { sacty: url };
  for (const origin of [url, parent, shop]) {
    denied.add(origin);
    assert.equal(await stands(world, task), false, origin);
    denied.clear();
  }
  assert.equal(await stands(world, task), true);
});

test('without a list, only guidance that was read without a login can still be used', async () => {
  const world = createWorld();
  const { git, intake, tasks, unlisted } = world;
  const granted = await intake.create(question, 'granted', requester);
  assert.equal((await tasks.pinned(granted)).context_anonymous, undefined);
  const result = await answer(world, granted.id);

  // The operator removes the list, and a new request finds the same parent readable for everyone.
  unlisted.add(parent);
  git.anonymous = true;
  const open = await intake.create(question, 'open', requester);
  assert.equal((await tasks.pinned(open)).context_anonymous, true);
  assert.doesNotMatch(JSON.stringify(open), /anonymous/);
  assert.deepEqual([await stands(world, granted), await stands(world, open)], [false, true]);

  const follow = (from: string, key: string): Promise<Task> =>
    intake.create({ ...question, from: [from] }, key, requester);
  await assert.rejects(follow(result, 'refused'), { code: 'sharing' });
  assert.equal(await stands(world, await follow(await answer(world, open.id), 'accepted')), true);

  unlisted.clear();
  assert.equal(await stands(world, granted), true);
  assert.equal(await stands(world, await follow(result, 'restored')), true);
});

test('a confirmed preview only accepts what it has shown', async () => {
  const { config, git, intake, projects, store } = createWorld();
  const { preview } = await previewProject({ projects }, config, 'sacty');
  const confirmed = { ...change, preview: preview.preview };
  const task = await intake.create(confirmed, 'key', requester);
  assert.equal('preview' in task.input, false);

  git.edition = 2;
  assert.deepEqual(await intake.create(confirmed, 'key', requester), task);
  await assert.rejects(intake.create(confirmed, 'other', requester), { code: 'conflict' });
  assert.equal(store.records.size, 1);
});

test('a confirmed preview does not cover an AI that was connected later', async () => {
  const { config, intake, projects, store, tasks } = createWorld();
  const look = async () => (await previewProject({ projects }, config, 'sacty')).preview;
  const shown = await look();
  assert.deepEqual(shown.recipients, [{ provider: 'claude', auth: 'api-key' }]);
  const confirmed = { ...question, preview: shown.preview };
  const task = await intake.create(confirmed, 'key', requester);

  // The operator connects the other one and starts the service again.
  const codex = { provider: 'codex' } as const;
  config.providers.codex = { auth: { mode: 'subscription' } };
  config.alternates = { lead: codex, author: codex, reviewer: codex, gather: codex };
  await assert.rejects(intake.create(confirmed, 'other', requester), {
    code: 'conflict',
    message: /AI の送信先が、確認した後に更新されました/,
  });
  assert.equal(store.records.size, 1);

  // What was accepted before is still the same request, and stays with the first one.
  assert.deepEqual(await intake.create(confirmed, 'key', requester), task);
  assert.equal((await tasks.pinned(task)).alternates, undefined);

  const again = await look();
  assert.deepEqual(
    again.recipients?.map(({ provider }) => provider),
    ['claude', 'codex'],
  );
  const accepted = await intake.create({ ...question, preview: again.preview }, 'other', requester);
  assert.equal((await tasks.pinned(accepted)).alternates?.respond?.agent.provider, 'codex');
  assert.equal(store.records.size, 2);
});

test('one issue is one request, by number or by URL and without Git', async () => {
  const { git, intake, reads, store } = createWorld();
  const numbered: NewInput = { project: 'sacty', issue: 3 };
  const task = await intake.create(numbered, 'key', requester);
  assert.deepEqual([task.created_by, task.issue_author], [requester, author]);
  assert.deepEqual([task.input.issue, task.input.target, task.issue_url], [3, 'web', issue_url]);

  // The same number could mean another repository by now.
  git.reachable = false;
  reads.length = 0;
  assert.deepEqual(await intake.create(numbered, 'key', requester), task);
  const linked: NewInput = { project: 'sacty', issue_url: 'https://github.com/Example/Shop/issues/3' };
  assert.deepEqual(await intake.create(linked, 'another', colleague), task);
  assert.deepEqual(reads, []);
  await assert.rejects(intake.create({ ...linked, target: 'api' }, 'third', colleague), {
    code: 'conflict',
    message: /対象/,
  });

  git.reachable = true;
  assert.deepEqual(await intake.create(numbered, 'fourth', colleague), task);
  assert.equal(store.records.size, 1);
});

/** Brings a task into a state, as a decision or the engine does. */
async function enter({ tasks }: World, id: string, state: State, changes: Partial<Task> = {}): Promise<Task> {
  const stored = await tasks.get(id);
  const next = { ...structuredClone(stored.task), ...changes, state };
  return (await tasks.save(stored, next, { event: { kind: state, detail: '' } })).task;
}

test('after a change of the Git, an issue starts again only once its task was canceled', async () => {
  const world = createWorld();
  const { config, intake, store, tasks } = world;
  const linked: NewInput = { project: 'sacty', issue_url };
  const numbered: NewInput = { project: 'sacty', issue: 3 };
  const first = await intake.create(linked, 'first', requester);

  config.registrations = { sacty: parent };
  const cancelFirst = '取り消しが終わってから';
  const states: [State, string][] = [
    ['queued', cancelFirst],
    ['running', cancelFirst],
    ['blocked', cancelFirst],
    ['approved', cancelFirst],
    ['stopping', cancelFirst],
    ['cleaning', cancelFirst],
    ['publishing', '照合してください'],
    ['delivered', 'Issue を指定せずに'],
    ['published', 'Issue を指定せずに'],
  ];
  for (const [state, advice] of states) {
    await enter(world, first.id, state);
    for (const input of [linked, numbered]) {
      await assert.rejects(
        intake.create(input, 'second', requester),
        { code: 'conflict', message: new RegExp(`${first.id}.*${advice}`) },
        state,
      );
    }
  }
  assert.equal(store.records.size, 1);

  const canceled = await enter(world, first.id, 'canceled');
  // Only the answer to the first attempt may have been lost, so the same key starts nothing.
  assert.deepEqual(await intake.create(linked, 'first', requester), canceled);
  assert.equal(store.records.size, 1);

  const [second, simultaneous] = await Promise.all([
    intake.create(linked, 'second', requester),
    intake.create(numbered, 'second', colleague),
  ]);
  assert.equal(simultaneous.id, second.id);
  assert.notEqual(second.id, first.id);
  assert.deepEqual([second.definition?.url, second.input.issue], [parent, 3]);
  assert.equal((await intake.create(linked, 'third', colleague)).id, second.id);
  assert.deepEqual((await tasks.get(first.id)).task, canceled);
  assert.deepEqual([await stands(world, canceled), await stands(world, second)], [false, true]);
  assert.equal(store.records.size, 2);

  // The first URL again does not lead back to the canceled task, and still permits only one.
  config.registrations = { sacty: url };
  await assert.rejects(intake.create(linked, 'fourth', requester), {
    code: 'conflict',
    message: new RegExp(second.id),
  });
  await enter(world, second.id, 'canceled');
  const third = await intake.create(linked, 'fourth', requester);
  assert.equal(third.definition?.url, url);
  assert.equal((await intake.create(numbered, 'fifth', requester)).id, third.id);
  assert.equal(store.records.size, 3);
});

test('an issue whose publication was started is never repeated, even after a cancellation', async () => {
  const world = createWorld();
  const { config, intake, store } = world;
  const linked: NewInput = { project: 'sacty', issue_url };
  const { id } = await intake.create(linked, 'first', requester);

  config.registrations = { sacty: parent };
  // A refused publication leads back to an approved task, although a pull request can exist.
  for (const state of ['approved', 'canceled'] as const) {
    await enter(world, id, state, { action_at: 0 });
    await assert.rejects(
      intake.create(linked, 'second', requester),
      { code: 'conflict', message: /GitHub の PR を確認.*Issue を指定せずに/ },
      state,
    );
  }
  assert.equal(store.records.size, 1);
});

test('a canceled issue is not repeated without another Git for the same project', async () => {
  const world = createWorld();
  const { config, git, intake, store } = world;
  const linked: NewInput = { project: 'sacty', issue_url };
  const { id } = await intake.create(linked, 'first', requester);
  const canceled = await enter(world, id, 'canceled');

  git.edition = 2;
  assert.deepEqual(await intake.create(linked, 'second', requester), canceled);
  config.registrations = { sacty: url, other: parent };
  await assert.rejects(intake.create({ ...linked, project: 'other' }, 'third', requester), {
    code: 'conflict',
    message: /プロジェクト/,
  });
  // A missing registration can be restored, so it does not make room for another task.
  config.registrations = {};
  assert.deepEqual(await intake.create(linked, 'fourth', requester), canceled);
  assert.equal(store.records.size, 1);
});

test('an issue from the settings file also has to be canceled before a registration takes over', async () => {
  const world = createWorld();
  const { intake, store, tasks } = world;
  const key = issueKey('example/shop', 3);
  const draft = newTask();
  const earlier = { ...draft, input: { ...draft.input, project: 'sacty', issue: 3 } };
  const event = { kind: 'created', detail: '' };
  const { task } = await tasks.create({ key, input_hash: digest(key) }, earlier, { event });

  const linked: NewInput = { project: 'sacty', issue_url };
  await assert.rejects(intake.create(linked, 'key', requester), { code: 'conflict', message: /取り消し/ });
  await enter(world, task.id, 'canceled');
  assert.equal((await intake.create(linked, 'key', requester)).definition?.url, url);
  assert.equal(store.records.size, 2);
});

test('a question without a target reads no code, and its result can lead to a change', async () => {
  const world = createWorld();
  const { config, intake, reads, tasks } = world;
  const task = await intake.create(question, 'key', requester);
  assert.deepEqual(reads, ['definition']);
  assert.deepEqual([task.notes_only, task.remote_source, task.github], [true, undefined, undefined]);
  assert.deepEqual([task.input.target, task.environment], [undefined, undefined]);
  assert.deepEqual((await tasks.pinned(task)).project.checks, []);
  assert.equal(await stands(world, task), true);

  const from = [await answer(world, task.id)];
  const next = await intake.create({ ...change, target: 'web', from }, 'next', requester);
  assert.deepEqual([next.input.from, next.input.target, next.remote_source], [from, 'web', true]);
  assert.equal((await tasks.get(task.id)).task.input.target, undefined);

  config.registrations = { sacty: parent };
  await assert.rejects(intake.create({ ...change, from }, 'moved', requester), { code: 'sharing' });
});

test('a question runs in the base environment of the definition, which no change depends on', async () => {
  const world = createWorld();
  const { config, git, intake, tasks } = world;
  git.base = 'docs';
  await assert.rejects(intake.create(question, 'key', requester), { code: 'scope', message: /docs/ });
  assert.equal((await intake.create(change, 'change', requester)).stage, 'implement');

  config.environments = { ...config.environments, docs: { image: 'docs:1' } };
  const task = await intake.create(question, 'key', requester);
  assert.equal((await tasks.pinned(task)).backend.image, 'docs:1');
  assert.equal(await stands(world, task), true);
});

/** Ends a change with a failed check, as the engine does. */
async function fail({ tasks }: World, id: string): Promise<void> {
  const stored = await tasks.get(id);
  const next = structuredClone(stored.task);
  const check: Check = { command: unit, exit: 1, output: '--- FAIL: 在庫\n', truncated: false, duration_ms: 1 };
  const version: Version = { delta: { 'src/stock.ts': { data: 'MQ==' } }, patch: '+1\n' };
  const record: CheckRecord = { digest: digest(version), checks: [check] };
  const candidate_id = 'implement-1';
  const changed = { paths: ['src/stock.ts'], added: 1, deleted: 0, summary: '' };
  next.state = 'blocked';
  next.stage = 'verify';
  next.candidate = { id: candidate_id, digest: record.digest, ...changed };
  next.checks = [check];
  next.verifications = [
    {
      id: 'verify-2',
      record_digest: digest(record),
      revision: 2,
      candidate_id,
      digest: record.digest,
      count: 1,
      failed: 1,
      diagnostic: failureFingerprint(check),
    },
  ];
  const checks = evidence('checks/verify-2', record);
  const outcome = { status: 'check_failed', decision: '検証に失敗しました', required: 1 } as const;
  const trial = await addTrial({ tasks }, next, await tasks.pinned(next), outcome, checks);
  const objects = [evidence(`version/${candidate_id}`, version), checks, trial];
  await tasks.save(stored, next, { event: { kind: 'check_failed', detail: '' }, objects });
}

test('a lesson does not repeat the target, the rules or the environment of its source', async () => {
  const world = createWorld();
  const { intake } = world;
  const { id } = await intake.create(change, 'key', requester);
  await fail(world, id);

  const task = await intake.learn(id, { revision: 2, ref: 'check-2-1' }, 'lesson', colleague);
  assert.deepEqual([task.input.from, task.input.mode, task.notes_only], [[`${id}@2`], 'research', true]);
  assert.deepEqual([task.input.target, task.input.environment], [undefined, undefined]);
  assert.deepEqual([task.input.context, task.definition?.url], ['sacty', url]);
  assert.equal(await stands(world, task), true);
});

test('only work that the CLI in use could not start is refused because of a prohibition', async () => {
  const { git, intake, store } = createWorld();
  const source = 'team/agents/claude/settings.json';
  git.denials = [
    { provider: 'claude', source, rule: 'Edit' },
    // It binds the other CLI, which must not matter here.
    { provider: 'codex', source: 'team/agents/codex/config.toml', unenforceable: '制限を再現できません' },
  ];
  await assert.rejects(intake.create(change, 'change', requester), {
    code: 'scope',
    message: /Claude Code.*実装を始められません.*settings\.json/,
  });
  assert.equal(store.records.size, 0);

  await intake.create(question, 'question', requester);
  assert.doesNotMatch(store.events.at(-1)?.detail ?? '', /始められません/);
  await intake.create({ ...change, mode: 'plan' }, 'plan', requester);
  assert.match(store.events.at(-1)?.detail ?? '', /提案は作れますが.*実装を始められません/);
  // The checks of an environment start no CLI.
  await intake.create({ project: 'sacty', title: '環境の確認', mode: 'prepare' }, 'prepare', requester);
  assert.equal(store.records.size, 3);
});

test('a request without the guidance of a layer is accepted, and its history tells so', async () => {
  const { deps, projects, store, tasks } = createWorld();
  const message = '読み取れる規約がこの場所にありません';
  const bare: Projects = {
    ...projects,
    async resolve(...request) {
      const resolved = await projects.resolve(...request);
      if (resolved.fault !== undefined) return resolved;
      const { pack: files, snapshot } = resolved.guidance;
      const without: ContextSnapshot = {
        ...snapshot,
        versions: [{ name: url, origin: 'git', url, ref: 'refs/heads/main', commit, digest: 'layer' }],
        record: { format: 'sacty-v1', reader: 1, items: [], warnings: [{ source: url, message }] },
      };
      return { ...resolved, guidance: { snapshot: without, pack: files } };
    },
  };
  const task = await createIntake({ ...deps, projects: bare }).create(question, 'key', requester);
  assert.ok(store.events.at(-1)?.detail.endsWith(`。${url}: ${message}`));
  assert.deepEqual((await tasks.pinned(task)).context_record?.warnings, [{ source: url, message }]);
});

test('a request outside of what is permitted now is refused and not stored', async () => {
  const cases: Record<string, [NewInput, RegExp, ((world: World) => void)?]> = {
    context: [{ ...change, context: 'base' }, /規約の指定/],
    'an excluded environment': [
      { ...change, environment: 'java' },
      /java は使えません（未登録）。この環境が必要なら、.*運用者に依頼.*この環境を指定.*ほかの候補（web）/,
    ],
    'an environment that the target does not list': [
      { ...change, environment: 'python' },
      /python は、この対象では許可されて.*運用者に依頼.*repositories\.yaml.*この環境を指定.*ほかの候補（web）/,
    ],
    'an environment for a question': [{ ...question, environment: 'web' }, /相談と調査では指定を外し/],
    'other paths': [{ ...change, allowed_paths: ['docs'] }, /許可/],
    'a backend without a shared environment': [{ ...change, backend: 'separate' }, /workspace: task/],
    'inherited guidance': [change, /git_access/, ({ denied }) => denied.add(parent)],
    'unknown permissions': [change, /git_access/, ({ settings }) => delete settings.git],
    'no login of an agent': [change, /providers/, ({ config }) => (config.agents = {})],
    'code that is only public': [change, /git_access/, ({ unlisted }) => unlisted.add(shop)],
    'a faulty registration': [
      change,
      /定義を取得/,
      ({ config, git }) => {
        // The project of the same name in the settings must not take its place.
        config.projects = { sacty: { ...notes, source: 'github', github: 'example/shop' } };
        config.registrations = {};
        config.registration_faults = { sacty: { code: 'invalid', message: '' } };
        git.reachable = false;
      },
    ],
  };
  for (const [name, [input, message, adjust]] of Object.entries(cases)) {
    const world = createWorld();
    adjust?.(world);
    await assert.rejects(world.intake.create(input, 'key', requester), { message }, name);
    assert.equal(world.store.records.size, 0, name);
  }
});
