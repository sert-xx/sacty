import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Backend, Config } from '@sacty/contracts/config';
import type { FixedDefinition, ProjectFault } from '@sacty/contracts/project';
import type { ContextSnapshot, NewInput } from '@sacty/contracts/task';

import { isApplicationError, type ApplicationErrorCode } from '../src/errors.js';
import type { ProjectReading, ProjectRequest, Projects, ResolvedProject, TargetAccess } from '../src/ports.js';
import { isRegistered, openProject, previewProject } from '../src/projects.js';
import { pack, packed } from './pack-support.js';

const invalid: ProjectFault = { code: 'invalid', message: '定義に不備があります' };
const unreachable: ProjectFault = { code: 'unreachable', message: '取得元に接続できません' };

function settings(changes: Partial<Config> = {}): Config {
  return {
    version: 1,
    defaults: {
      context: 'default',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 1,
    },
    projects: {},
    registrations: { stock: 'https://git.example.invalid/team/stock.git' },
    providers: {},
    agents: {},
    ...changes,
  };
}

function definitionAt(commit: string, digest = 'definition'): FixedDefinition {
  return {
    url: 'https://git.example.invalid/team/stock.git',
    commit,
    digest,
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: {},
    },
  };
}

function guidance(digest = 'guidance'): ContextSnapshot {
  return { stages: {}, digest, versions: [], origins: ['https://git.example.invalid/private/rules.git'] };
}

interface Answers {
  reading?: Partial<ProjectReading>;
  resolved?: Partial<ResolvedProject>;
  fault?: ProjectFault;
}

function projects(answers: Answers = {}): { projects: Projects; requests: ProjectRequest[] } {
  const { fault, reading, resolved } = answers;
  const requests: ProjectRequest[] = [];
  const project = { source: 'notes', path: '', branch: '', checks: [], max_files: 0, max_lines: 0 } as const;
  const common = { definition: definitionAt('one'), guidance: { snapshot: guidance() } };
  return {
    requests,
    projects: {
      read: async () => (fault ? { fault } : { ...common, warnings: [], faults: {}, ...reading }),
      resolve: async (_config, _name, request) => {
        requests.push(request);
        return fault ? { fault } : { ...common, project: { ...project, checks: [] }, ...resolved };
      },
    },
  };
}

function refuses(code: ApplicationErrorCode, message = ''): (error: unknown) => boolean {
  return (error) => isApplicationError(error, code) && error.message.includes(message);
}

test('a registration with an error still decides about its name', () => {
  const config = settings({ registration_faults: { broken: invalid } });
  assert.equal(isRegistered(config, 'stock'), true);
  assert.equal(isRegistered(config, 'broken'), true);
  assert.equal(isRegistered(config, 'other'), false);
  assert.equal(isRegistered(settings({ registrations: undefined }), 'constructor'), false);
});

test('a preview shows the guidance without the places it was read from', async () => {
  const reading = { warnings: ['使わないファイル'], faults: { web: invalid } };
  const { preview, warnings } = await previewProject(projects({ reading }), settings(), 'stock');
  assert.deepEqual(warnings, ['使わないファイル']);
  assert.equal(preview.commit, 'one');
  assert.deepEqual(preview.faults, { web: invalid });
  assert.deepEqual(preview.context, { digest: 'guidance', stages: {}, versions: [] });
  assert.ok(!JSON.stringify(preview).includes('private/rules'));
});

test('a preview keeps what can only be read apart from what cannot be used', async () => {
  const limited: ProjectFault = { code: 'forbidden', message: '使える作業環境がありません' };
  const reading = { faults: { web: invalid }, read_only: { api: limited } };
  const { preview } = await previewProject(projects({ reading }), settings(), 'stock');
  assert.deepEqual([preview.faults, preview.read_only], [{ web: invalid }, { api: limited }]);

  const none = await previewProject(projects({ reading: { read_only: {} } }), settings(), 'stock');
  assert.ok(!('faults' in none.preview) && !('read_only' in none.preview));
});

test('a preview names the environments to select from, which the confirmed content does not cover', async () => {
  const look = async (environments: Record<string, string[]>) =>
    (await previewProject(projects({ reading: { environments } }), settings(), 'stock')).preview;
  const some = await look({ web: ['nodejs', 'go'] });
  assert.deepEqual(some.environments, { web: ['nodejs', 'go'] });
  const none = await look({});
  assert.ok(!('environments' in none));
  // The operator can register another one without a change of the definition.
  assert.equal(some.preview, none.preview);
});

