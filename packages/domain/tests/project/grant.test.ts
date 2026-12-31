import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Agent, Auth, Config, Environment, Project, ProviderName } from '@sacty/contracts/config';
import type { Attempt, AttemptRecord, Task } from '@sacty/contracts/task';

import {
  agentStands,
  allowed,
  currentGrant,
  fixedAssignment,
  permittedProviders,
  releaseWithdrawal,
  usedProviders,
  validComparison,
  withdrawal,
} from '../../src/project.js';
import { accepted, type Accepted } from './support.js';

type Change = (config: Config) => void;

const editProject =
  (changes: Partial<Project>): Change =>
  ({ projects }) => {
    Object.assign(projects.sample, changes);
  };
const editEnvironment =
  (changes: Partial<Environment>): Change =>
  ({ environments }) => {
    Object.assign(environments?.web ?? {}, changes);
  };

test('a withdrawn grant stops an accepted task and a new default does not', () => {
  const cases: Record<string, [Change, boolean]> = {
    unchanged: [() => {}, true],
    defaults: [({ defaults }) => (defaults.concurrency = 3), true],
    'wider scope': [editProject({ allowed_paths: ['src', 'docs'] }), true],
    'more checks': [editProject({ checks: [['new'], ['node', '--test']] }), true],
    description: [editEnvironment({ description: '別の説明' }), true],
    'backend image': [({ backends }) => Object.assign(backends?.local ?? {}, { image: 'worker:next' }), true],
    project: [({ projects }) => delete projects.sample, false],
    branch: [editProject({ branch: 'release' }), false],
    source: [editProject({ source_paths: ['src'] }), false],
    'write scope': [editProject({ allowed_paths: ['docs'] }), false],
    check: [editProject({ checks: [['node', 'other']] }), false],
    'granted environments': [editProject({ environments: ['other'] }), false],
    'granted contexts': [editProject({ contexts: ['team'] }), false],
    'granted backends': [editProject({ backends: ['other'] }), false],
    image: [editEnvironment({ image: 'web:next' }), false],
    'conditional check': [editEnvironment({ checks_on_change: [{ paths: ['src'], command: ['x'] }] }), false],
    environment: [({ environments }) => delete environments?.web, false],
    memory: [({ backends }) => Object.assign(backends?.local ?? {}, { memory_mib: 4096 }), false],
    backend: [({ backends }) => delete backends?.local, false],
    context: [({ contexts }) => delete contexts?.base, false],
    agent: [({ agents }) => (agents.author = { provider: 'claude', model: 'other' }), false],
    reviewer: [({ agents }) => delete agents.reviewer, false],
    secret: [({ providers }) => (providers.claude.auth.secret = 'other-ref'), false],
    connection: [({ providers }) => delete providers.claude, false],
  };
  for (const [name, [change, expected]] of Object.entries(cases)) {
    const { config, task, pinned } = accepted();
    change(config);
    assert.equal(allowed(task, pinned, { config, revision: 0 }), expected, name);
    const live = { ...task, settings_revision: 1 };
    assert.equal(allowed(live, pinned, { config, revision: 2 }), expected, `${name}, live`);
  }
});

test('fixed settings refuse a task of another source', () => {
  const { config, task, pinned } = accepted();
  assert.equal(allowed({ ...task, settings_revision: 1 }, pinned, { config, revision: 0 }), false);
  assert.equal(allowed({ ...task, settings_revision: 0 }, pinned, { config, revision: 0 }), true);
});

test('an optional function has to stay granted once it was fixed', () => {
  const comparison = { command: ['/opt/probe'], input: '商品番号' };
  const functions: Partial<Project>[] = [
    { comparison },
    { overlap_observations: true },
    { collect_failures: true },
  ];
  for (const enabled of functions) {
    const { config, task, pinned } = accepted();
    const settings = { config, revision: 0 };
    Object.assign(pinned.project, enabled);
    assert.equal(allowed(task, pinned, settings), false, JSON.stringify(enabled));
    Object.assign(config.projects.sample, enabled);
    assert.equal(allowed(task, pinned, settings), true, JSON.stringify(enabled));
  }
  const { config, task, pinned } = accepted();
  pinned.project.comparison = comparison;
  config.projects.sample.comparison = { ...comparison, input: '別の入力' };
  assert.equal(allowed(task, pinned, { config, revision: 0 }), false);
});

