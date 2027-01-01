import assert from 'node:assert/strict';
import test from 'node:test';

import type { Auth, Config, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { ContextSnapshot, Pinned, Survey } from '@sacty/contracts/task';
import { chooseEnvironment, type Requirements } from '@sacty/domain/project';

import { placeNeeds } from '../../src/engine/places.js';
import { isApplicationError } from '../../src/errors.js';
import {
  type Choices,
  type Environments,
  findEnvironments,
  type Place,
} from '../../src/intake/environments.js';
import { assignAgents, fixSettings, type Route } from '../../src/intake/pin.js';
import { findStart } from '../../src/intake/start.js';
import type { ResolvedProject, SurveyedProject } from '../../src/ports.js';

type Dependencies = Parameters<typeof findEnvironments>[0];

const branchCommit = 'a'.repeat(40);
const targetCommit = 'b'.repeat(40);
const go = { tool: 'go', source: 'go.mod' };
const stored = (name: string): string => `registry.example/${name}@sha256:${'c'.repeat(64)}`;

const project: Project = {
  path: '/synthetic/shop',
  branch: 'main',
  checks: [['node', '--test']],
  allowed_paths: ['apps', 'tools'],
  max_files: 0,
  max_lines: 0,
  environments: ['light', 'full'],
};
const config: Config = {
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
  projects: { shop: project },
  contexts: { base: {}, strict: {} },
  environments: {
    light: { image: 'light:1', images: { cluster: stored('light') }, tools: { node: '24' } },
    full: { image: 'full:1', images: { cluster: stored('full') }, tools: { node: '24', go: '1.25' } },
  },
  providers: { codex: { auth: { mode: 'subscription' } } },
  agents: {
    lead: { provider: 'codex', model: 'lead-model' },
    author: { provider: 'codex', model: 'author-model' },
    reviewer: { provider: 'codex', model: 'reviewer-model' },
    gather: { provider: 'codex', model: 'gather-model' },
  },
  backends: {
    local: { kind: 'docker', image: 'worker:1' },
    cluster: { kind: 'kubernetes', image: 'worker:1', workspace: 'task' },
  },
};
const request = { project: 'shop' };
const local: Place = { project, backend_name: 'local', backend: { kind: 'docker', image: 'worker:1' } };
const cluster = (image: string): Place => ({
  project,
  backend_name: 'cluster',
  backend: { kind: 'kubernetes', image, workspace: 'task' },
});

function snapshotOf(name: string): ContextSnapshot {
  const stages = { implement: { rules: [{ source: name, text: `${name} の規約` }], skills: {} } };
  return { stages, versions: [], digest: digest(stages) };
}

/** What a registration leads to. Its rules know nothing of the contexts in the settings. */
const registered: ResolvedProject = {
  definition: {
    url: 'https://github.com/example/shop-context',
    commit: 'd'.repeat(40),
    digest: 'e'.repeat(64),
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: { web: { repository: 'https://github.com/example/shop' } },
    },
  },
  guidance: {
    snapshot: {
      ...snapshotOf('shop'),
      versions: [{ name: 'shop', ref: 'main', commit: 'd'.repeat(40), digest: 'f'.repeat(64) }],
      record: { format: 'sacty-v1', reader: 1, items: [], warnings: [] },
      origins: ['https://github.com/example/shop-context', 'https://github.com/example/parent'],
    },
  },
  project,
  target: 'web',
  commit: targetCommit,
  excluded: { java: '選んだ検証が未登録' },
};