test('a preview names every usable target on GitHub, whose changes become drafts by themselves', async () => {
  const connected = settings({
    providers: { codex: { auth: { mode: 'subscription' } } },
    agents: { lead: { provider: 'codex' } },
    backends: { local: { kind: 'docker', image: 'worker:1' } },
  });
  const look = async (config: Config, github?: Record<string, string>) =>
    (await previewProject(projects({ reading: { github } }), config, 'stock')).preview;
  const github = { web: 'example/web', api: 'example/api' };
  assert.deepEqual((await look(connected, github)).pr_first, github);
  // A target elsewhere is not in this list, and its changes stay patches.
  for (const none of [undefined, {}]) assert.ok(!('pr_first' in (await look(connected, none))));

  // The examples of a demo are never published by themselves.
  const demo = { ...connected, backends: { local: { kind: 'docker', image: 'sacty-v2-demo:1' } as const } };
  assert.ok(!('pr_first' in (await look(demo, github))));
});

test('beside a real target, one whose environments only run the demo is not named for a draft', async () => {
  const config = settings({
    providers: { codex: { auth: { mode: 'subscription' } } },
    agents: { lead: { provider: 'codex' } },
    backends: { local: { kind: 'docker', image: 'worker:1' } },
    environments: { node: { image: 'node:1' }, sample: { image: 'sacty-v2-demo:1' } },
  });
  const reading = {
    github: { web: 'example/web', api: 'example/api' },
    environments: { web: ['sample', 'node'], api: ['sample'] },
  };
  const { preview } = await previewProject(projects({ reading }), config, 'stock');
  assert.deepEqual(preview.pr_first, { web: 'example/web' });
});

test('a target that no backend accepts is not named for a draft', async () => {
  const separate: Backend = { kind: 'docker', image: 'worker:1' };
  const shared: Backend = { ...separate, workspace: 'task' };
  const look = async (reading: Partial<ProjectReading>, backends: Record<string, Backend>) => {
    const config = settings({
      providers: { codex: { auth: { mode: 'subscription' } } },
      agents: { lead: { provider: 'codex' } },
      backends,
    });
    return (await previewProject(projects({ reading }), config, 'stock')).preview.pr_first;
  };
  const github = { web: 'example/web', api: 'example/api' };
  // Only a shared environment can fetch the code. A local copy reaches every backend.
  const reading = { github, fetched: ['web'] };
  assert.deepEqual(await look(reading, { local: separate }), { api: 'example/api' });
  assert.deepEqual(await look(reading, { local: separate, shared }), github);

  // The files of a skill also need a shared one, wherever the code is.
  const snapshot = { ...guidance(), stages: { implement: packed(pack).material } };
  const skilled = { github, guidance: { snapshot } };
  assert.equal(await look(skilled, { local: separate }), undefined);
  assert.deepEqual(await look(skilled, { local: separate, shared }), github);
});

test('a preview repeats a warning about a whole layer, but not those about its files', async () => {
  const name = 'https://git.example.invalid/team/stock.git';
  const snapshot: ContextSnapshot = {
    ...guidance(),
    versions: [{ name, origin: 'git', ref: 'refs/heads/main', commit: 'one', digest: 'layer' }],
    record: {
      format: 'sacty-v1',
      reader: 1,
      items: [],
      warnings: [
        { source: name, message: '規約がありません' },
        { source: `${name}/mcp.yaml`, message: 'この接続は使いません' },
      ],
    },
  };
  const ports = projects({ reading: { guidance: { snapshot } } });
  const { preview, warnings } = await previewProject(ports, settings(), 'stock');
  assert.deepEqual(warnings, [`${name}: 規約がありません`]);
  assert.deepEqual(preview.context?.record, snapshot.record);
});

test('guidance with an error does not hide the definition, but refuses a request', async () => {
  const ports = projects({ reading: { guidance: { fault: invalid } } });
  const { preview } = await previewProject(ports, settings(), 'stock');
  assert.equal(preview.definition.name, '在庫管理');
  assert.equal(preview.context, undefined);
  assert.deepEqual(preview.context_fault, invalid);
  await assert.rejects(
    openProject(projects({ fault: invalid }), settings(), { project: 'stock' }),
    refuses('scope', invalid.message),
  );
});

test('a connection that failed is not reported as a mistake of the person', async () => {
  const ports = projects({ fault: unreachable });
  await assert.rejects(previewProject(ports, settings(), 'stock'), refuses('external', unreachable.message));
  await assert.rejects(openProject(ports, settings(), { project: 'stock' }), refuses('external'));
});

test('a request only repeats a preview while the definition and the guidance are the same', async () => {
  const { preview } = await previewProject(projects(), settings(), 'stock');
  const input = { project: 'stock', preview: preview.preview };
  // A commit that changed neither of them is no reason to look again.
  const moved = projects({ resolved: { definition: definitionAt('two') } });
  assert.equal((await openProject(moved, settings(), input)).definition.commit, 'two');

  for (const resolved of [
    { definition: definitionAt('one', 'changed') },
    { guidance: { snapshot: guidance('changed') } },
  ]) {
    await assert.rejects(openProject(projects({ resolved }), settings(), input), refuses('conflict', '更新'));
  }
});