test('a grant applies the environment without the page targets', () => {
  const { config, task, pinned } = accepted();
  config.projects.sample.pages = {};
  const grant = currentGrant(task, pinned, { config });
  assert.deepEqual(grant?.project.checks, [['node', '--test'], ['lint']]);
  assert.equal(grant?.project.pages, undefined);
  assert.equal(grant?.backend.image, 'web:stable');
  assert.equal(config.backends?.local.image, 'worker:dev');
});

test('only an answer may leave out the environments of a project', () => {
  const { config, task, pinned } = accepted();
  const answer: Task = { ...task, stage: 'respond' };
  delete pinned.environment;
  assert.equal(currentGrant(task, pinned, { config }), undefined);
  // A preparation without its fixed settings proves nothing, whatever the stage is.
  assert.equal(currentGrant(answer, pinned, { config }), undefined);
  for (const each of [task, answer]) {
    delete each.environment;
    delete each.input.environment;
  }
  assert.equal(currentGrant(task, pinned, { config }), undefined);
  assert.equal(currentGrant(answer, pinned, { config })?.backend.image, 'worker:dev');
  delete config.projects.sample.environments;
  assert.equal(currentGrant(task, pinned, { config })?.backend.image, 'worker:dev');
});

test('the image of the backend has to stay granted until an environment is chosen', () => {
  const { config, task, pinned } = accepted();
  const local = config.backends?.local;
  assert.ok(task.environment && local);
  const settings = { config, revision: 0 };
  task.stage = 'choose';
  task.environment.image = 'worker:dev';
  pinned.backend.image = 'worker:dev';
  assert.equal(allowed(task, pinned, settings), true);
  local.image = 'worker:next';
  assert.equal(allowed(task, pinned, settings), false);
  local.image = 'worker:dev';
  assert.equal(allowed(task, pinned, settings), true);
});

test('only the image for the backend of the task counts', () => {
  const cases: [Change, boolean][] = [
    [editEnvironment({ images: { other: 'web:other' }, tools: { node: '24' } }), true],
    [editEnvironment({ image: 'web:next', images: { local: 'web:stable' } }), true],
    [editEnvironment({ images: { local: 'web:next' } }), false],
    [editEnvironment({ image: '' }), false],
  ];
  for (const [index, [change, expected]] of cases.entries()) {
    const { config, task, pinned } = accepted();
    change(config);
    assert.equal(allowed(task, pinned, { config, revision: 0 }), expected, `${index + 1}`);
  }
});

test('an update may replace one shipped agent of a role by another', () => {
  const previous: Agent = { provider: 'claude', model: 'example-1', reasoning_effort: 'medium' };
  const next: Agent = { provider: 'claude', model: 'example-2', reasoning_effort: 'high' };
  const lead: Agent = { provider: 'claude', model: 'example-lead', reasoning_effort: 'high' };
  const other: Agent = { provider: 'codex', model: 'example-3', reasoning_effort: 'medium' };
  const custom: Agent = { provider: 'claude', model: 'custom' };
  const shipped = { author: [previous, next, other], lead: [lead] };
  const auth: Auth = { mode: 'api-key', secret: 'test-ref' };
  const cases: Record<string, [string, Agent, Agent, Partial<Auth>, boolean]> = {
    'new default': ['author', previous, next, {}, true],
    'unchanged custom agent': ['reviewer', custom, custom, {}, true],
    'unknown fixed agent': ['author', custom, next, {}, false],
    'unknown current agent': ['author', previous, custom, {}, false],
    'unknown effort': ['author', { ...previous, reasoning_effort: 'max' }, next, {}, false],
    'unknown turn limit': ['author', { ...previous, max_turns: 100 }, next, {}, false],
    'agent of another role': ['author', lead, next, {}, false],
    'role without agents': ['reviewer', previous, next, {}, false],
    'other provider': ['author', previous, other, {}, false],
    secret: ['author', previous, next, { secret: 'other-ref' }, false],
    mode: ['author', previous, next, { mode: 'subscription' }, false],
    address: ['author', previous, next, { base_url: 'https://other.example' }, false],
    region: ['author', previous, next, { region: 'us-east-1' }, false],
  };
  for (const [name, [role, agent, now, change, expected]] of Object.entries(cases)) {
    const config = {
      agents: { [role]: now },
      providers: { claude: { auth: { ...auth, ...change } }, codex: { auth } },
    };
    assert.equal(agentStands(config, role, { agent, auth }, shipped), expected, name);
    assert.equal(agentStands(config, role, undefined, shipped), false, name);
    assert.equal(agentStands(config, undefined, { agent, auth }, shipped), false, name);
  }
});