function createWorld(stated: Partial<Requirements> = {}, unmet: Record<string, string[]> = {}) {
  const surveys: { project: Project; commit: string }[] = [];
  /** What the survey reports besides the environments, and what the project says about its places. */
  const facts: Partial<Survey> = {};
  const said: Awaited<ReturnType<SurveyedProject['describePlaces']>> = { notes: {} };
  const described: (readonly string[])[] = [];
  const unused = (): never => assert.fail('この試験では使わない操作です');
  const deps: Dependencies = {
    sources: {
      resolve: async () => branchCommit,
      capture: unused,
      async survey(surveyed, commit) {
        surveys.push({ project: surveyed, commit });
        const candidates = (surveyed.environments ?? []).filter((name) => !Object.hasOwn(unmet, name));
        return {
          report: { commit, files: 1, bytes: 1, tests: 0, ...facts, candidates, missing: unmet },
          requirements: { required: [], likely: [], open: [], ...stated },
          missing: () => [],
          async describePlaces(paths) {
            described.push(paths);
            return said;
          },
        };
      },
    },
    contexts: {
      load: async (_config, names) => Object.fromEntries(names.map((name) => [name, snapshotOf(name)])),
      layers: unused,
      files: unused,
      edit: unused,
      propose: unused,
    },
  };
  return { deps, surveys, facts, said, described };
}

function fix(place: Place, environments: Environments, route: Route, settings = config): Pinned {
  const [{ context }] = environments.options;
  const base = { commit: environments.survey.commit, files: {}, excluded: 0 };
  const start = { base, context, rules: environments.contexts[context], environments };
  return fixSettings(settings, place, start, route, assignAgents(settings, route));
}

test('the facts settle an environment without an agent, and it need not be the first one', async () => {
  const { deps } = createWorld({ likely: [go] });
  const found = await findEnvironments(deps, config, local, request);
  assert.deepEqual([found.decision?.name, found.options.map(({ name }) => name)], ['full', ['full']]);
  assert.ok(found.decision?.name !== undefined);
  assert.equal(found.decision.method, 'rule');
  assert.match(found.decision.reason, /go（go\.mod）/);
  // The other one also fits, so the record must not call it unsuitable.
  assert.deepEqual([found.survey.candidates, found.survey.missing], [['light', 'full'], {}]);

  const pinned = fix(local, found, { stage: 'implement', choosing: false });
  assert.deepEqual([pinned.selection, pinned.backend.image], [undefined, 'full:1']);
  assert.equal(Object.hasOwn(pinned, 'definition') || Object.hasOwn(pinned, 'context_origins'), false);
});

test('what the facts leave open is chosen by the small agent from fixed options', async () => {
  const { deps } = createWorld({ likely: [go], open: ['検証 1 の中で使う道具は分かりません'] });
  const found = await findEnvironments(deps, config, local, request);
  assert.deepEqual(found.decision, { undecided: ['検証 1 の中で使う道具は分かりません'] });
  assert.deepEqual(
    found.options.map(({ name }) => name),
    ['light', 'full'],
  );

  const pinned = fix(local, found, { stage: 'implement', choosing: true });
  assert.equal(pinned.roles.choose?.agent.model, 'gather-model');
  assert.equal(pinned.roles.decide?.agent.model, 'lead-model');
  assert.deepEqual(pinned.selection?.choices, found.options);
  // No environment runs before it has been chosen.
  assert.equal(pinned.backend.image, 'worker:1');
});

test('the agents of both providers are fixed for the same stages, and a choice keeps them', async () => {
  const { deps } = createWorld({ open: ['検証 1 の中で使う道具は分かりません'] });
  const found = await findEnvironments(deps, config, local, request);
  const route: Route = { stage: 'implement', choosing: true };
  assert.equal('alternates' in fix(local, found, route), false);

  const auth: Auth = { mode: 'api-key', secret: 'env:SYNTHETIC_KEY' };
  const both: Config = {
    ...config,
    providers: { ...config.providers, claude: { auth } },
    alternates: {
      lead: { provider: 'claude', model: 'other-lead' },
      author: { provider: 'claude', model: 'other-author' },
      reviewer: { provider: 'claude', model: 'other-reviewer' },
      gather: { provider: 'claude', model: 'other-gather' },
    },
  };
  const pinned = fix(local, found, route, both);
  assert.equal(pinned.roles.choose?.agent.model, 'gather-model');
  assert.deepEqual(pinned.alternates?.choose, { agent: both.alternates?.gather, auth });
  assert.deepEqual(Object.keys(pinned.alternates ?? {}), Object.keys(pinned.roles));

  const chosen = chooseEnvironment(pinned, 'full');
  assert.deepEqual(chosen?.pinned.roles, pinned.roles);
  assert.deepEqual(chosen?.pinned.alternates, pinned.alternates);
});