test('a request only repeats a preview while the same AIs can receive it', async () => {
  const codex = settings({
    providers: { codex: { auth: { mode: 'subscription' } } },
    agents: { lead: { provider: 'codex' } },
  });
  const both = settings({
    ...codex,
    providers: { ...codex.providers, claude: { auth: { mode: 'api-key', secret: 'env:PRIVATE_KEY' } } },
    alternates: { lead: { provider: 'claude' } },
  });
  const { preview } = await previewProject(projects(), codex, 'stock');
  assert.deepEqual(preview.recipients, [{ provider: 'codex', auth: 'subscription' }]);
  const input = { project: 'stock', preview: preview.preview };
  await openProject(projects(), codex, input);
  await assert.rejects(openProject(projects(), both, input), refuses('conflict', 'AI の送信先'));

  const { preview: joined } = await previewProject(projects(), both, 'stock');
  assert.ok(!JSON.stringify(joined).includes('PRIVATE_KEY'));
  const repeated = { ...input, preview: joined.preview };
  await openProject(projects(), both, repeated);
  // One of them was disconnected, or its login is of another kind now.
  await assert.rejects(openProject(projects(), codex, repeated), refuses('conflict'));
  const key = { auth: { mode: 'api-key', secret: 'env:PRIVATE_KEY' } } as const;
  const billed = settings({ ...codex, providers: { codex: key } });
  await assert.rejects(openProject(projects(), billed, input), refuses('conflict'));
});

test('a preview names the targets that are read from a local copy, and nothing if there is none', async () => {
  const look = async (local?: string[]) =>
    (await previewProject(projects({ reading: { local } }), settings(), 'stock')).preview;
  assert.deepEqual((await look(['web'])).local, ['web']);
  for (const none of [undefined, []]) assert.ok(!('local' in (await look(none))));
});

test('a request only repeats a preview while its targets are read and published in the same way', async () => {
  const config = settings({
    providers: { codex: { auth: { mode: 'subscription' } } },
    agents: { lead: { provider: 'codex' } },
    backends: { local: { kind: 'docker', image: 'worker:1', workspace: 'task' } },
    environments: { node: { image: 'node:1' }, sample: { image: 'sacty-v2-demo:1' } },
  });
  const access: TargetAccess = {
    environments: { web: ['node'] },
    github: { web: 'example/web' },
    fetched: ['web'],
    local: [],
  };
  const { preview } = await previewProject(projects({ reading: access }), config, 'stock');
  assert.deepEqual(preview.pr_first, { web: 'example/web' });

  const input = { project: 'stock', preview: preview.preview };
  const open = (changes: TargetAccess, request: NewInput = input) =>
    openProject(projects({ resolved: { access: { ...access, ...changes } } }), config, request);
  await open({});
  // Another choice of a real environment changes neither the place nor the destination.
  await open({ environments: { web: ['node', 'sample'] } });

  const changed: TargetAccess[] = [
    { fetched: [], local: ['web'] },
    { github: { web: 'example/other' } },
    { github: {} },
    // Only the demo is left, so no draft would follow by itself.
    { environments: { web: ['sample'] } },
  ];
  for (const changes of changed) {
    await assert.rejects(open(changes), refuses('conflict', '確認した後に更新されました'));
    // A command that repeats no preview has nothing to compare.
    await open(changes, { project: 'stock' });
  }
});

test('what was confirmed for a project of the settings is asked again once Git defines it', async () => {
  const ports = projects();
  const input: NewInput = { project: 'stock', preview: 'f'.repeat(64) };
  await assert.rejects(
    openProject(ports, settings(), { ...input, context: 'default' }),
    refuses('conflict', '確認し直し'),
  );
  // The rules that it names already tell the difference, so Git is not asked.
  assert.deepEqual(ports.requests, []);
  await assert.rejects(openProject(ports, settings(), input), refuses('conflict', '更新'));
});

test('the definition selects the guidance, and the settings select the default mode', async () => {
  const ports = projects();
  const input = { project: 'stock', target: 'web', issue: 3 };
  await assert.rejects(
    openProject(ports, settings(), { ...input, context: 'other' }),
    refuses('scope', '規約'),
  );
  assert.deepEqual(ports.requests, []);

  // A lesson repeats the context of its task, which is the name of the project.
  await openProject(ports, settings(), { ...input, context: 'stock' });
  const orchestrated = settings();
  orchestrated.defaults.orchestrator = 'lead';
  await openProject(ports, orchestrated, input);
  assert.deepEqual(
    ports.requests.map(({ mode, target, issue }) => ({ mode, target, issue })),
    [
      { mode: 'auto', target: 'web', issue: 3 },
      { mode: 'ask', target: 'web', issue: 3 },
    ],
  );
});