const codexAuth: Auth = { mode: 'subscription' };
const claudeAuth: Auth = { mode: 'api-key', secret: 'test-ref' };
const codexAgents: Config['agents'] = {
  lead: { provider: 'codex', model: 'codex-lead' },
  author: { provider: 'codex', model: 'codex-author' },
};
const claudeAgents: Config['agents'] = {
  lead: { provider: 'claude', model: 'claude-lead' },
  author: { provider: 'claude', model: 'claude-author' },
};

/** A task that was accepted while both providers were connected, or only Claude Code. */
function connected(both = true): Accepted {
  const { config, task, pinned } = accepted();
  config.providers = { codex: { auth: codexAuth }, claude: { auth: claudeAuth } };
  config.agents = codexAgents;
  config.alternates = claudeAgents;
  task.agent_names = { implement: 'author', decide: 'lead' };
  const codex = {
    implement: { agent: codexAgents.author, auth: codexAuth },
    decide: { agent: codexAgents.lead, auth: codexAuth },
  };
  const claude = {
    implement: { agent: claudeAgents.author, auth: claudeAuth },
    decide: { agent: claudeAgents.lead, auth: claudeAuth },
  };
  pinned.roles = both ? codex : claude;
  if (both) pinned.alternates = claude;
  // Cloned one by one, so that a change of the settings does not reach what was fixed.
  return { config: structuredClone(config), task, pinned: structuredClone(pinned) };
}

/** Leaves the settings as they are resolved with one connection only. */
function keepOnly(config: Config, provider: ProviderName): void {
  config.providers = { [provider]: config.providers[provider] };
  config.agents = provider === 'codex' ? codexAgents : claudeAgents;
  delete config.alternates;
}

function record(provider: ProviderName, code?: string): AttemptRecord {
  return {
    id: `${provider}-${code ?? 'accepted'}`,
    revision: 2,
    stage: 'implement',
    digest: 'd',
    agent: { provider, auth: 'subscription' },
    started: 0,
    ...(code !== undefined && { code }),
    usage: { status: 'undetailed' },
  };
}

test('both providers that were connected at intake are fixed, and Codex starts', () => {
  const { config, task, pinned } = connected();
  assert.deepEqual(permittedProviders(task, pinned, config), ['codex', 'claude']);
  assert.equal(fixedAssignment(pinned, 'implement')?.agent.model, 'codex-author');
  assert.equal(fixedAssignment(pinned, 'implement', 'claude')?.agent.model, 'claude-author');
  assert.deepEqual(fixedAssignment(pinned, 'implement', 'claude')?.auth, claudeAuth);
  // To divide the rest of the work belongs to the orchestrator.
  assert.equal(fixedAssignment(pinned, 'replan', 'claude')?.agent.model, 'claude-lead');
  assert.equal(fixedAssignment(pinned, 'verify'), undefined);
});

test('the provider whose result was accepted last comes first', () => {
  const { config, task, pinned } = connected();
  const orders: [AttemptRecord[], ProviderName[]][] = [
    [[], ['codex', 'claude']],
    [[record('codex', 'provider_quota')], ['codex', 'claude']],
    [
      [record('codex'), record('claude')],
      ['claude', 'codex'],
    ],
    [
      [record('claude'), record('codex', 'provider_auth')],
      ['claude', 'codex'],
    ],
    [
      [record('claude'), record('codex')],
      ['codex', 'claude'],
    ],
  ];
  for (const [attempts, expected] of orders) {
    assert.deepEqual(permittedProviders({ ...task, attempts }, pinned, config), expected);
  }
});

test('a provider that is connected after intake neither joins nor stops the task', () => {
  const { config, task, pinned } = connected(false);
  assert.deepEqual(permittedProviders(task, pinned, config), ['claude']);
  assert.equal(allowed(task, pinned, { config, revision: 0 }), true);
  assert.equal(fixedAssignment(pinned, 'implement', 'codex'), undefined);
  assert.equal(withdrawal(task, pinned, { config, revision: 0 }, ['codex']), 'revoked');
});

