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
  Survey,
  Task,
  Verification,
  Version,
} from '@sacty/contracts/task';
import { serviceChoices } from '@sacty/domain/services';
import { allowed, chooseEnvironment } from '@sacty/domain/project';
import { failureFingerprint } from '@sacty/domain/verification';

import { evidence } from '../src/evidence.js';
import { fixedContext } from '../src/fixed-context.js';
import { createIntake } from '../src/intake.js';
import { addTrial, loadArtifact } from '../src/outputs.js';
import type { ContextSelection } from '../src/ports.js';
import { identifyDirect } from '../src/projects.js';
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
    gather: { provider: 'claude', model: 'gather-model' },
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
  /** What the survey reports besides the environments. */
  const facts: Partial<Survey> = {};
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
    store: {
      async objectOwner(name) {
        const key = [...store.contents.keys()].find((stored) => stored.endsWith(`/${name}`));
        if (key === undefined) throw new StoreError('not_found');
        return key.split('/', 1)[0];
      },
    },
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
        const report = {
          commit,
          files: 2,
          bytes: 1,
          tests: 0,
          ...facts,
          candidates,
          missing: Object.fromEntries(unmet),
        };
        return {
          report,
          requirements: { required: [], likely: [], open: [] },
          missing,
          async describePlaces(paths) {
            reads.push(`describe ${paths.join(' ')}`);
            return { notes: { [paths[0]]: [{ text: '在庫を数える画面', source: 'README.md' }] } };
          },
        };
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
  const intake = createIntake(deps);
  return { store, tasks, config, repository, rules, facts, issue, reads, loads, deps, intake };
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

test('an explicit plan with external references starts with a read-only consultation', async () => {
  const { intake, config } = createWorld();
  config.services = { wiki: { url: 'https://example.test/wiki', projects: ['stock'], route: 'disabled' } };
  const [{ name, binding }] = serviceChoices(config);
  const services = [{ name, binding, write: false }];
  const task = await intake.create(
    { ...question, mode: 'plan', request: '倉庫の案内を参照して提案して', services },
    'linked',
    requester,
  );
  assert.equal(task.stage, 'respond');
  assert.deepEqual(task.service_work, { grants: services });
});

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
  // Unlike an earlier task, a new one records every attempt from the start.
  assert.deepEqual(task.attempts, []);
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

test('a repository that the operator states is enough for an approval on GitHub', async () => {
  const world = createWorld();
  const { config, intake, store } = world;
  const { github, ...unconnected } = config.projects.stock;
  config.projects.stock = unconnected;
  const input: NewInput = { ...question, mode: 'quick', criteria };
  const before = await intake.create(input, 'before', requester);
  assert.deepEqual([before.github, 'pr_first' in before], [undefined, false]);
  assert.doesNotMatch(store.events.at(-1)?.detail ?? '', /ドラフト PR/);

  config.projects.stock = { ...unconnected, github };
  const first = await intake.create(input, 'first', requester);
  assert.deepEqual([first.github, first.pr_first], ['example/stock', true]);
  assert.match(store.events.at(-1)?.detail ?? '', /example\/stock へドラフト PR.*GitHub でのマージ/);
  await confirmFixed(world, first);
  const fetched = await intake.create({ ...input, project: 'remote' }, 'fetched', requester);
  assert.deepEqual([fetched.github, fetched.pr_first], ['example/remote', true]);

  // Neither another connection nor a repetition changes what was accepted.
  assert.deepEqual(await intake.create(input, 'before', requester), before);
  config.projects.stock = unconnected;
  assert.deepEqual(await intake.create(input, 'first', requester), first);
});