test('different rules are never decided by the tools of an environment', async () => {
  const { deps } = createWorld({ likely: [go] });
  const settings = structuredClone(config);
  assert.ok(settings.environments);
  settings.environments.full.context = 'strict';
  const found = await findEnvironments(deps, settings, local, request);
  assert.deepEqual(Object.keys(found.contexts), ['base', 'strict']);
  assert.match(found.decision?.undecided?.join() ?? '', /規約/);
});

test('a person who names an environment is held to the same conditions', async () => {
  const input = { ...request, environment: 'light' };
  const fitting = await findEnvironments(createWorld({ likely: [go] }).deps, config, local, input);
  assert.ok(fitting.decision?.name !== undefined);
  assert.deepEqual([fitting.decision.name, fitting.decision.method], ['light', 'requested']);
  assert.match(fitting.decision.reason, /不足/);

  const { deps } = createWorld({}, { light: ['道具の不足: go（検証 1）'] });
  const unfit = await findEnvironments(deps, config, local, input);
  assert.deepEqual([unfit.options, unfit.decision], [[], undefined]);
  assert.deepEqual(unfit.survey.missing, { light: ['道具の不足: go（検証 1）'] });
});

test('a refusal says what is missing and what to do next', async () => {
  const lacking = ['道具の不足: go（検証 1）'];
  const refusal = async (
    unmet: Record<string, string[]>,
    environment?: string,
    needs: NonNullable<Survey['needs']> = [],
  ): Promise<string> => {
    const { deps, facts } = createWorld({}, unmet);
    facts.needs = needs;
    const input = { ...request, ...(environment !== undefined && { environment }) };
    const error = await findStart(deps, config, local, input, {}).then(
      () => assert.fail('受け付けています'),
      (reason: unknown) => reason,
    );
    assert.ok(isApplicationError(error, 'scope'));
    return error.message;
  };

  // The person decides about the other one. It is not used on its own.
  const named = await refusal({ light: lacking }, 'light');
  assert.match(
    named,
    /light は適合しません.*でなくてよければ、.*ほかの候補（full）.*light（道具の不足: go（検証 1））$/,
  );
  const none = { light: lacking, full: ['go.mod'] };
  const last = await refusal(none, 'light');
  assert.doesNotMatch(last, /指定を外す|full/);
  assert.match(last, /登録を運用者に依頼/);
  assert.match(await refusal(none), /^適合する作業環境.*運用者に依頼.*light（.*full（go\.mod）$/);

  // The environment that a new version needs is there, so to register another one would not help.
  const needs = [{ tool: 'node', version: '>=22 <23', source: 'package.json' }];
  const version = '道具の不足: node >=22 <23（package.json）に対して登録は 24';
  const advice = /版を変える依頼なら/;
  const moving = await refusal({ light: [version] }, 'light', needs);
  // The way back to the current version comes last, and only for those who want to keep it.
  assert.match(moving, /版を変える依頼なら.*反映.*この環境を指定.*版を変えない依頼なら、.*（full）/);
  assert.doesNotMatch(moving, /運用者|でなくてよければ/);
  const alone = await refusal({ light: [version], full: lacking }, 'light', needs);
  assert.match(alone, /版を変える依頼なら.*版を変えない依頼なら、今の版に合う作業環境の登録を運用者に依頼/);
  assert.doesNotMatch(alone, /指定を外す|full/);
  assert.doesNotMatch(await refusal({ light: [version, ...lacking] }, 'light', needs), advice);
  assert.doesNotMatch(await refusal({ light: lacking }, 'light', needs), advice);
  assert.doesNotMatch(await refusal({ light: [version], full: [version] }, undefined, needs), advice);
});