test('a connection that has worked must stay, and one that has not is only left out', () => {
  // What is known to have worked, the connection that is left, and whether the task goes on.
  const cases: [ProviderName[] | undefined, ProviderName, boolean][] = [
    [undefined, 'codex', true],
    [undefined, 'claude', false],
    [[], 'codex', true],
    [[], 'claude', true],
    [['codex'], 'codex', true],
    [['codex'], 'claude', false],
    [['claude'], 'claude', true],
    [['claude'], 'codex', false],
    [['codex', 'claude'], 'codex', false],
    [['codex', 'claude'], 'claude', false],
  ];
  for (const [used, left, expected] of cases) {
    const { config, task, pinned } = connected();
    keepOnly(config, left);
    const name = `${used?.join() ?? 'no record'}, ${left} is left`;
    assert.deepEqual(permittedProviders(task, pinned, config), [left], name);
    assert.equal(withdrawal(task, pinned, { config, revision: 0 }, used) === undefined, expected, name);
  }
  const { config, task, pinned } = connected();
  config.providers = {};
  assert.equal(withdrawal(task, pinned, { config, revision: 0 }, []), 'revoked');
});

test('another login or an unknown model of the other provider only takes that one away', () => {
  const changes: Change[] = [
    ({ providers }) => (providers.claude.auth.secret = 'other-ref'),
    ({ providers }) => (providers.claude.auth = { mode: 'subscription', secret: 'test-ref' }),
    ({ alternates = {} }) => (alternates.lead = { provider: 'claude', model: 'custom' }),
    ({ alternates = {} }) => delete alternates.author,
  ];
  for (const [index, change] of changes.entries()) {
    const { config, task, pinned } = connected();
    change(config);
    const settings = { config, revision: 0 };
    assert.deepEqual(permittedProviders(task, pinned, config), ['codex'], `${index + 1}`);
    assert.equal(withdrawal(task, pinned, settings, ['codex']), undefined, `${index + 1}`);
    assert.equal(withdrawal(task, pinned, settings, ['claude']), 'revoked', `${index + 1}`);
  }
});

test('only accepted results and running attempts count as work of a provider', () => {
  const running = (provider?: ProviderName): Attempt => ({
    spec: { id: 'running', image: 'worker', stage: 'observe', ttl_seconds: 60 },
    agent: provider && { provider, auth: 'subscription' },
    digest: 'd',
    started: 0,
    deadline: 1,
    created: true,
    confirmed: true,
    dispatched: true,
  });
  assert.equal(usedProviders({ active: running('codex') }), undefined);
  assert.deepEqual(usedProviders({ attempts: [] }), []);
  const attempts = [record('codex', 'provider_quota'), record('claude'), record('claude')];
  assert.deepEqual(usedProviders({ attempts }), ['claude']);
  // A verification has no agent.
  assert.deepEqual(usedProviders({ attempts, active: running() }), ['claude']);
  assert.deepEqual(usedProviders({ attempts, active: running(), peers: [running('codex')] }), [
    'claude',
    'codex',
  ]);
});

test('a step without an agent needs every permission but the connections', () => {
  const cases: Record<string, [Change, boolean]> = {
    connections: [(config) => Object.assign(config, { providers: {}, agents: {}, alternates: {} }), true],
    login: [({ providers }) => (providers.codex.auth = { mode: 'api-key', secret: 'other-ref' }), true],
    project: [({ projects }) => delete projects.sample, false],
    branch: [editProject({ branch: 'release' }), false],
    'write scope': [editProject({ allowed_paths: ['docs'] }), false],
    check: [editProject({ checks: [['node', 'other']] }), false],
    image: [editEnvironment({ image: 'web:next' }), false],
    backend: [({ backends }) => delete backends?.local, false],
    context: [({ contexts }) => delete contexts?.base, false],
  };
  for (const [name, [change, expected]] of Object.entries(cases)) {
    const { config, task, pinned } = connected();
    change(config);
    const settings = { config, revision: 0 };
    assert.equal(releaseWithdrawal(task, pinned, settings), expected ? undefined : 'revoked', name);
    assert.equal(withdrawal(task, pinned, settings), 'revoked', name);
  }
});

test('a comparison needs a fixed program and a description of its input', () => {
  assert.equal(validComparison({ command: ['/opt/probe', '--json'], input: '商品番号' }), true);
  assert.equal(validComparison({ command: ['probe'], input: '商品番号' }), false);
  assert.equal(validComparison({ command: ['/opt/../probe'], input: '商品番号' }), false);
  assert.equal(validComparison({ command: ['/opt/probe'], input: ' ' }), false);
});