test('work that changes no code and the examples of a demo are never published by themselves', async () => {
  const drafted = async (input: NewInput, adjust?: (config: Config) => void): Promise<boolean> => {
    const { config, intake } = createWorld();
    config.projects.tools.github = 'example/tools';
    config.projects.papers.github = 'example/papers';
    adjust?.(config);
    return 'pr_first' in (await intake.create(input, 'key', requester));
  };
  const others: NewInput[] = [
    { project: 'tools', title: '環境の確認', mode: 'prepare' },
    { ...question, mode: 'inspect' },
    { ...question, project: 'papers' },
  ];
  for (const input of others) {
    assert.equal(await drafted(input), false, JSON.stringify(input));
  }

  const simulate = (name: string) => (config: Config) => {
    config.environments = { ...config.environments, [name]: { image: 'sacty-v2-demo:1' } };
  };
  assert.equal(await drafted(change), true);
  // An agent could still choose the simulated one, and nothing changes the method after that.
  assert.equal(await drafted(change, simulate('light')), false);
  assert.equal(await drafted({ ...change, environment: 'web' }, simulate('light')), true);
  assert.equal(await drafted({ ...change, environment: 'web' }, simulate('web')), false);

  // The project qualifies because of the real backend, but the request has selected the other one.
  const stock: NewInput = { ...change, project: 'stock' };
  const mixed = (config: Config) => {
    config.backends = { ...config.backends, trial: { kind: 'docker', image: 'sacty-v2-demo:1' } };
  };
  assert.equal(await drafted({ ...stock, backend: 'local' }, mixed), true);
  assert.equal(await drafted({ ...stock, backend: 'trial' }, mixed), false);
});

