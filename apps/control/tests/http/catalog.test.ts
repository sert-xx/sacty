import assert from 'node:assert/strict';
import { test } from 'node:test';

import { identifyDirect } from '@sacty/application/projects';
import { describeRuns } from '@sacty/application/runs';
import { standardConfig } from '@sacty/config/load';
import type { Config, Project } from '@sacty/contracts/config';

import { createCatalog } from '../../src/http/catalog.js';
import { localHeaders, service, start } from './support.js';

const config: Config = {
  version: 1,
  database: { driver: 'postgres', dsn: 'env:PRIVATE_DSN' },
  defaults: {
    context: 'plain',
    backend: 'local',
    agent: 'private-author',
    plan_agent: 'private-author',
    review_agent: 'private-author',
    orchestrator: 'lead',
    timeout_seconds: 60,
    concurrency: 2,
    max_reworks: 1,
  },
  projects: {
    app: {
      path: '/private/app',
      branch: 'main',
      checks: [['private-command']],
      max_files: 12,
      max_lines: 400,
      pages: {
        guide: {
          provider: 'notion',
          title: 'private-title',
          parent: 'private-parent',
          site: '',
          space: '',
          email: '',
          secret: 'env:PRIVATE_PAGE',
          mock_url: '',
        },
      },
    },
    remote: {
      source: 'github',
      path: '',
      github: 'example/remote',
      branch: 'main',
      checks: [],
      source_paths: ['src'],
      allowed_paths: ['src/app'],
      contexts: ['team'],
      environments: ['node'],
      max_files: 0,
      max_lines: 0,
    },
    notes: { source: 'notes', path: '', branch: '', checks: [], max_files: 0, max_lines: 0 },
  },
  contexts: {
    team: { git: [{ name: 'team', path: '/private/rules', ref: 'refs/heads/main' }] },
    child: { extends: ['team'] },
    plain: { layers: ['/private/layer'] },
  },
  providers: { codex: { auth: { mode: 'api-key', secret: 'env:PRIVATE_KEY' } } },
  agents: { 'private-author': { provider: 'codex' } },
  environments: { node: { image: `private-registry/node@sha256:${'a'.repeat(64)}` } },
  backends: {
    local: { kind: 'docker', image: 'sacty-v2-demo:dev', network: 'private-network' },
    shared: { kind: 'manager', image: 'private-image', workspace: 'task', base_url: 'https://private.test' },
  },
};

test('the catalog contains the choices, with the defaults filled in', () => {
  const { projects, ...common } = createCatalog(config, true);
  assert.deepEqual(common, {
    backends: { local: { kind: 'docker', demo: true }, shared: { kind: 'manager', demo: false } },
    recipients: [{ provider: 'codex', auth: 'api-key' }],
    context: 'plain',
    backend: 'local',
    concurrency: 2,
    max_reworks: 1,
    orchestrator: 'lead',
    manage: true,
    git_profiles: ['child', 'team'],
  });
  assert.deepEqual(projects.app, {
    preview: identifyDirect(config, 'app', config.projects.app),
    environments: [],
    pages: ['guide'],
    source: '',
    branch: 'main',
    github: '',
    contexts: ['child', 'plain', 'team'],
    backends: ['local', 'shared'],
    runs: describeRuns(config, config.projects.app),
    source_paths: [],
    allowed_paths: [],
    max_files: 12,
    max_lines: 400,
  });
  assert.equal(projects.notes.source, 'notes');
});

test('a project on GitHub offers only the backends that can fetch it', () => {
  const { remote } = createCatalog(config, true).projects;
  assert.deepEqual(remote, {
    preview: identifyDirect(config, 'remote', config.projects.remote),
    environments: ['node'],
    pages: [],
    source: 'github',
    branch: 'main',
    github: 'example/remote',
    pr_first: true,
    contexts: ['team'],
    backends: ['shared'],
    runs: describeRuns(config, config.projects.remote),
    source_paths: ['src'],
    allowed_paths: ['src/app'],
    max_files: 0,
    max_lines: 0,
  });
});

test('the value to confirm a project with follows what its entry shows, and no private place', () => {
  const look = (changes: Partial<Project> = {}): string | undefined => {
    const app = { ...config.projects.app, ...changes };
    return createCatalog({ ...config, projects: { ...config.projects, app } }, true).projects.app.preview;
  };
  const shown = look();
  assert.match(shown ?? '', /^[0-9a-f]{64}$/);
  const unseen: Partial<Project>[] = [{ path: '/private/other' }, { checks: [] }, { pages: undefined }];
  for (const changes of unseen) assert.equal(look(changes), shown, JSON.stringify(changes));
  const seen: Partial<Project>[] = [
    { branch: 'next' },
    { github: 'example/app' },
    { source_paths: ['src'] },
    { allowed_paths: ['src'] },
    { max_lines: 90 },
  ];
  for (const changes of seen) assert.notEqual(look(changes), shown, JSON.stringify(changes));
});