test('a repository that GitHub cannot list leads to a step that its kind of project can take', async () => {
  const refusal = async (place: Place, code = 'truncated'): Promise<unknown> => {
    const { deps } = createWorld();
    const cause = Object.assign(new Error('一覧の打ち切り'), { code });
    deps.sources.survey = () => Promise.reject(cause);
    return findEnvironments(deps, config, place, request).then(
      () => assert.fail('調査できています'),
      (error: unknown) => error,
    );
  };
  const advice = async (place: Place): Promise<string> => {
    const error = await refusal(place);
    // A repetition cannot help, so this is no failure of the connection.
    assert.ok(isApplicationError(error, 'scope'));
    assert.match(error.message, /^一覧の打ち切り。/);
    return error.message;
  };
  const remote: Project = { ...project, path: '', source: 'github', github: 'example/shop' };

  const whole = await advice({ ...local, project: remote });
  assert.match(whole, /projects\.shop\.source_paths に/);
  const narrowed = await advice({ ...local, project: { ...remote, source_paths: ['apps', 'tools'] } });
  assert.match(narrowed, /projects\.shop\.source_paths を、さらに小さい/);
  for (const message of [whole, narrowed]) assert.doesNotMatch(message, /登録/);

  // The settings have no entry for this one, so the editor of its definition can help.
  const byUrl = await advice({ ...local, project: remote, registered });
  assert.match(byUrl, /編集者が.*repositories\.yaml.*対象 web の source_paths に.*対象を指定せずに/);
  const part = await advice({ ...local, project: { ...remote, source_paths: ['apps'] }, registered });
  assert.match(part, /編集者が.*対象 web の source_paths を、さらに小さい.*対象を指定せずに/);
  for (const message of [byUrl, part]) assert.doesNotMatch(message, /projects\.shop|運用者/);

  assert.ok(isApplicationError(await refusal({ ...local, project: remote }, 'unavailable'), 'external'));
});

test('a survey looks near the files of the request, or else of the project', async () => {
  const { deps, surveys } = createWorld();
  await findEnvironments(deps, config, local, { ...request, allowed_paths: ['apps/web'] });
  await findEnvironments(deps, config, local, request);
  assert.deepEqual(
    surveys.map((survey) => survey.project.allowed_paths),
    [['apps/web'], ['apps', 'tools']],
  );
});

/** Two places with different tools, where nothing but the request can tell which one is meant. */
const twoPlaces: Pick<Survey, 'manifests' | 'needs'> = {
  manifests: ['apps/web/package.json', 'tools/count/pyproject.toml'],
  needs: [
    { tool: 'node', source: 'apps/web/package.json' },
    { tool: 'python', source: 'tools/count/pyproject.toml' },
  ],
};

test('the places are described only if an agent has to tell them apart', async () => {
  const describedFor = async (
    input: Partial<Choices>,
    stated: Partial<Requirements> = { open: ['不明'] },
    facts: Partial<Survey> = twoPlaces,
  ): Promise<(readonly string[])[]> => {
    const world = createWorld(stated);
    Object.assign(world.facts, facts);
    const found = await findEnvironments(world.deps, config, local, { ...request, ...input });
    assert.equal(found.survey.place_notes, undefined);
    return world.described;
  };
  const everywhere = ['apps', 'tools', 'apps/web', 'tools/count'];
  assert.deepEqual(await describedFor({ delegated: true }), [everywhere]);
  const narrow = ['apps/web', 'tools/count'];
  assert.deepEqual(await describedFor({ delegated: true, allowed_paths: narrow }), [narrow]);

  // A preview, a named environment, a decision by the rules and a single place need no description.
  assert.deepEqual(await describedFor({}), []);
  assert.deepEqual(await describedFor({ delegated: true, environment: 'light' }), []);
  assert.deepEqual(await describedFor({ delegated: true }, { likely: [go] }), []);
  assert.deepEqual(await describedFor({ delegated: true, allowed_paths: ['apps/web'] }), []);
  assert.deepEqual(await describedFor({ delegated: true }, { open: ['不明'] }, {}), []);
});