test('a request cannot select how its change is approved', async () => {
  const world = createWorld();
  for (const field of [{ pr_first: true }, { github: 'example/other' }]) {
    const forged: NewInput = Object.assign({}, change, field);
    await assert.rejects(world.intake.create(forged, 'key', requester), { code: 'invalid' });
  }
  assertNothingStored(world);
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

test('a request without a preview only accepts the recipients that were shown with it', async () => {
  const { intake, config, store } = createWorld();
  const claude = { provider: 'claude', auth: 'api-key' } as const;
  const codex = { provider: 'codex', auth: 'subscription' } as const;
  const shown: NewInput = { ...question, recipients: [claude] };
  const first = await intake.create(shown, 'key', requester);
  assert.equal('recipients' in first.input, false);

  const joined = { provider: 'codex' } as const;
  config.providers.codex = { auth: { mode: 'subscription' } };
  config.alternates = { lead: joined, author: joined, reviewer: joined, gather: joined };
  const outdated = { code: 'conflict', message: /AI の送信先が、確認した後に更新されました/ };
  const issue: NewInput = { project: 'stock', issue: 3 };
  // Neither fewer, nor none, nor another order or kind of login is what a new request would use.
  const others: NewInput['recipients'][] = [
    [claude],
    [],
    [codex, claude],
    [{ ...claude, auth: 'bedrock' }, codex],
  ];
  for (const recipients of others) {
    await assert.rejects(intake.create({ ...question, recipients }, 'other', requester), outdated);
    await assert.rejects(intake.create({ ...issue, recipients }, 'issue', requester), outdated);
  }
  assert.equal(store.records.size, 1);

  // The answer to the first attempt may have been lost. What people see by now makes no second task.
  assert.deepEqual(await intake.create(shown, 'key', requester), first);
  const both = [claude, codex];
  assert.deepEqual(await intake.create({ ...question, recipients: both }, 'key', requester), first);

  const second = await intake.create({ ...question, recipients: both }, 'other', requester);
  assert.notEqual(second.id, first.id);
  // A client that shows nobody, like a command without a preview, has nothing to compare.
  assert.notEqual((await intake.create(question, 'third', requester)).id, second.id);
});

/** The refusal of a request whose project is not the one that was shown with it. */
const outdatedProject = { code: 'conflict', message: /PR の作成先が、確認した後に更新されました/ };

test('a confirmed project is only accepted while it reads, limits and publishes the same', async () => {
  const { config, intake, store } = createWorld();
  const { stock } = config.projects;
  const confirmed: NewInput = { ...question, preview: identifyDirect(config, 'stock', stock) };
  const first = await intake.create(confirmed, 'key', requester);
  assert.equal('preview' in first.input, false);

  config.backends = { ...config.backends, trial: { kind: 'docker', image: 'sacty-v2-demo:1' } };
  const changes: Partial<Project>[] = [
    { source: 'github', path: '', backends: ['shared'] },
    { source: 'notes', path: '', branch: '', checks: [] },
    { branch: 'next' },
    { github: 'example/other' },
    { github: undefined },
    { source_paths: ['src'] },
    { allowed_paths: ['src'] },
    { max_files: 3 },
    { max_lines: 90 },
    // Only the demo is left, so no draft would follow by itself.
    { backends: ['trial'] },
  ];
  for (const changed of changes) {
    config.projects.stock = { ...stock, ...changed };
    const label = JSON.stringify(changed);
    await assert.rejects(intake.create(confirmed, 'other', requester), outdatedProject, label);
    // The answer to the first attempt may have been lost.
    assert.deepEqual(await intake.create(confirmed, 'key', requester), first, label);
  }
  // A registered project with targets had this name before.
  const targeted = { ...confirmed, target: 'web', preview: 'f'.repeat(64) };
  await assert.rejects(intake.create(targeted, 'other', requester), outdatedProject);
  assert.equal(store.records.size, 1);
  // A command or an earlier console repeats nothing, so it is accepted as before.
  config.projects.stock = { ...stock, branch: 'next' };
  assert.notEqual((await intake.create(question, 'command', requester)).id, first.id);
});

test('neither another project nor what nobody was shown stops a confirmed request', async () => {
  const { config, intake } = createWorld();
  const { stock, tools } = config.projects;
  const confirmed: NewInput = { ...question, preview: identifyDirect(config, 'stock', stock) };
  config.projects.tools = { ...tools, branch: 'next', github: 'example/tools' };
  config.projects.stock = { ...stock, path: '/synthetic/moved', checks: [], pages: undefined };
  config.contexts = { ...config.contexts, added: {} };
  config.environments = { ...config.environments, added: { image: 'added:1' } };
  assert.equal((await intake.create(confirmed, 'key', requester)).input.project, 'stock');
});

test('a confirmed project permits nothing by itself', async () => {
  const world = createWorld();
  const { config, intake } = world;
  Object.assign(config.projects.stock, { allowed_paths: ['src'], backends: ['local'], contexts: ['base'] });
  config.projects.twin = structuredClone(config.projects.stock);
  const confirmed: NewInput = {
    ...question,
    preview: identifyDirect(config, 'stock', config.projects.stock),
  };
  const refused: Partial<NewInput>[] = [
    { allowed_paths: ['docs'] },
    { backend: 'shared' },
    { context: 'team' },
    { environment: 'web' },
    { target: 'web' },
  ];
  for (const choice of refused) {
    await assert.rejects(intake.create({ ...confirmed, ...choice }, 'key', requester), { code: 'scope' });
  }
  // Nor does it stand for another project with the same settings, or for the recipients.
  await assert.rejects(intake.create({ ...confirmed, project: 'twin' }, 'key', requester), outdatedProject);
  await assert.rejects(intake.create({ ...confirmed, recipients: [] }, 'key', requester), {
    code: 'conflict',
    message: /AI の送信先/,
  });
  assertNothingStored(world);
});

test('the number of an issue only counts for the repository that was confirmed', async () => {
  const { config, intake, reads, store } = createWorld();
  const { stock } = config.projects;
  const show = (): NewInput => ({
    project: 'stock',
    issue: 3,
    preview: identifyDirect(config, 'stock', config.projects.stock),
  });
  const confirmed = show();
  const first = await intake.create(confirmed, 'key', requester);

  config.projects.stock = { ...stock, github: 'example/other' };
  await assert.rejects(intake.create(confirmed, 'second', requester), outdatedProject);
  // The same key is the same request, whatever the number means by now.
  assert.deepEqual(await intake.create(confirmed, 'key', requester), first);

  config.projects.stock = { ...stock, branch: 'next' };
  await assert.rejects(intake.create(confirmed, 'second', requester), outdatedProject);
  // After another look, the same issue leads to the accepted task instead of a second one.
  assert.deepEqual(await intake.create(show(), 'second', requester), first);
  assert.equal(store.records.size, 1);
  assert.deepEqual(
    reads.filter((read) => read.startsWith('issue')),
    ['issue example/stock 3'],
  );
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

test('a project of the settings accepts the URL of its own issues, but no target', async () => {
  const world = createWorld();
  const { intake, store } = world;
  const refused: Partial<NewInput>[] = [
    { issue_url: 'https://github.com/example/other/issues/3' },
    { issue: 3, target: 'web' },
  ];
  for (const choice of refused) {
    await assert.rejects(intake.create({ project: 'stock', ...choice }, 'key', requester), { code: 'scope' });
  }
  assertNothingStored(world);

  const issue_url = 'https://github.com/Example/Stock/issues/3';
  const task = await intake.create({ project: 'stock', issue_url }, 'key', requester);
  assert.deepEqual([task.input.issue, 'issue_url' in task.input], [3, false]);
  // An accepted issue is found again, even if no new request could be accepted now.
  world.config.agents = {};
  assert.deepEqual(await intake.create({ project: 'stock', issue: 3 }, 'other', colleague), task);
  assert.equal(store.records.size, 1);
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

test('an agent chooses among fixed environments and rules', async () => {
  const world = createWorld();
  const { intake, tasks, config, repository, loads } = world;
  const task = await intake.create(change, 'key', requester);
  assert.equal(task.stage, 'choose');
  assert.equal(task.agent_names.choose, 'gather');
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

test('only an agent that chooses between places is told what the project says about them', async () => {
  const start = async (choice: Partial<NewInput>, prepare?: (world: World) => void) => {
    const world = createWorld();
    world.facts.manifests = ['apps/stock/package.json', 'tools/count/pyproject.toml'];
    world.facts.needs = [
      { tool: 'node', source: 'apps/stock/package.json' },
      { tool: 'python', source: 'tools/count/pyproject.toml' },
    ];
    prepare?.(world);
    const task = await world.intake.create({ ...change, ...choice }, 'key', requester);
    return { world, task, described: world.reads.filter((read) => read.startsWith('describe')) };
  };

  const { world, task, described } = await start({});
  assert.deepEqual([task.stage, described], ['choose', ['describe apps/stock tools/count']]);
  // It is fixed with the task, so the choice itself reads nothing.
  assert.deepEqual(task.environment?.survey.place_notes, {
    'apps/stock': [{ text: '在庫を数える画面', source: 'README.md' }],
  });
  await confirmFixed(world, task);

  const stated = await start({ environment: 'web' });
  const checking = await start({ mode: 'prepare', criteria: [] });
  const plain = await start({}, ({ config }) => delete config.defaults.orchestrator);
  for (const { task, described } of [stated, checking, plain]) {
    assert.notEqual(task.stage, 'choose');
    assert.deepEqual([described, task.environment?.survey.place_notes], [[], undefined]);
  }
});

test('a stated or only environment needs no choice', async () => {
  const stated = createWorld();
  const web = await stated.intake.create({ ...change, environment: 'web' }, 'key', requester);
  assert.deepEqual([web.stage, web.input.environment, web.input.context], ['implement', 'web', 'base']);
  assert.deepEqual([web.environment?.image, web.environment?.method], ['web:1', 'requested']);
  assert.match(web.environment?.reason ?? '', /依頼時の指定/);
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

test('an environment that is not permitted is refused with who can permit it', async () => {
  const world = createWorld();
  world.config.projects.tools.environments = ['web', 'light'];
  const refused = async (project: string, message: RegExp): Promise<void> => {
    const input = { ...question, project, environment: 'go' };
    await assert.rejects(world.intake.create(input, 'key', requester), { code: 'scope', message });
  };
  await refused(
    'tools',
    /許可されていません。この環境が必要なら、.*projects\.tools\.environments.*運用者.*この環境を指定.*でなくてよければ、.*（web、light）/,
  );
  // Without any environment, there is nothing else to name.
  await refused('stock', /projects\.stock\.environments.*でなくてよければ、指定を外してください$/);
  // No registration helps a project that never uses one.
  await refused('papers', /資料だけを扱うので、指定を外してください$/);
  assert.deepEqual(world.reads, []);
  assertNothingStored(world);
});

test('one name selects the image of each backend, and an unknown one excludes only itself', async () => {
  const world = createWorld();
  const { config, intake, tasks } = world;
  const image = `registry.example/web@sha256:${'c'.repeat(64)}`;
  config.environments = {
    web: { image: 'web:1', images: { shared: image } },
    light: { image: '', images: { local: 'light:1' } },
  };
  config.projects.tools.environments = ['unregistered', 'web', 'light'];

  const local = await intake.create({ ...change, environment: 'web' }, 'local', requester);
  assert.equal(local.environment?.image, 'web:1');
  assert.match(local.environment?.survey.missing?.unregistered[0] ?? '', /登録されていません/);

  // Only one of them has an image for this backend, so there is nothing to choose.
  const shared = await intake.create({ ...change, backend: 'shared' }, 'shared', requester);
  assert.deepEqual([shared.stage, shared.input.environment], ['implement', 'web']);
  assert.match(shared.environment?.survey.missing?.light[0] ?? '', /shared 用のイメージ/);
  const pinned = await tasks.pinned(shared);
  assert.deepEqual([pinned.environment, pinned.backend.image], [{ image }, image]);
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
  // The result would be about the whole project, not about what was asked for.
  const selected = world.intake.survey('tools', undefined, 'web');
  await assert.rejects(selected, { code: 'scope', message: /対象は運用設定の projects で決まります/ });
  assertNothingStored(world);
});

test('a survey and a request agree about the environments of the selected backend', async () => {
  const { config, intake } = createWorld();
  config.environments = {
    web: { image: 'web:1' },
    light: { image: '', images: { shared: `registry.example/light@sha256:${'c'.repeat(64)}` } },
  };
  config.projects.tools.environments = ['web', 'light'];
  const survey = async (backend?: string) => {
    const report = await intake.survey('tools', undefined, undefined, backend);
    return [report.backend, report.candidates, Object.keys(report.missing ?? {})];
  };
  const usual = ['local', ['web'], ['light']];
  assert.deepEqual([await survey(), await survey('local')], [usual, usual]);
  assert.deepEqual(await survey('shared'), ['shared', ['light'], ['web']]);

  const shared: NewInput = { ...change, backend: 'shared' };
  await assert.rejects(intake.create({ ...shared, environment: 'web' }, 'web', requester), { code: 'scope' });
  assert.equal((await intake.create(shared, 'shared', requester)).input.environment, 'light');

  // The project decides about the backends, whether one is named or not.
  config.projects.tools.backends = ['shared'];
  assert.deepEqual(await survey(), ['shared', ['light'], ['web']]);
  for (const backend of ['local', 'unknown', 'constructor']) {
    await assert.rejects(survey(backend), { code: 'scope' }, backend);
  }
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

test('a lesson only goes to the recipients that were shown with it', async () => {
  const world = createWorld();
  const source = await finishTrial(world);
  const request: LearnRequest = { revision: 1, ref: 'check-1-1' };
  const learn = (recipients: LearnRequest['recipients']): Promise<Task> =>
    world.intake.learn(source.id, { ...request, recipients }, 'key', requester);
  await assert.rejects(learn([]), { code: 'conflict', message: /AI の送信先/ });
  assert.equal(world.store.records.size, 1);

  // Nothing was accepted, so the same key can follow after another look.
  const task = await learn([{ provider: 'claude', auth: 'api-key' }]);
  assert.equal('recipients' in task.input, false);
  world.config.providers.claude = { auth: { mode: 'bedrock', secret: 'env:SYNTHETIC_KEY', region: 'r' } };
  assert.deepEqual(await learn([{ provider: 'claude', auth: 'bedrock' }]), task);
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