test('a change becomes a draft by itself wherever the project names a repository on GitHub', () => {
  const { projects } = config;
  const connected: Config = {
    ...config,
    projects: {
      ...projects,
      linked: { ...projects.app, github: 'example/linked' },
      // Documents never lead to a change, whatever else is written there.
      notes: { ...projects.notes, github: 'example/remote' },
    },
  };
  const drafting = (settings: Config) =>
    Object.entries(createCatalog(settings, true).projects)
      .filter(([, { pr_first }]) => pr_first)
      .map(([name, { github }]) => [name, github]);
  assert.deepEqual(drafting(connected), [
    ['remote', 'example/remote'],
    ['linked', 'example/linked'],
  ]);
  // What is left of the former list neither permits nor prevents anything.
  for (const list of [[], ['example/unrelated']]) {
    assert.deepEqual(drafting({ ...connected, pr_first: list } as Config), drafting(connected));
  }
  // The answers of the demo are never published, whatever the other projects use.
  const trial = { ...projects.app, github: 'example/trial', backends: ['local'] };
  const mixed: Config = { ...connected, projects: { ...connected.projects, trial } };
  assert.deepEqual(drafting(mixed), drafting(connected));
  const demo: Config = { ...connected, backends: { local: { kind: 'docker', image: 'sacty-v2-demo:dev' } } };
  assert.deepEqual(drafting(demo), []);
});

test('each backend names the environments that only run the demo there', () => {
  const remote = `registry.test/sacty-v2-demo@sha256:${'a'.repeat(64)}`;
  const environments = {
    node: { image: 'node:1', images: { shared: remote } },
    sample: { image: 'sacty-v2-demo:dev' },
  };
  const { backends } = createCatalog({ ...config, environments }, true);
  assert.deepEqual(backends.local, { kind: 'docker', demo: true, demo_environments: ['sample'] });
  // A remote backend cannot run the image of the other one, so that is no choice there.
  assert.deepEqual(backends.shared, { kind: 'manager', demo: false, demo_environments: ['node'] });
});

test('nothing private is part of the catalog', () => {
  assert.doesNotMatch(JSON.stringify(createCatalog(config, true)), /private/i);
});

test('both AI connections are listed in the order to try them, with nothing but their kind', () => {
  const claude = { auth: { mode: 'bedrock', secret: 'env:PRIVATE_AWS', region: 'private-region' } } as const;
  const both: Config = {
    ...config,
    providers: { claude, ...config.providers },
    alternates: { 'private-author': { provider: 'claude', model: 'private-model' } },
  };
  const catalog = createCatalog(both, true);
  assert.deepEqual(catalog.recipients, [
    { provider: 'codex', auth: 'api-key' },
    { provider: 'claude', auth: 'bedrock' },
  ]);
  assert.doesNotMatch(JSON.stringify(catalog), /private/i);
  // Settings without an AI differ from an earlier service, which has no such field.
  assert.deepEqual(createCatalog(standardConfig(), true).recipients, []);
});

test('the prices of the control process are not part of the catalog', () => {
  const rates = { input: 0.8125 };
  const common = { codex: { 'private-model': { rates, overridden: true as const } }, claude: {} };
  const pricing = { edition: 'private-edition', sources: {}, common, backends: { local: common } };
  assert.deepEqual(createCatalog({ ...config, pricing }, true), createCatalog(config, true));
});

test('without administration, no editable context is listed', () => {
  const { manage, git_profiles } = createCatalog(config, false);
  assert.deepEqual([manage, git_profiles], [false, []]);
});

test('minimal settings give empty choices instead of missing fields', () => {
  const minimal: Config = {
    ...config,
    defaults: { ...config.defaults, orchestrator: undefined },
    projects: { app: config.projects.app },
    contexts: undefined,
    backends: undefined,
  };
  const catalog = createCatalog(minimal, true);
  assert.deepEqual([catalog.backends, catalog.git_profiles, catalog.orchestrator], [{}, [], '']);
  assert.deepEqual([catalog.projects.app.contexts, catalog.projects.app.backends], [[], []]);
});

test('registered projects are listed with their URL or the reason why they cannot be used', () => {
  const url = 'https://github.com/example/project-context.git';
  const fault = { code: 'ambiguous', message: '同じ名前が2か所にあります' } as const;
  // The settings that apply without a file.
  const registrations = { sacty: url };
  const catalog = createCatalog(
    { ...standardConfig(), registrations, registration_faults: { shop: fault } },
    true,
  );
  assert.deepEqual(catalog.registered, { sacty: { url }, shop: { fault } });
  assert.deepEqual([catalog.projects, catalog.git_profiles], [{}, []]);
  assert.deepEqual([catalog.backend, catalog.context], ['local', 'default']);
  assert.deepEqual(catalog.backends, { local: { kind: 'docker', demo: false } });

  const access = { directories: ['/private/rules'], credentials: { 'github.com': 'env:PRIVATE_GIT' } };
  const text = JSON.stringify(createCatalog({ ...config, registrations, git_access: access }, true));
  assert.doesNotMatch(text, /private/i);
});

test('a registration that the operator does not permit is explained without a preview', () => {
  const registrations = { listed: 'https://git.example.org/a', other: 'https://git.example.org/b' };
  const git = { permission: (url: string) => (url.endsWith('/a') ? 'granted' : 'denied') } as const;
  const { registered = {} } = createCatalog({ ...config, registrations }, true, { git });
  assert.deepEqual(registered.listed, { url: registrations.listed });
  assert.equal(registered.other.url, registrations.other);
  assert.equal(registered.other.fault?.code, 'forbidden');
  assert.match(registered.other.fault.message, /git_access\.repositories/);
});

test('the console receives the catalog of the current settings', async (t) => {
  const current = async () => ({ config, revision: 1 });
  const send = await start(t, { service: service({ current }) });
  const reply = await send({ line: 'GET /api/catalog', headers: localHeaders });
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.body), createCatalog(config, true));
});
