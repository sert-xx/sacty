import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, Material, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import { StoreError } from '@sacty/contracts/store';
import type {
  CheckRecord,
  ContextSnapshot,
  Creator,
  Feedback,
  Issue,
  LearnRequest,
  NewInput,
  Task,
  Verification,
  Version,
} from '@sacty/contracts/task';
import { allowed, chooseEnvironment } from '@sacty/domain/project';
import { failureFingerprint } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { fixedContext } from '../src/fixed-context.js';
import { createIntake } from '../src/intake.js';
import { addTrial, loadArtifact } from '../src/outputs.js';
import type { ContextSelection } from '../src/ports.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings, requester } from './support.js';

type Dependencies = Parameters<typeof createIntake>[0];

const colleague: Creator = { ...requester, id: 'user-2', name: '同僚' };
const author: Creator = { id: '7', name: 'issue-author', source: 'github' };
const criteria = ['在庫がなければ 0 を表示する'];
const question: NewInput = { project: 'stock', title: '在庫の数え方を知りたい' };
const change: NewInput = { project: 'tools', title: '在庫を表示する', mode: 'quick', criteria };

const local: Project = {
  path: '/synthetic/stock',
  branch: 'main',
  checks: [['npm', 'test']],
  max_files: 0,
  max_lines: 0,
};
const registered: Config = {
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
  projects: {
    stock: {
      ...local,
      github: 'example/stock',
      pages: {
        guide: {
          provider: 'confluence',
          title: 'ご利用案内',
          parent: '42',
          site: 'https://example.atlassian.net',
          space: '7',
          email: 'writer@example.org',
          secret: 'env:SYNTHETIC_TOKEN',
          mock_url: '',
        },
      },
    },
    alias: { ...local, github: 'Example/Stock' },
    remote: { ...local, source: 'github', path: '', github: 'example/remote', backends: ['shared'] },
    tools: { ...local, environments: ['go', 'web', 'light'] },
    papers: { ...local, source: 'notes', path: '', branch: '', checks: [] },
  },
  contexts: { base: {}, team: {} },
  environments: {
    go: { image: 'go:1', requires: ['go.mod'] },
    web: { image: 'web:1', requires: ['package.json'], checks: [['npm', 'run', 'lint']] },
    light: { image: 'light:1', context: 'team' },
  },
  providers: { claude: { auth: { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' } } },
  agents: {
    lead: { provider: 'claude', model: 'lead-model' },
    author: { provider: 'claude', model: 'author-model' },
    reviewer: { provider: 'claude', model: 'reviewer-model' },
  },
  backends: {
    local: { kind: 'docker', image: 'worker:1' },
    shared: { kind: 'manager', image: 'worker:1', workspace: 'task', socket: '/synthetic/manager.sock' },
  },
};

function createWorld() {
  const store = memoryStore();
  const tasks = openTasks(store);
  const config = structuredClone(registered);
  const repository = { commit: 'a'.repeat(40), files: ['package.json', 'src/stock.ts'] };
  const rules: Record<string, Partial<Material>> = {};
  const issue: Issue = {
    title: '在庫の表示',
    body: '## 受け入れ条件\n- [ ] 在庫がなければ 0 を表示する',
    url: 'https://github.com/example/stock/issues/3',
    author,
  };
  /** What was read outside the process, in order. */
  const reads: string[] = [];
  const loads: (ContextSelection & { names: string[] })[] = [];
  const unused = (): never => assert.fail('受付では使わない操作です');

  const deps: Dependencies = {
    tasks,
    settings: async () => ({ config: structuredClone(config), revision: 5 }),
    sources: {
      async resolve() {
        reads.push('resolve');
        return repository.commit;
      },
      async capture(_project, commit) {
        reads.push('capture');
        return {
          commit,
          files: { 'src/stock.ts': { data: 'MA==' } },
          excluded: 1,
          reserved_dirs: { keys: true },
        };
      },
      async survey({ environments: names = [] }, commit, environments = {}) {
        reads.push('survey');
        const missing = (files: readonly string[]): string[] =>
          files.filter((file) => !repository.files.includes(file));
        const unmet = names
          .map((name): [string, string[]] => [name, missing(environments[name].requires ?? [])])
          .filter(([, files]) => files.length > 0);
        const candidates = names.filter((name) => !unmet.some(([other]) => other === name));
        const report = { commit, files: 2, bytes: 1, tests: 0, candidates, missing: Object.fromEntries(unmet) };
        return { report, missing };
      },
    },
    contexts: {
      async load(_config, names, selection) {
        loads.push({ ...selection, names: [...names] });
        const snapshots = names.map((name): [string, ContextSnapshot] => {
          const text = `${name} の規約`;
          const implement: Material = { rules: [{ source: name, text }], skills: {}, ...rules[name] };
          return [name, { stages: { implement }, versions: [], digest: digest({ implement }) }];
        });
        return Object.fromEntries(snapshots);
      },
      layers: unused,
      files: unused,
      edit: unused,
      propose: unused,
    },
    github: {
      async issue(repository, number) {
        reads.push(`issue ${repository} ${number}`);
        return { ...issue };
      },
      publish: unused,
    },
  };
  return { store, tasks, config, repository, rules, issue, reads, loads, deps, intake: createIntake(deps) };
}

type World = ReturnType<typeof createWorld>;

/** Whatever was fixed at intake has to pass the checks that every later step makes. */
async function confirmFixed({ tasks, deps }: World, task: Task): Promise<void> {
  const { pinned } = await fixedContext(tasks, task);
  assert.equal(allowed(task, pinned, await deps.settings()), true);
  assert.equal(digest(await tasks.read(task, 'base', task.source_digest)), task.source_digest);
}

function assertNothingStored({ store }: World): void {
  assert.deepEqual([store.records.size, store.contents.size, store.events.length], [0, 0, 0]);
}

test('an accepted request is fixed with its creator, version, rules and settings', async () => {
  const world = createWorld();
  const { intake, tasks, store, repository } = world;
  const connection = { ...requester, token: 'synthetic-session' };
  const task = await intake.create({ ...question, request: ' 棚卸しの後が分からない ' }, 'key', connection);

  assert.deepEqual(task.created_by, requester);
  assert.equal(task.issue_author, undefined);
  assert.deepEqual(task.input, {
    project: 'stock',
    title: '在庫の数え方を知りたい',
    request: '棚卸しの後が分からない',
    mode: 'ask',
    context: 'base',
    backend: 'local',
    lenses: ['acceptance', 'scope', 'maintenance'],
  });
  assert.deepEqual(
    [task.state, task.stage, task.revision, task.settings_revision, task.max_reworks, task.demo],
    ['queued', 'respond', 1, 5, 2, false],
  );
  assert.deepEqual([task.base, task.excluded], [repository.commit, 1]);
  assert.deepEqual(world.loads, [{ project: 'stock', commit: repository.commit, names: ['base'] }]);
  assert.deepEqual(task.agent_names, {
    plan: 'lead',
    implement: 'author',
    review: 'reviewer',
    observe: 'reviewer',
    decide: 'lead',
    respond: 'lead',
  });

  await confirmFixed(world, task);
  const pinned = await tasks.pinned(task);
  assert.deepEqual(pinned.reserved_dirs, { keys: true });
  assert.equal(pinned.roles.implement?.agent.model, 'author-model');
  assert.equal(pinned.timeout, 600);
  assert.deepEqual(
    store.events.map(({ kind }) => kind),
    ['created'],
  );

  const contents = [...store.contents.values()].map((data) => new TextDecoder().decode(data)).join('\n');
  // The reference of an agent proves that the text of the settings is really searched.
  assert.match(contents, /SYNTHETIC_KEY/);
  const secrets = /SYNTHETIC_TOKEN|writer@|synthetic-session/;
  assert.doesNotMatch(contents, secrets);
  assert.doesNotMatch(JSON.stringify([...store.records]), secrets);
  assert.doesNotMatch(JSON.stringify(task), /SYNTHETIC_KEY|\/synthetic/);
});

test('later settings do not change what a repeated request returns', async () => {
  const world = createWorld();
  const { intake, config, repository, store } = world;
  const first = await intake.create(question, 'key', requester);
  config.defaults.context = 'team';
  delete config.projects.stock;
  repository.commit = 'b'.repeat(40);

  assert.deepEqual(await intake.create({ ...question, criteria: [] }, 'key', requester), first);
  const renamed = await intake.create(question, 'key', { ...requester, name: '改名後' });
  assert.equal(renamed.created_by?.name, '依頼者');
  await assert.rejects(intake.create({ ...question, title: '別の質問' }, 'key', requester), {
    code: 'conflict',
  });
  assert.equal(store.records.size, 1);
});

test('the same key from another person is another request', async () => {
  const { intake } = createWorld();
  const mine = await intake.create(question, 'key', requester);
  const theirs = await intake.create(question, 'key', colleague);
  const elsewhere = await intake.create(question, 'key', { ...requester, source: 'local' });
  assert.equal(new Set([mine.id, theirs.id, elsewhere.id]).size, 3);
  assert.deepEqual(theirs.created_by, colleague);
});

test('simultaneous attempts store one task', async () => {
  const { intake, store } = createWorld();
  const [first, second] = await Promise.all([
    intake.create(question, 'key', requester),
    intake.create(question, 'key', requester),
  ]);
  assert.equal(first.id, second.id);
  assert.equal(store.records.size, 1);
  assert.equal(store.events.length, 1);
});

test('nobody can state the creator or an unclear key', async () => {
  const world = createWorld();
  const forged = { ...question, created_by: colleague };
  await assert.rejects(world.intake.create(forged, 'key', requester), { code: 'invalid' });
  for (const key of ['', ' key', 'key\n', 'k'.repeat(161)]) {
    await assert.rejects(world.intake.create(question, key, requester), {
      code: 'invalid',
      message: /依頼キー/,
    });
  }
  await assert.rejects(world.intake.create(question, 'key', { ...requester, id: '' }), { message: /依頼者/ });
  assertNothingStored(world);
});

test('an issue keeps its author and the first person who handed it in', async () => {
  const world = createWorld();
  const { intake, issue, reads, store } = world;
  const input: NewInput = { project: 'stock', issue: 3 };
  const task = await intake.create(input, 'key', requester);
  assert.deepEqual([task.created_by, task.issue_author], [requester, author]);
  assert.equal(task.issue_url, issue.url);
  assert.deepEqual([task.input.title, task.input.criteria], [issue.title, criteria]);
  // Clear criteria state what is wanted. They do not permit an implementation.
  assert.deepEqual([task.input.mode, task.stage], ['ask', 'respond']);

  issue.title = '変更後の題名';
  assert.deepEqual(await intake.create({ ...input, mode: 'quick' }, 'another', colleague), task);
  assert.deepEqual(
    reads.filter((read) => read.startsWith('issue')),
    ['issue example/stock 3'],
  );
  assert.equal(store.records.size, 1);
});

test('an issue is never handed to another project or silently given other sources', async () => {
  const { intake } = createWorld();
  await intake.create({ project: 'stock', issue: 3 }, 'key', requester);
  const other = [
    { project: 'alias', issue: 3 },
    { project: 'stock', issue: 3, from: [`${'e'.repeat(32)}@1`] },
  ];
  for (const input of other) {
    await assert.rejects(intake.create(input, 'key', requester), { code: 'conflict', message: /Issue/ });
  }
});

test('an unusable issue is refused with a reason', async () => {
  const world = createWorld();
  world.issue.title = '長'.repeat(181);
  await assert.rejects(world.intake.create({ project: 'stock', issue: 3 }, 'key', requester), {
    code: 'invalid',
    message: /180文字/,
  });
  await assert.rejects(world.intake.create({ project: 'tools', issue: 3 }, 'key', requester), {
    code: 'scope',
    message: /GitHub 連携/,
  });
  assertNothingStored(world);
});

test('a request selects only what the project permits', async () => {
  const world = createWorld();
  world.config.projects.stock.backends = ['local'];
  world.config.projects.stock.contexts = ['base'];
  world.config.projects.stock.allowed_paths = ['src'];
  const refused: Partial<NewInput>[] = [
    { project: 'unknown' },
    { project: 'constructor' },
    { backend: 'shared' },
    { backend: 'constructor' },
    { context: 'team' },
    { environment: 'web' },
    { allowed_paths: ['docs'] },
  ];
  for (const choice of refused) {
    await assert.rejects(world.intake.create({ ...question, ...choice }, 'key', requester), { code: 'scope' });
  }
  const workflow = { ...change, allowed_paths: ['.github/workflows/release.yml'] };
  await assert.rejects(world.intake.create(workflow, 'key', requester), { code: 'scope' });
  assertNothingStored(world);

  world.config.defaults.context = 'team';
  const narrowed = await world.intake.create({ ...question, allowed_paths: ['src/stock.ts'] }, 'a', requester);
  assert.deepEqual([narrowed.input.allowed_paths, narrowed.input.context], [['src/stock.ts'], 'base']);
  const whole = await world.intake.create(question, 'b', requester);
  assert.deepEqual(whole.input.allowed_paths, ['src']);
});

test('a failure on the way leaves nothing behind', async () => {
  const failing = async (): Promise<never> => {
    throw new Error('取得先に接続できません');
  };
  const failures: ((deps: Dependencies) => void)[] = [
    (deps) => (deps.settings = failing),
    (deps) => (deps.github.issue = failing),
    (deps) => (deps.sources.resolve = failing),
    (deps) => (deps.contexts.load = failing),
    (deps) => (deps.sources.capture = failing),
  ];
  for (const fail of failures) {
    const world = createWorld();
    fail(world.deps);
    await assert.rejects(world.intake.create({ project: 'stock', issue: 3 }, 'key', requester), {
      code: 'external',
      message: '取得先に接続できません',
    });
    assertNothingStored(world);
  }

  const world = createWorld();
  const caller = new AbortController();
  const { capture } = world.deps.sources;
  world.deps.sources.capture = async (...request) => {
    caller.abort();
    return capture(...request);
  };
  await assert.rejects(world.intake.create(question, 'key', requester, caller.signal), { name: 'AbortError' });
  assertNothingStored(world);
});

test('an unreachable store does not look like a new request', async () => {
  const world = createWorld();
  const byKey = async (): Promise<never> => {
    throw new StoreError('database');
  };
  const intake = createIntake({ ...world.deps, tasks: openTasks({ ...world.store, byKey }) });
  await assert.rejects(intake.create(question, 'key', requester), { code: 'database' });
  assertNothingStored(world);
});

test('the orchestrator chooses among fixed environments and rules', async () => {
  const world = createWorld();
  const { intake, tasks, config, repository, loads } = world;
  const task = await intake.create(change, 'key', requester);
  assert.equal(task.stage, 'choose');
  assert.equal(task.agent_names.choose, 'lead');
  assert.deepEqual(loads, [{ project: 'tools', commit: repository.commit, names: ['base', 'team'] }]);
  assert.deepEqual(task.environment?.survey.candidates, ['web', 'light']);
  assert.deepEqual(task.environment?.survey.missing, { go: ['go.mod'] });
  await confirmFixed(world, task);

  const pinned = await tasks.pinned(task);
  // Nothing runs in an environment that has not been chosen.
  assert.deepEqual([pinned.backend.image, task.environment?.image], ['worker:1', 'worker:1']);
  assert.equal(pinned.selection?.then, 'implement');

  config.environments = {};
  world.rules.team = { rules: [{ source: 'team', text: '受付後の規約' }] };
  const chosen = chooseEnvironment(pinned, 'light');
  assert.equal(chosen?.pinned.backend.image, 'light:1');
  assert.equal(chosen?.pinned.context.implement?.rules[0].text, 'team の規約');
  assert.deepEqual(chooseEnvironment(pinned, 'web')?.pinned.project.checks, [
    ['npm', 'test'],
    ['npm', 'run', 'lint'],
  ]);
  assert.equal(chooseEnvironment(pinned, 'go'), undefined);
});

test('a stated or only environment needs no choice', async () => {
  const stated = createWorld();
  const web = await stated.intake.create({ ...change, environment: 'web' }, 'key', requester);
  assert.deepEqual([web.stage, web.input.environment, web.input.context], ['implement', 'web', 'base']);
  assert.deepEqual([web.environment?.image, web.environment?.reason], ['web:1', '依頼時の指定']);
  assert.equal(web.environment?.checking, undefined);
  const { project, selection } = await stated.tasks.pinned(web);
  assert.equal(selection, undefined);
  assert.equal(project.checks.length, 2);
  await confirmFixed(stated, web);

  // A rule can narrow an environment, but not add one.
  const narrowed = createWorld();
  narrowed.rules.team = { profiles: { light: { requires: ['light.json'] } } };
  const only = await narrowed.intake.create(change, 'key', requester);
  assert.deepEqual([only.stage, only.input.environment], ['implement', 'web']);
  assert.deepEqual(only.environment?.survey.missing?.light, ['light.json']);

  // Without an orchestrator, the order of the project decides.
  const plain = createWorld();
  delete plain.config.defaults.orchestrator;
  const first = await plain.intake.create(change, 'key', requester);
  assert.deepEqual([first.stage, first.input.environment], ['implement', 'web']);
  assert.deepEqual(first.input.lenses, ['acceptance']);
  assert.deepEqual(first.agent_names, { plan: 'lead', implement: 'author', review: 'reviewer' });
});

test('an unsuitable environment is explained instead of replaced', async () => {
  const world = createWorld();
  const attempt = (choice: Partial<NewInput>): Promise<Task> =>
    world.intake.create({ ...change, ...choice }, 'key', requester);
  await assert.rejects(attempt({ environment: 'go' }), { code: 'scope', message: /go（go\.mod）$/ });
  await assert.rejects(attempt({ environment: 'web', backend: 'shared' }), {
    code: 'scope',
    message: /@sha256/,
  });

  world.rules.base = { references: { environments: ['web'] } };
  await assert.rejects(world.intake.create(question, 'key', requester), { code: 'scope', message: /作業環境/ });
  assertNothingStored(world);
});

test('a preparation checks the unchanged base without another request', async () => {
  const world = createWorld();
  const input: NewInput = { project: 'tools', title: '環境の確認', mode: 'prepare' };
  const task = await world.intake.create(input, 'key', requester);
  assert.deepEqual(
    [task.stage, task.environment?.checking, task.environment?.image],
    ['verify', true, 'web:1'],
  );
  await confirmFixed(world, task);

  for (const extra of [{ request: '修正もする' }, { criteria }, { project: 'stock' }]) {
    await assert.rejects(world.intake.create({ ...input, ...extra }, 'other', requester), { code: 'invalid' });
  }
});

test('the runtime fetches the files of a GitHub project', async () => {
  const world = createWorld();
  const task = await world.intake.create({ ...question, project: 'remote' }, 'key', requester);
  assert.deepEqual(world.reads, ['resolve']);
  assert.deepEqual([task.remote_source, task.github, task.excluded], [true, 'example/remote', 0]);
  assert.deepEqual(await world.tasks.read(task, 'base', task.source_digest), {});
  await confirmFixed(world, task);

  assert.ok(world.config.backends);
  delete world.config.backends.shared.workspace;
  await assert.rejects(world.intake.create({ ...question, project: 'remote' }, 'other', requester), {
    code: 'scope',
  });
});

test('a project of documents is answered without a repository', async () => {
  const world = createWorld();
  const papers: NewInput = { ...question, project: 'papers' };
  const task = await world.intake.create(papers, 'key', requester);
  assert.deepEqual(world.reads, []);
  assert.equal(world.loads[0].commit, undefined);
  assert.deepEqual([task.notes_only, task.stage], [true, 'respond']);
  await confirmFixed(world, task);
  const other = await world.intake.create({ ...papers, title: '別の質問' }, 'other', requester);
  assert.notEqual(other.base, task.base);

  const refused: Partial<NewInput>[] = [{ mode: 'quick', criteria }, { allowed_paths: ['src'] }];
  for (const choice of refused) {
    await assert.rejects(world.intake.create({ ...papers, ...choice }, 'third', requester), {
      code: 'invalid',
    });
  }
});

test('a question needs an orchestrator', async () => {
  const { intake, config } = createWorld();
  delete config.defaults.orchestrator;
  await assert.rejects(intake.create({ ...question, mode: 'ask' }, 'key', requester), {
    code: 'invalid',
    message: /統括/,
  });
  assert.equal((await intake.create(question, 'key', requester)).stage, 'plan');
});

test('an inspection runs registered checks or reports that there are none', async () => {
  const world = createWorld();
  const { intake, tasks, config } = world;
  const input: NewInput = { ...question, mode: 'inspect' };
  const none = await intake.create(input, 'none', requester);
  assert.deepEqual([none.state, none.outputs?.length], ['delivered', 1]);
  const ref = none.outputs?.[0].ref ?? '';
  const { inspection } = await loadArtifact({ tasks }, 'stock', ref);
  assert.deepEqual(inspection?.items, []);
  assert.match(inspection?.summary ?? '', /未実施/);

  // Nothing was inspected, so nothing can show that a change resolves it.
  const repair: NewInput = { ...question, from: [ref] };
  await assert.rejects(intake.create({ ...repair, mode: 'quick', criteria }, 'repair', requester), {
    code: 'scope',
    message: /点検/,
  });
  assert.deepEqual((await intake.create(repair, 'question', requester)).input.from, [ref]);

  config.projects.stock.inspections = [{ check: 1, title: '依存', scope: '依存定義', impact: '古い版が残る' }];
  const task = await intake.create(input, 'registered', requester);
  assert.deepEqual([task.state, task.stage, task.inspecting], ['queued', 'verify', true]);
  assert.equal(task.outputs, undefined);
});

test('a survey explains the environments and stores nothing', async () => {
  const world = createWorld();
  const survey = await world.intake.survey('tools');
  assert.deepEqual([survey.commit, survey.backend], [world.repository.commit, 'local']);
  assert.deepEqual([survey.candidates, survey.missing], [['web', 'light'], { go: ['go.mod'] }]);
  assert.deepEqual((await world.intake.survey('stock')).candidates, []);
  for (const project of ['papers', 'unknown']) {
    await assert.rejects(world.intake.survey(project), { code: 'scope' });
  }
  assertNothingStored(world);
});

const failedCheck: Check = {
  command: ['npm', 'test'],
  exit: 1,
  output: 'building\n--- FAIL: 在庫の表示\n   共有しない詳細\n',
  truncated: false,
  duration_ms: 1,
};

/** A task of the first project that ended with a failed check. */
async function finishTrial({ tasks, config }: World): Promise<Task> {
  const version: Version = { delta: { 'src/stock.ts': { data: 'MQ==' } }, patch: '+1\n' };
  const record: CheckRecord = { digest: digest(version), checks: [failedCheck] };
  const run: Verification = {
    id: 'verify-1',
    record_digest: digest(record),
    revision: 1,
    candidate_id: 'implement-1',
    digest: record.digest,
    count: 1,
    failed: 1,
    diagnostic: failureFingerprint(failedCheck),
  };
  const pinned = { ...pinnedSettings(60), project: { ...config.projects.stock, pages: undefined } };
  const candidate = {
    id: run.candidate_id,
    digest: run.digest,
    paths: ['src/stock.ts'],
    added: 1,
    deleted: 0,
    summary: '',
  };
  const draft = newTask({
    id: 'f'.repeat(32),
    state: 'blocked',
    stage: 'verify',
    pin_digest: digest(pinned),
    candidate,
    checks: [failedCheck],
    verifications: [run],
  });
  const task = { ...draft, revision: 0, created: 0, updated: 0 };
  const checks = evidence('checks/verify-1', record);
  const outcome = { status: 'check_failed', decision: '検証に失敗しました', required: 1 } as const;
  const trial = await addTrial({ tasks }, task, pinned, outcome, checks);
  const objects = [evidence('pin', pinned), evidence('version/implement-1', version), checks, trial];
  const event = { kind: 'check_failed', detail: '' };
  return (await tasks.create({ key: 'earlier', input_hash: 'earlier' }, task, { event, objects })).task;
}

/** A person changes the earlier task after it has ended. */
async function revise({ tasks }: World, id: string, edit: (task: Task) => void): Promise<Task> {
  const stored = await tasks.get(id);
  const next = structuredClone(stored.task);
  edit(next);
  const objects = (next.feedback ?? []).map((note) => evidence(`feedback/${note.revision}`, note));
  return (await tasks.save(stored, next, { event: { kind: 'changed', detail: '' }, objects })).task;
}

test('a request can rely only on results that may still be used', async () => {
  const world = createWorld();
  const { id, outputs = [] } = await finishTrial(world);
  const from = outputs.map(({ ref }) => ref);
  const ask = (choice: Partial<NewInput>): Promise<Task> =>
    world.intake.create({ ...question, from, ...choice }, 'key', requester);

  await assert.rejects(ask({ from: [`${id}@9`] }), { code: 'reference' });
  await assert.rejects(ask({ project: 'tools' }), { code: 'reference' });
  await revise(world, id, (task) => {
    for (const output of task.outputs ?? []) output.withdrawn = true;
  });
  await assert.rejects(ask({}), { code: 'sharing' });
  assert.equal(world.store.records.size, 1);

  await revise(world, id, (task) => {
    for (const output of task.outputs ?? []) delete output.withdrawn;
  });
  const planned = await ask({ mode: 'plan' });
  // The orchestrator plans from earlier results, because it checks the quotes.
  assert.deepEqual([planned.input.from, planned.input.mode, planned.stage], [from, 'plan', 'respond']);
});

test('a lesson quotes one record and belongs to the person who asked for it', async () => {
  const world = createWorld();
  const source = await finishTrial(world);
  const request: LearnRequest = { revision: 1, ref: 'check-1-1', note: '別の画面でも確認したい' };
  const task = await world.intake.learn(source.id, request, 'key', colleague);

  assert.deepEqual(task.created_by, colleague);
  assert.deepEqual([task.stage, task.input.mode, task.study?.ref], ['respond', 'research', 'check-1-1']);
  assert.deepEqual(task.input.from, [`${source.id}@1`]);
  const [quote, ...rest] = task.input.request.split('\n');
  assert.equal(quote, '--- FAIL: 在庫の表示');
  assert.match(rest.join('\n'), /記録 check-1-1[^]*当時の条件 1\u3000在庫がなければ[^]*後日報告[^]*別の画面/);
  assert.doesNotMatch(task.input.request, /共有しない詳細|現在の条件/);
  await confirmFixed(world, task);
  assert.deepEqual((await world.tasks.get(source.id)).task, source);

  // The answer to the first attempt may have been lost, even if the source has changed since.
  await revise(world, source.id, () => undefined);
  assert.deepEqual(await world.intake.learn(source.id, request, 'key', colleague), task);
  await assert.rejects(world.intake.learn(source.id, request, 'another', colleague), { code: 'conflict' });
  const other = { ...request, note: '別の補足' };
  await assert.rejects(world.intake.learn(source.id, other, 'key', colleague), { code: 'conflict' });
  assert.equal(world.store.records.size, 2);
});

test('a lesson needs a usable record and an orchestrator', async () => {
  const world = createWorld();
  const source = await finishTrial(world);
  const learn = (ref: string, revision = 1): Promise<Task> =>
    world.intake.learn(source.id, { revision, ref }, 'key', requester);
  await assert.rejects(learn('request'), { code: 'invalid', message: /失敗または総合判断/ });
  await assert.rejects(learn('check-1-2'), { code: 'not_found' });

  delete world.config.defaults.orchestrator;
  await assert.rejects(learn('check-1-1'), { code: 'invalid', message: /統括/ });
  world.config.defaults.orchestrator = 'lead';

  const note: Feedback = { revision: 2, ref: 'check-1-1', mode: 'withdraw', reason: '前提が違う' };
  await revise(world, source.id, (task) => (task.feedback = [note]));
  await assert.rejects(learn('check-1-1', 2), { code: 'invalid' });
  assert.equal(world.store.records.size, 1);
});