test('a description only belongs to its place and changes neither the options nor the reasons', async () => {
  const world = createWorld({ open: ['不明'] });
  Object.assign(world.facts, twoPlaces);
  const input: Choices = { ...request, delegated: true };
  const plain = await findEnvironments(world.deps, config, local, input);
  const notes = [{ text: '在庫を数える集計', source: 'tools/count/pyproject.toml' }];
  world.said.notes = { 'tools/count': notes };
  const { survey, decision, options } = await findEnvironments(world.deps, config, local, input);
  assert.deepEqual([options, decision], [plain.options, plain.decision]);
  assert.deepEqual(survey, { ...plain.survey, place_notes: { 'tools/count': notes } });
  const { places = [] } = placeNeeds(survey, project.allowed_paths);
  const shown = places.filter((place) => place.notes !== undefined);
  assert.deepEqual(
    shown.map((place) => [place.path, place.notes]),
    [['tools/count', notes]],
  );

  // A person learns why the choice had less to go by, and the request is accepted nevertheless.
  world.said.unread = 'README.md';
  const { decision: remarked } = await findEnvironments(world.deps, config, local, input);
  assert.equal(remarked?.undecided?.length, 2);
  assert.match(remarked?.undecided?.[1] ?? '', /README\.md を読めない/);
});

test('a registered project is fixed with everything that was read together', async () => {
  const { deps, surveys } = createWorld({ likely: [go] });
  deps.sources.resolve = () => assert.fail('固定済みの版を読み直しています');
  deps.contexts.load = () => assert.fail('運用設定の規約を読んでいます');
  const settings = structuredClone(config);
  assert.ok(settings.environments);
  settings.environments.full.context = 'strict';

  const place: Place = { ...local, registered };
  const found = await findEnvironments(deps, settings, place, request);
  assert.deepEqual([surveys[0].commit, found.survey.commit], [targetCommit, targetCommit]);
  assert.deepEqual(
    found.options.map(({ name, context }) => [name, context]),
    [['full', 'shop']],
  );
  assert.deepEqual(found.survey.missing, { java: ['選んだ検証が未登録'] });

  const pinned = fix(place, found, { stage: 'implement', choosing: false });
  const { snapshot } = registered.guidance;
  assert.deepEqual(
    [pinned.context, pinned.versions, pinned.context_record, pinned.context_origins],
    [snapshot.stages, snapshot.versions, snapshot.record, snapshot.origins],
  );
  assert.deepEqual(pinned.definition, registered.definition);
});

test('a registered project needs a base image whose content cannot change', async () => {
  const { snapshot: rules } = registered.guidance;
  const start = { base: { commit: targetCommit, files: {}, excluded: 0 }, context: 'shop', rules };
  const answer = (place: Place): Pinned =>
    fixSettings(config, place, start, { stage: 'respond', choosing: false }, {});

  assert.throws(() => answer({ ...cluster('worker:1'), registered }), {
    code: 'scope',
    message: /cluster[^]*sacty-base[^]*@sha256/,
  });
  assert.equal(answer({ ...cluster(stored('worker')), registered }).backend.image, stored('worker'));
  // The local Docker fixes the content before the first run. Earlier projects keep what they could do.
  assert.equal(answer({ ...local, registered }).backend.image, 'worker:1');
  assert.equal(answer(cluster('worker:1')).backend.image, 'worker:1');

  const place: Place = { ...cluster('worker:1'), registered };
  const settled = await findEnvironments(createWorld({ likely: [go] }).deps, config, place, request);
  // Nothing of this task runs in the base image.
  const pinned = fix(place, settled, { stage: 'implement', choosing: false });
  assert.equal(pinned.backend.image, stored('full'));
  const open = await findEnvironments(createWorld({ open: ['不明'] }).deps, config, place, request);
  assert.throws(() => fix(place, open, { stage: 'implement', choosing: true }), { code: 'scope' });
});
