import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, Material, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { FixedDefinition } from '@sacty/contracts/project';
import { StoreError } from '@sacty/contracts/store';
import type { ContextSnapshot, NewInput, RunChoice } from '@sacty/contracts/task';

import { createIntake } from '../src/intake.js';
import type { Projects, TargetAccess } from '../src/ports.js';
import { previewProject } from '../src/projects.js';
import { describeRuns } from '../src/runs.js';
import { openTasks } from '../src/tasks.js';
import { memoryStore, requester } from './support.js';

type Dependencies = Parameters<typeof createIntake>[0];

const url = 'https://git.example/team/context';
const commit = 'b'.repeat(40);
const unit = ['node', '--test'];
const pinnedImage = (name: string, digit: string): string =>
  `registry.internal/team/${name}@sha256:${digit.repeat(64)}`;

const change: NewInput = {
  project: 'tools',
  title: '在庫を表示する',
  mode: 'quick',
  criteria: ['在庫がなければ 0 を表示する'],
};
const question: NewInput = { project: 'stock', title: '在庫の数え方を知りたい' };
const outdated = { code: 'conflict', message: /イメージが、確認した後に更新されました/ };

const local: Project = {
  path: '/synthetic/stock',
  branch: 'main',
  checks: [unit],
  max_files: 0,
  max_lines: 0,
};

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
    projects: {
      stock: local,
      tools: { ...local, github: 'example/tools', environments: ['web', 'light'] },
      remote: { ...local, source: 'github', path: '', github: 'example/remote' },
    },
    registrations: { shop: url },
    contexts: { base: {} },
    environments: {
      web: {
        image: 'registry.internal:5000/team/web:1',
        images: { cluster: pinnedImage('web', 'c') },
        selectable_checks: [unit],
      },
      light: { image: 'light:1', selectable_checks: [unit] },
      other: { image: 'other:1' },
    },
    providers: { claude: { auth: { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' } } },
    agents: {
      lead: { provider: 'claude', model: 'lead-model' },
      author: { provider: 'claude', model: 'author-model' },
      reviewer: { provider: 'claude', model: 'reviewer-model' },
      gather: { provider: 'claude', model: 'gather-model' },
    },
    backends: {
      local: { kind: 'docker', image: 'registry.internal/worker:1', workspace: 'task' },
      cluster: { kind: 'kubernetes', image: pinnedImage('worker', 'd'), workspace: 'task' },
      separate: { kind: 'docker', image: 'worker:1' },
    },
  };
}

function createWorld() {
  const store = memoryStore();
  const tasks = openTasks(store);
  const config = configured();
  const unused = (): never => assert.fail('この試験では使わない操作です');
  const rules: Material = { rules: [], skills: {} };
  const stages = { respond: rules, plan: rules, implement: rules };

  const definition: FixedDefinition = {
    url,
    commit: '1'.repeat(40),
    digest: 'definition',
    definition: {
      name: '店舗',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: {
        web: { repository: 'https://github.com/example/shop', checks: [unit] },
        docs: { repository: 'https://github.com/example/docs' },
      },
    },
  };
  const snapshot: ContextSnapshot = { stages, versions: [], digest: digest(stages), origins: [url] };
  const access: TargetAccess = {
    environments: { web: ['web', 'light'] },
    github: { web: 'example/shop' },
    fetched: ['web'],
    local: [],
  };
  const fixed = { definition, guidance: { snapshot } };
  const projects: Projects = {
    async read() {
      const read_only = { docs: { code: 'forbidden', message: '使える作業環境がありません' } } as const;
      return { ...fixed, ...access, read_only, warnings: [], faults: {} };
    },
    async resolve(_config, _name, { mode, target }) {
      const notes: Project = { ...local, source: 'notes', path: '', branch: '', checks: [] };
      if (target === undefined) return { ...fixed, access, project: notes };
      const code: Project = { ...notes, source: 'github', branch: 'main', github: 'example/shop' };
      if (mode !== 'ask') Object.assign(code, { checks: [unit], environments: access.environments?.[target] });
      return { ...fixed, access, project: code, target, commit };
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
    settings: async () => ({
      config: structuredClone(config),
      revision: 0,
      git: {
        sameRepository: (a, b) => a === b,
        permission: () => 'granted',
        permitsDirectory: () => false,
        assignsCheckout: () => false,
      },
    }),
    sources: {
      resolve: async () => commit,
      capture: async (_project, version) => ({ commit: version, files: {}, excluded: 0 }),
      async survey({ environments: candidates = [] }, version) {
        const report = { commit: version, files: 1, bytes: 1, tests: 0, candidates, missing: {} };
        const requirements = { required: [], likely: [], open: [] };
        return { report, requirements, missing: () => [], describePlaces: unused };
      },
    },
    contexts: {
      async load(_config, names) {
        const loaded = names.map((name): [string, ContextSnapshot] => [
          name,
          { stages, versions: [], digest: digest(stages) },
        ]);
        return Object.fromEntries(loaded);
      },
      layers: unused,
      files: unused,
      edit: unused,
      propose: unused,
    },
    github: {
      issue: async (repository, number) => ({
        title: '在庫の表示',
        body: '',
        url: `https://github.com/${repository}/issues/${number}`,
      }),
      publish: unused,
    },
  };
  /** Goes back to the first settings before each change of them. */
  const reset = (): void => void Object.assign(config, configured());
  return { config, deps, intake: createIntake(deps), projects, reset, store };
}

/** What the catalog shows for a project of the settings now. */
function runsOf(config: Config, project: string): Record<string, RunChoice> {
  return describeRuns(config, config.projects[project]);
}

function usable(run: RunChoice | undefined) {
  assert.ok(run !== undefined && run.problem === undefined, run?.problem);
  return run;
}

type Edit = (config: Required<Config>) => void;

test('each backend shows the images behind the names, and why a combination cannot be used', () => {
  const config = configured();
  const tools = runsOf(config, 'tools');
  assert.deepEqual(Object.keys(tools), ['cluster', 'local', 'separate']);

  const { base, environments, missing, preview } = usable(tools.local);
  const { preview: ofBase, ...worker } = base ?? { preview: '' };
  // A tag is only what the settings say. Nothing claims that its content is fixed.
  assert.deepEqual(worker, { name: 'worker', tag: '1' });
  assert.deepEqual(environments.web, { name: 'web', tag: '1', preview: environments.web.preview });
  assert.equal(missing, undefined);
  const values = [preview, ofBase, environments.web.preview, environments.light.preview];
  assert.equal(new Set(values).size, 4);
  for (const value of values) assert.match(value, /^[0-9a-f]{64}$/);

  const cluster = usable(tools.cluster);
  assert.deepEqual([cluster.base?.digest, cluster.environments.web.digest], ['d'.repeat(12), 'c'.repeat(12)]);
  assert.deepEqual(Object.keys(cluster.environments), ['web']);
  assert.match(cluster.missing?.light ?? '', /@sha256/);
  assert.notEqual(cluster.environments.web.preview, environments.web.preview);

  // Only a shared environment can fetch the code, so nothing else is told about the other one.
  const remote = runsOf(config, 'remote');
  assert.deepEqual(Object.keys(remote.separate), ['problem']);
  assert.match(remote.separate.problem ?? '', /workspace: task/);
  assert.equal(remote.local.problem, undefined);

  config.projects.tools.backends = ['local'];
  assert.deepEqual(Object.keys(runsOf(config, 'tools')), ['local']);
  // The names of the other environments and the registry are nobody's business here.
  const text = JSON.stringify([tools, remote]);
  assert.doesNotMatch(text, /registry|internal|team|other|synthetic/i);
});

test('a remote backend that only has a tag does not claim to know its image', () => {
  const config = configured();
  config.backends = { edge: { kind: 'manager', image: 'worker:1', workspace: 'task' } };
  const { base, environments, missing } = usable(runsOf(config, 'tools').edge);
  assert.deepEqual([base, environments, Object.keys(missing ?? {})], [undefined, {}, ['web', 'light']]);
});

test('a confirmed choice is only accepted while its backend, candidates and images are the same', async () => {
  const { config, intake, reset, store } = createWorld();
  const { preview: run } = usable(runsOf(config, 'tools').local);
  const confirmed: NewInput = { ...change, run };
  const first = await intake.create(confirmed, 'key', requester);
  assert.equal('run' in first.input, false);

  const edits: Record<string, Edit> = {
    'another tag': ({ environments }) => (environments.web.image = 'web:2'),
    'another order': ({ projects }) => (projects.tools.environments = ['light', 'web']),
    'a candidate less': ({ projects }) => (projects.tools.environments = ['web']),
    'a candidate more': ({ projects }) => projects.tools.environments?.push('other'),
    'another base image': ({ backends }) => (backends.local.image = 'worker:2'),
    'another default backend': ({ defaults }) => (defaults.backend = 'cluster'),
    'another kind of backend': ({ backends }) => {
      Object.assign(backends.local, { kind: 'manager', image: pinnedImage('worker', 'e') });
    },
    'a backend that is no longer permitted': ({ projects }) => (projects.tools.backends = ['cluster']),
    'a backend that is gone': ({ backends }) => delete backends.local,
  };
  for (const [name, edit] of Object.entries(edits)) {
    reset();
    edit(config as Required<Config>);
    await assert.rejects(intake.create(confirmed, 'other', requester), outdated, name);
    // The answer to the first attempt may have been lost, and people may have looked again since.
    assert.deepEqual(await intake.create(confirmed, 'key', requester), first, name);
    assert.deepEqual(await intake.create({ ...change, run: 'f'.repeat(64) }, 'key', requester), first, name);
  }
  assert.equal(store.records.size, 1);

  // After another look, the same key goes on, because nothing was stored for it.
  reset();
  config.projects.tools.environments = ['light', 'web'];
  const again = usable(runsOf(config, 'tools').local);
  const second = await intake.create({ ...change, run: again.preview }, 'other', requester);
  assert.notEqual(second.id, first.id);
  // A command or an earlier console repeats nothing.
  config.projects.tools.environments = ['web'];
  assert.notEqual((await intake.create(change, 'command', requester)).id, second.id);
});

test('what the request does not use never stops it', async () => {
  const { config, intake, reset } = createWorld();
  const { base, environments, preview } = usable(runsOf(config, 'tools').local);
  const everything: NewInput = { ...change, run: preview };
  const named: NewInput = { ...change, environment: 'web', run: environments.web.preview };
  const asked: NewInput = { ...question, run: base?.preview };
  let count = 0;
  const accept = async (input: NewInput): Promise<void> => {
    count += 1;
    await intake.create(input, `key-${count}`, requester);
  };

  const unrelated: Edit[] = [
    ({ environments: known }) => (known.other.image = 'other:2'),
    ({ environments: known }) => (known.web.images = { cluster: pinnedImage('web', 'e') }),
    ({ environments: known }) => (known.web.description = '画面'),
    ({ backends }) => (backends.cluster.image = pinnedImage('worker', 'e')),
    // What was shown stays true, and the registry must not be told by a refusal either.
    ({ environments: known }) => (known.web.image = 'registry.example/web:1'),
  ];
  for (const edit of unrelated) {
    reset();
    edit(config as Required<Config>);
    for (const input of [everything, named, asked]) await accept(input);
  }

  reset();
  Object.assign(config.environments?.light ?? {}, { image: 'light:2' });
  await accept(named);
  await accept(asked);
  await assert.rejects(accept(everything), outdated);
  // The value of the whole choice also counts for one part of it.
  await accept({ ...named, run: usable(runsOf(config, 'tools').local).preview });

  Object.assign(config.environments?.web ?? {}, { image: 'web:2' });
  await assert.rejects(accept(named), outdated);
  // The value of one environment says nothing about another one, nor about an open choice.
  const { light } = usable(runsOf(config, 'tools').local).environments;
  await assert.rejects(accept({ ...named, run: light.preview }), outdated);
  await assert.rejects(accept({ ...change, run: light.preview }), outdated);
});

test('a confirmed choice permits nothing by itself', async () => {
  const { config, intake, store } = createWorld();
  const { preview: run } = usable(runsOf(config, 'tools').local);
  await assert.rejects(intake.create({ ...change, run, environment: 'other' }, 'key', requester), {
    code: 'scope',
    message: /other は、このプロジェクトでは許可されていません/,
  });
  // Without the value, the refusal of a backend stays the one that commands know.
  config.projects.tools.backends = ['cluster'];
  await assert.rejects(intake.create({ ...change, backend: 'local' }, 'key', requester), { code: 'scope' });
  assert.equal(store.records.size, 0);
});

test('a preview shows the same for every target of a registered project', async () => {
  const { config, projects } = createWorld();
  const look = async () => (await previewProject({ projects }, config, 'shop')).preview;
  const shown = await look();
  assert.deepEqual(Object.keys(shown.target_runs ?? {}), ['web', 'docs']);
  const web = usable(shown.target_runs?.web.local);
  assert.deepEqual(Object.keys(web.environments), ['web', 'light']);
  assert.match(shown.target_runs?.web.separate.problem ?? '', /workspace: task/);
  // Documents can still be read for a question, and work without code has no such limit.
  assert.deepEqual(usable(shown.target_runs?.docs.local).environments, {});
  assert.deepEqual(usable(shown.runs?.separate).environments, {});
  assert.deepEqual(usable(shown.runs?.local).base, web.base);
  assert.doesNotMatch(JSON.stringify([shown.runs, shown.target_runs]), /registry|internal|team|other/i);

  // Another image changes only these values, so the project itself needs no second look.
  Object.assign(config.environments?.web ?? {}, { image: 'web:2' });
  const later = await look();
  assert.equal(later.preview, shown.preview);
  assert.notEqual(usable(later.target_runs?.web.local).preview, web.preview);
  assert.deepEqual(later.runs, shown.runs);

  // A base environment that the operator has not registered cannot answer anything.
  const bare: Projects = {
    ...projects,
    async read(...request) {
      const reading = await projects.read(...request);
      if (reading.fault !== undefined) return reading;
      const definition = structuredClone(reading.definition);
      definition.definition.base_environment = 'unknown';
      return { ...reading, definition };
    },
  };
  const { preview } = await previewProject({ projects: bare }, config, 'shop');
  assert.equal(usable(preview.runs?.local).base, undefined);
});

test('a request for a registered project repeats the choice of its target', async () => {
  const { config, intake, projects, store } = createWorld();
  const shown = (await previewProject({ projects }, config, 'shop')).preview;
  const web = usable(shown.target_runs?.web.local);
  const { preview } = shown;
  const develop: NewInput = { ...change, project: 'shop', target: 'web', preview };
  const ask: NewInput = { ...question, project: 'shop', preview, run: web.base?.preview };

  const first = await intake.create({ ...develop, run: web.preview }, 'develop', requester);
  assert.deepEqual([first.input.target, first.stage, 'run' in first.input], ['web', 'choose', false]);
  await intake.create({ ...develop, environment: 'web', run: web.environments.web.preview }, 'web', requester);
  await intake.create(ask, 'ask', requester);
  await intake.create({ ...ask, target: 'web' }, 'read', requester);
  await intake.create({ ...ask, target: 'web', run: web.preview }, 'wide', requester);
  assert.equal(store.records.size, 5);

  Object.assign(config.environments?.web ?? {}, { image: 'web:2' });
  await assert.rejects(intake.create({ ...develop, run: web.preview }, 'later', requester), outdated);
  // No question runs in this image.
  await intake.create(ask, 'later-ask', requester);
  assert.equal(store.records.size, 6);
});

test('an issue is not answered with a task in another environment than the stated one', async () => {
  const { intake, store } = createWorld();
  const { criteria } = change;
  const third: NewInput = { project: 'tools', issue: 3, mode: 'quick', criteria };
  const stated: NewInput = { ...third, environment: 'web' };
  const first = await intake.create(stated, 'key', requester);
  assert.deepEqual([first.stage, first.input.environment], ['implement', 'web']);
  // A repetition, the same choice and no choice still lead to the task, whatever was shown.
  assert.deepEqual(await intake.create(stated, 'key', requester), first);
  for (const input of [stated, { ...stated, backend: 'local' }, third, { ...third, run: 'f'.repeat(64) }]) {
    assert.deepEqual(await intake.create(input, 'second', requester), first, JSON.stringify(input));
  }

  const refused = (environment: string) => ({
    code: 'conflict',
    message: new RegExp(`Issue.*作業環境 ${environment} .*${first.id}.*指定を外して.*Issue を指定せずに`),
  });
  await assert.rejects(intake.create({ ...third, environment: 'light' }, 'third', requester), refused('light'));
  // The same name stands for another image there.
  const elsewhere: NewInput = { ...stated, backend: 'cluster' };
  await assert.rejects(intake.create(elsewhere, 'third', requester), refused('web'));

  // Until an agent has chosen, the first candidate is no decision.
  const fourth: NewInput = { ...third, issue: 4 };
  const open = await intake.create(fourth, 'open', requester);
  assert.deepEqual([open.stage, open.input.environment], ['choose', 'web']);
  await assert.rejects(intake.create({ ...fourth, environment: 'web' }, 'fourth', requester), {
    code: 'conflict',
    message: new RegExp(open.id),
  });
  assert.deepEqual(await intake.create(fourth, 'fourth', requester), open);
  assert.equal(store.records.size, 2);
});
