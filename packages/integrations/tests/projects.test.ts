import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type {
  ProjectGuidance,
  ProjectReading,
  ProjectRequest,
  ResolvedProject,
} from '@sacty/application/ports';
import type { Config, GitAccess, LocalGuidance } from '@sacty/contracts/config';
import type { ProjectFault, ProjectFaultCode } from '@sacty/contracts/project';

import { createProjects } from '../src/projects.js';
import type { ProjectOptions } from '../src/projects.js';
import { commit, git, setVariable, temporary } from './gitsource/support.js';
import type { Row } from './gitsource/support.js';

const registered = 'https://github.com/example/stock-context.git';
const warehouse = 'https://github.com/example/warehouse.git';
const login = 'env:SYNTHETIC';

interface Host {
  create: (name: string, rows: readonly Row[], branch?: string) => Promise<{ dir: string; head: string }>;
  /** The repository of each connection, and whether it received a login. */
  connections: () => Promise<string[]>;
}

/** Stands in for Git, only to find the repositories of the host in a directory of the test. */
async function serveHttps(t: TestContext): Promise<Host> {
  const root = await temporary(t);
  const [bin, served] = ['bin', 'served'].map((name) => join(root, name));
  for (const dir of [bin, served]) await mkdir(dir);
  const log = join(root, 'connections');
  await writeFile(log, '');
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  const script = `#!/bin/sh
if test "$GIT_ALLOW_PROTOCOL" = https; then
  printf '%s %s\\n' "$('${real}' config --get remote.origin.url)" "\${GIT_CONFIG_VALUE_0:+login}" >>'${log}'
  export GIT_ALLOW_PROTOCOL=file
fi
exec '${real}' -c 'url.file://${served}/.insteadOf=https://github.com/' "$@"
`;
  await writeFile(join(bin, 'git'), script, { mode: 0o755 });
  setVariable(t, 'PATH', `${bin}:${process.env.PATH ?? ''}`);
  return {
    async create(name, rows, branch = 'main') {
      const dir = join(served, 'example', `${name}.git`);
      await mkdir(dir, { recursive: true });
      git(dir, ['init', '-q', '--bare', '--template=', `--initial-branch=${branch}`]);
      git(dir, ['config', 'uploadpack.allowFilter', 'true']);
      return { dir, head: commit(dir, rows, branch) };
    },
    async connections() {
      const lines = (await readFile(log, 'utf8')).split('\n').filter((line) => line !== '');
      return [...new Set(lines.map((line) => line.trim()))].sort();
    },
  };
}

function settings(access?: GitAccess, changes: Partial<Config> = {}): Config {
  return {
    version: 1,
    defaults: {
      context: 'default',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      orchestrator: 'lead',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 1,
    },
    projects: {},
    registrations: { stock: registered },
    environments: { nodejs: { image: 'node', selectable_checks: [['node', '--test']] } },
    providers: {},
    agents: {},
    git_access: access,
    ...changes,
  };
}

function definition(context: string): Row {
  return ['100644', 'sacty.project.yaml', `version: 1\nname: 在庫管理\ncontext: ${context}\n`];
}

function targets(text: string): Row {
  return ['100644', 'repositories.yaml', `repositories:\n${text}`];
}

const web = `  web: {repository: "${warehouse}", allowed_paths: [src], checks: [[node, --test]]}\n`;
const rules: Row = ['100644', 'rules.md', '在庫数は推測しない'];
/** Grants everything that these tests use. */
const listed: GitAccess = { repositories: ['https://github.com/example/'] };

function read(config: Config, options: Partial<ProjectOptions> = {}, name = 'stock') {
  const secrets = (): Promise<string> => Promise.reject(new Error('No secret is needed'));
  return createProjects({ shared: false, secrets, ...options }).read(config, name);
}

function resolve(config: Config, request: ProjectRequest, options: Partial<ProjectOptions> = {}) {
  const secrets = (): Promise<string> => Promise.reject(new Error('No secret is needed'));
  return createProjects({ shared: false, secrets, ...options }).resolve(config, 'stock', request);
}

type Result = Awaited<ReturnType<typeof read> | ReturnType<typeof resolve>>;

function accepted<T extends ProjectReading | ResolvedProject>(result: T | Result): T {
  assert.equal(result.fault, undefined);
  return result as T;
}

function assertFault({ fault }: { fault?: ProjectFault }, code: ProjectFaultCode, text = ''): void {
  assert.ok(fault !== undefined);
  assert.equal(fault.code, code, fault.message);
  assert.ok(fault.message.includes(text), fault.message);
}

test('the definition and the guidance come from one commit, whatever the guidance is called', async (t) => {
  const host = await serveHttps(t);
  // Another spelling of the registered repository still means the same version.
  const context = '{format: sacty-v1, repo: "https://github.com/Example/stock-context", path: rules}';
  const { head } = await host.create('stock-context', [
    definition(context),
    targets(web),
    ['100644', 'rules/rules.md', '在庫数は推測しない'],
    ['100644', 'rules/skills/count/SKILL.md', '数える'],
    ['100755', 'rules/skills/count/scripts/count.sh', '#!/bin/sh\n'],
  ]);
  const reading = accepted<ProjectReading>(await read(settings(listed)));
  assert.equal(reading.definition.url, registered);
  assert.equal(reading.definition.commit, head);
  assert.equal(reading.definition.definition.name, '在庫管理');
  assert.deepEqual(reading.faults, {});

  const { guidance } = reading;
  assert.ok(guidance.fault === undefined);
  const { origins, record, stages, versions = [] } = guidance.snapshot;
  assert.deepEqual(origins, [registered]);
  assert.deepEqual(
    versions.map(({ origin, commit: version }) => [origin, version]),
    [
      ['builtin', ''],
      ['git', head],
    ],
  );
  assert.equal(stages.plan?.rules.at(-1)?.text, '在庫数は推測しない');
  assert.deepEqual(record?.scripts, ['skills/count/scripts/count.sh']);
  assert.ok(Object.hasOwn(guidance.pack ?? {}, 'skills/count/scripts/count.sh'));
  assert.ok(!JSON.stringify(guidance.snapshot).includes(Buffer.from('#!/bin/sh\n').toString('base64')));
});

test('guidance below the root needs a definition, and its absence is a warning about the layer', async (t) => {
  const host = await serveHttps(t);
  const files: Row[] = [
    ['100644', 'README.md', '説明'],
    ['100644', 'contexts/team/rules.md', '在庫数は推測しない'],
  ];
  await host.create('stock-context', files);
  await host.create('defined', [definition('{format: sacty-v1, path: contexts/team}'), ...files]);
  const registrations = { stock: registered, defined: 'https://github.com/example/defined.git' };
  const look = async (name: string) => {
    const reading = accepted<ProjectReading>(await read(settings(undefined, { registrations }), {}, name));
    assert.ok(reading.guidance.fault === undefined);
    const { record, stages, versions = [] } = reading.guidance.snapshot;
    return { applies: JSON.stringify(stages).includes('推測しない'), layer: versions.at(-1)?.name, record };
  };

  const bare = await look('stock');
  assert.equal(bare.applies, false);
  // The same name lets the preview and the history find the warning.
  assert.deepEqual(
    bare.record?.warnings.map(({ source }) => source),
    [bare.layer],
  );
  assert.match(bare.record?.warnings[0].message ?? '', /sacty\.project\.yaml/);

  const defined = await look('defined');
  assert.deepEqual([defined.applies, defined.record?.warnings], [true, []]);
});

test('guidance in the format kouba keeps its own rules', async (t) => {
  const host = await serveHttps(t);
  const { head } = await host.create('stock-context', [
    definition('{format: kouba, path: guide}'),
    ['100644', 'guide/README.md', '全体の決まり'],
    ['100644', 'guide/rules/stock.md', '在庫の決まり'],
    ['100644', 'guide/decisions/stock/old.md', '運用者が許していない決定'],
    ['100644', 'rules.md', '別の場所の決まり'],
  ]);
  const { guidance } = accepted<ProjectReading>(await read(settings()));
  assert.ok(guidance.fault === undefined);
  const { record, stages, versions = [] } = guidance.snapshot;
  assert.equal(record, undefined);
  assert.equal(guidance.pack, undefined);
  assert.deepEqual(stages.plan?.rules, [
    { source: 'stock/README.md', text: '全体の決まり' },
    { name: 'stock', source: 'stock/rules/stock.md', text: '在庫の決まり' },
  ]);
  assert.deepEqual(
    versions.map(({ commit: version, directory }) => [version, directory]),
    [[head, 'guide']],
  );
  assert.ok(!JSON.stringify(stages).includes('決定'));
});

test('work without a target never contacts the repository of the code', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(web), rules]);
  const resolved = accepted<ResolvedProject>(await resolve(settings(), { mode: 'research' }));
  assert.equal(resolved.project.source, 'notes');
  assert.equal(resolved.target, undefined);
  assert.deepEqual(await host.connections(), [registered]);
});

test('guidance that needs no login is noted, but not what the operator has granted', async (t) => {
  const host = await serveHttps(t);
  const shared = 'https://github.com/example/shared-rules.git';
  const tools = await host.create('shared-tools', [['100644', 'count/SKILL.md', '数える']]);
  const modules = '[submodule "skills/tools"]\n\tpath = skills/tools\n\turl = ../shared-tools.git\n';
  const common = await host.create('shared-rules', [rules, ['100644', 'README.md', '全体の決まり']]);
  const start: Row = ['100644', 'sacty-context.yaml', `extends: ${shared}\n`];
  const contexts: Record<string, Row[]> = {
    parent: [definition('{format: sacty-v1}'), start],
    submodule: [
      definition('{format: sacty-v1}'),
      ['100644', '.gitmodules', modules],
      ['160000', 'skills/tools', tools.head],
    ],
    repo: [definition(`{format: sacty-v1, repo: "${shared}"}`)],
    kouba: [definition(`{format: kouba, repo: "${shared}"}`)],
    own: [definition('{format: sacty-v1}'), rules],
  };
  const url = (name: string): string => `https://github.com/example/${name}.git`;
  const registrations = Object.fromEntries(Object.keys(contexts).map((name) => [name, url(name)]));
  for (const [name, rows] of Object.entries(contexts)) await host.create(name, rows);

  const secrets = (): Promise<string> => Promise.resolve('synthetic');
  const credentials = { 'github.com': login };
  const snapshot = async (name: string, access: GitAccess) => {
    const reading = await read(settings(access, { registrations }), { secrets }, name);
    const { guidance } = accepted<ProjectReading>(reading);
    assert.ok(guidance.fault === undefined, name);
    return guidance.snapshot;
  };
  for (const name of Object.keys(contexts)) {
    const open = await snapshot(name, { credentials });
    assert.equal(open.anonymous, name === 'own' ? undefined : true, name);
    const granted = await snapshot(name, { ...listed, credentials });
    assert.equal(granted.anonymous, undefined, name);
    // The note is about the access. It is no part of the guidance.
    assert.deepEqual([granted.digest, granted.origins], [open.digest, open.origins], name);
  }
  assert.equal((await snapshot('parent', { credentials })).versions?.[1].commit, common.head);
});

test('a granted target becomes a project at its default branch', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(web), rules]);
  const code = await host.create('warehouse', [['100644', 'src/a.js', '1']], 'trunk');
  const {
    commit: base,
    excluded,
    project,
    target,
  } = accepted<ResolvedProject>(await resolve(settings(listed), { mode: 'auto' }));
  assert.deepEqual([target, base, excluded], ['web', code.head, {}]);
  assert.deepEqual(project, {
    source: 'github',
    path: '',
    branch: 'trunk',
    github: 'example/warehouse',
    checks: [['node', '--test']],
    allowed_paths: ['src'],
    environments: ['nodejs'],
    max_files: 0,
    max_lines: 0,
    carry_corrections: true,
  });

  // An answer runs nothing, so it gets neither checks nor an environment.
  const asked = accepted<ResolvedProject>(await resolve(settings(listed), { mode: 'ask', target: 'web' }));
  assert.deepEqual([asked.project.branch, asked.project.checks], ['trunk', []]);
  assert.equal(asked.project.environments, undefined);
});

test('source paths limit every kind of work, and an error in them never opens the repository', async (t) => {
  const host = await serveHttps(t);
  const code = `repository: "${warehouse}", branch: main, checks: [[node, --test]]`;
  const rows =
    `  web: {${code}, source_paths: [src, test]}\n` +
    `  narrow: {${code}, source_paths: [src, test], allowed_paths: [src/a.js]}\n` +
    `  broken: {${code}, source_paths: [src], allowed_paths: [docs]}\n`;
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(rows), rules]);
  const config = settings(listed);
  for (const mode of ['plan', 'ask'] as const) {
    const scopes = async (target: string): Promise<(string[] | undefined)[]> => {
      const { project } = accepted<ResolvedProject>(await resolve(config, { mode, target }));
      return [project.source_paths, project.allowed_paths];
    };
    const sources = ['src', 'test'];
    assert.deepEqual(await scopes('web'), [sources, sources], mode);
    assert.deepEqual(await scopes('narrow'), [sources, ['src/a.js']], mode);
    assertFault(await resolve(config, { mode, target: 'broken' }), 'invalid', 'source_paths の範囲内');
  }
  assert.deepEqual(await host.connections(), [registered]);
});

test('only a change that an orchestrator decides on carries its corrections', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(web), rules]);
  await host.create('warehouse', [['100644', 'src/a.js', '1']]);
  const config = settings(listed);
  const carries = async (used: Config, mode: ProjectRequest['mode']): Promise<boolean | undefined> => {
    const { project } = accepted<ResolvedProject>(await resolve(used, { mode, target: 'web' }));
    return project.carry_corrections;
  };
  for (const mode of ['plan', 'quick', 'auto'] as const) assert.equal(await carries(config, mode), true, mode);
  for (const mode of ['ask', 'research', 'inspect'] as const) {
    assert.equal(await carries(config, mode), undefined, mode);
  }
  // Reviewers record no correction that a later decision could answer.
  const reviewed = settings(listed, { defaults: { ...config.defaults, orchestrator: undefined } });
  assert.equal(await carries(reviewed, 'plan'), undefined);
});

test('a target without a check is refused for a change but not for a question, as the preview says', async (t) => {
  const host = await serveHttps(t);
  const unlisted = 'https://git.example.org/team/app.git';
  const rows = `  web: {repository: "${warehouse}", branch: main}\n  app: {repository: "${unlisted}"}\n`;
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(rows), rules]);
  const config = settings(listed);
  const { environments: named, faults, read_only = {} } = accepted<ProjectReading>(await read(config));
  assert.deepEqual([Object.keys(faults), Object.keys(read_only), named], [['app'], ['web'], {}]);
  assertFault({ fault: read_only.web }, 'forbidden', '実行する検証がない');

  for (const mode of ['ask', 'research', 'epic', 'research-epic', 'page'] as const) {
    const { project, target } = accepted<ResolvedProject>(await resolve(config, { mode, target: 'web' }));
    assert.deepEqual([target, project.github, project.checks], ['web', 'example/warehouse', []], mode);
    assert.equal(project.environments, undefined);
    // A question does not replace the permission for the repository.
    assert.deepEqual(await resolve(config, { mode, target: 'app' }), { fault: faults.app }, mode);
  }
  for (const mode of ['inspect', 'plan', 'quick', 'auto', 'prepare'] as const) {
    assert.deepEqual(await resolve(config, { mode, target: 'web' }), { fault: read_only.web }, mode);
  }

  // The same definition permits a change as soon as the operator requires a check.
  const environments = { nodejs: { image: 'node', checks: [['node', '--test']] } };
  const checked = settings(listed, { environments });
  assert.deepEqual(accepted<ProjectReading>(await read(checked)).read_only, {});
  const changing = accepted<ResolvedProject>(await resolve(checked, { mode: 'plan', target: 'web' }));
  assert.deepEqual(changing.project.environments, ['nodejs']);
});

test('the preview names exactly the environments that a request can select', async (t) => {
  const host = await serveHttps(t);
  const target = `repository: "${warehouse}", branch: main, checks: [[node, --test]]`;
  const rows =
    `  web: {${target}, allowed_paths: [web]}\n` +
    `  api: {${target}, allowed_paths: [api], environments: [nodejs, gone]}\n`;
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(rows), rules]);
  const check = ['node', '--test'];
  const config = settings(listed, {
    environments: {
      full: { image: 'full', checks: [check] },
      bare: { image: 'bare' },
      nodejs: { image: 'node', selectable_checks: [check] },
    },
  });
  const { environments } = accepted<ProjectReading>(await read(config));
  // Without a list in the definition, the order of the settings counts.
  assert.deepEqual(environments, { web: ['full', 'nodejs'], api: ['nodejs'] });
  for (const [name, names] of Object.entries(environments ?? {})) {
    const { project } = accepted<ResolvedProject>(await resolve(config, { mode: 'plan', target: name }));
    assert.deepEqual(project.environments, names, name);
  }
});

test('the preview names the same repository on GitHub as a request, only for what can be changed', async (t) => {
  const host = await serveHttps(t);
  const elsewhere = 'https://git.example.org/team/app.git';
  const checks = 'branch: main, checks: [[node, --test]]';
  const rows =
    `  web: {repository: "https://github.com/Example/Warehouse.git", ${checks}}\n` +
    `  app: {repository: "${elsewhere}", ${checks}}\n` +
    `  docs: {repository: "https://github.com/example/docs.git", branch: main}\n`;
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(rows), rules]);
  const config = settings(listed);
  const { github } = accepted<ProjectReading>(await read(config));
  assert.deepEqual(github, { web: 'Example/Warehouse' });
  const { project } = accepted<ResolvedProject>(await resolve(config, { mode: 'plan', target: 'web' }));
  assert.equal(project.github, github?.web);

  // Both also agree on whether an environment has to fetch the code by itself.
  for (const checkouts of [undefined, { [warehouse]: '/synthetic/warehouse' }]) {
    const used = settings({ ...listed, checkouts });
    const { fetched } = accepted<ProjectReading>(await read(used));
    const { project: code } = accepted<ResolvedProject>(await resolve(used, { mode: 'plan', target: 'web' }));
    assert.deepEqual([fetched, code.source], checkouts === undefined ? [['web'], 'github'] : [[], 'local']);
  }
});

test('the preview and a request agree about every target with a local copy, also a read-only one', async (t) => {
  const host = await serveHttps(t);
  const docs = 'https://github.com/example/docs.git';
  const rows = `${web}  docs: {repository: "${docs}", branch: main}\n`;
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(rows), rules]);
  const look = async (checkouts?: Record<string, string>): Promise<string[] | undefined> => {
    const config = settings({ ...listed, checkouts });
    const { environments, fetched, github, local, inspect_only } = accepted<ProjectReading>(await read(config));
    assert.deepEqual(inspect_only, { docs: 'example/docs' });
    assert.equal(github?.docs, undefined);
    // Even a request without a target compares all of them, because the preview has shown them.
    const { access } = accepted<ResolvedProject>(await resolve(config, { mode: 'research' }));
    assert.deepEqual(access, { environments, fetched, github, local, inspect_only });
    assert.ok(!JSON.stringify(access).includes('synthetic'));
    return local;
  };
  assert.deepEqual(await look(), []);
  assert.deepEqual(await look({ [docs]: '/synthetic/docs' }), ['docs']);
  assert.deepEqual(await look({ [warehouse]: '/synthetic/warehouse' }), ['web']);
  // Nothing but the definition is read to find out.
  assert.deepEqual(await host.connections(), [registered]);
});

test('a login only goes to what the operator permits', async (t) => {
  const host = await serveHttps(t);
  const shared = 'https://github.com/example/shared-rules.git';
  const context = `{format: sacty-v1, repo: "${shared}"}`;
  await host.create('stock-context', [definition(context), targets(web)]);
  await host.create('shared-rules', [rules]);
  await host.create('warehouse', [['100644', 'src/a.js', '1']]);
  const asked: string[] = [];
  const secrets = async (reference: string): Promise<string> => {
    asked.push(reference);
    return 'synthetic';
  };
  const access: GitAccess = { credentials: { 'github.com': login } };
  accepted(await resolve(settings(access), { mode: 'research' }, { secrets }));
  assert.deepEqual(asked, [login]);
  assert.deepEqual(await host.connections(), [shared, `${registered} login`]);

  accepted(await resolve(settings({ ...access, ...listed }), { mode: 'auto' }, { secrets }));
  const granted = [registered, shared, warehouse].map((url) => `${url} login`);
  assert.deepEqual(await host.connections(), [shared, ...granted].sort());
});

test('what the operator does not permit is refused before a connection', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(web), rules]);
  await host.create('warehouse', [['100644', 'src/a.js', '1']]);
  // Without a list, not even public code is used, because later steps would use the login of the operator.
  for (const access of [{ repositories: [registered] }, undefined]) {
    const config = settings(access);
    for (const mode of ['auto', 'ask'] as const) {
      const refused = await resolve(config, { mode, target: 'web' });
      assertFault(refused, 'forbidden', warehouse);
      assertFault(refused, 'forbidden', 'git_access.repositories');
    }
    const { faults } = accepted<ProjectReading>(await read(config));
    assert.deepEqual(Object.keys(faults), ['web']);
  }
  assert.deepEqual(await host.connections(), [registered]);
  // Without a list, several people have no permission at all.
  assertFault(await read(settings(), { shared: true }), 'forbidden');
  assert.deepEqual(await host.connections(), [registered]);
});

test('a local copy replaces the connection to the code', async (t) => {
  const host = await serveHttps(t);
  const branch = `  web: {repository: "${warehouse}", branch: main, checks: [[node, --test]]}\n`;
  await host.create('stock-context', [definition('{format: sacty-v1}'), targets(branch), rules]);
  const access = { ...listed, checkouts: { [warehouse]: '/work/warehouse' } };
  const resolved = accepted<ResolvedProject>(await resolve(settings(access), { mode: 'auto' }));
  assert.deepEqual([resolved.project.source, resolved.project.path], ['local', '/work/warehouse']);
  assert.equal(resolved.commit, undefined);
  assert.deepEqual(await host.connections(), [registered]);
});

test('code next to the definition starts from the commit of the definition', async (t) => {
  const host = await serveHttps(t);
  const own = `  app: {repository: "https://github.com/example/stock-context", checks: [[node, --test]]}\n`;
  const { head } = await host.create('stock-context', [definition('{format: sacty-v1}'), targets(own), rules]);
  const resolved = accepted<ResolvedProject>(await resolve(settings(), { mode: 'auto' }));
  assert.equal(resolved.commit, head);
  assert.equal(resolved.definition.commit, head);
  assert.deepEqual(await host.connections(), [registered]);
});

test('each fault belongs to the one project and says what is wrong', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1, path: missing}'), rules]);
  await host.create('broken', [['100644', 'sacty.project.yaml', 'version: 2\n']]);
  await host.create('linked', [['120000', 'sacty.project.yaml', 'other.yaml']]);
  const url = (name: string): string => `https://github.com/example/${name}.git`;
  const config = settings(undefined, {
    registrations: { stock: registered, broken: url('broken'), linked: url('linked'), gone: url('gone') },
    registration_faults: { twice: { code: 'ambiguous', message: '同じ名前があります' } },
  });
  assertFault(await read(config, {}, 'broken'), 'invalid', 'sacty.project.yaml');
  assertFault(await read(config, {}, 'linked'), 'invalid', 'sacty.project.yaml');
  assertFault(await read(config, {}, 'gone'), 'unreachable', url('gone'));
  assertFault(await read(config, {}, 'twice'), 'ambiguous');
  assertFault(await read(config, {}, 'other'), 'unregistered');

  // The definition stays visible, but a request needs its guidance.
  const { guidance } = accepted<ProjectReading>(await read(config));
  assertFault(guidance, 'invalid', 'missing');
  assertFault(await resolve(config, { mode: 'research' }), 'invalid', 'missing');
});

async function write(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

/** The operator states where the guidance of the project "stock" is on this host. */
function placed(guidance: LocalGuidance, access: GitAccess): Config {
  return settings({ ...access, guidance: { stock: guidance } });
}

async function guidanceOf(config: Config): Promise<ProjectGuidance> {
  const { guidance } = accepted<ProjectReading>(await read(config));
  assert.ok(guidance.fault === undefined, guidance.fault?.message);
  return guidance;
}

const textsOf = ({ snapshot }: ProjectGuidance): string[] =>
  (snapshot.stages.plan?.rules ?? []).map(({ text }) => text);

test('guidance on this host takes the place of what the definition selects, as it is now', async (t) => {
  const host = await serveHttps(t);
  // Nobody has permitted this repository, and nothing may ask for it.
  const unused = '{format: sacty-v1, repo: "https://git.example.org/team/rules.git", ref: v1}';
  const { head } = await host.create('stock-context', [definition(unused), targets(web), rules]);
  assertFault(accepted<ProjectReading>(await read(settings())).guidance, 'forbidden', 'git.example.org');

  const root = await temporary(t);
  git(root, ['init', '-q', '--template=', '--initial-branch=main']);
  commit(root, [['100644', 'rules.md', 'コミットした規約']]);
  const script = 'skills/count/scripts/count.sh';
  await write(root, { 'rules.md': '編集中の規約', 'skills/count/SKILL.md': '数える', [script]: '#!/bin/sh\n' });
  await chmod(join(root, script), 0o755);

  const config = placed({ repo: root }, { directories: [root] });
  const reading = accepted<ProjectReading>(await read(config));
  assert.deepEqual([reading.definition.commit, reading.definition.definition.name], [head, '在庫管理']);
  const guidance = await guidanceOf(config);
  const { snapshot, pack = {} } = guidance;
  assert.deepEqual([snapshot.origins, snapshot.anonymous], [[root], undefined]);
  const own = snapshot.versions?.at(-1);
  assert.deepEqual([own?.name, own?.origin, own?.commit], ['手元の規約', 'local', '']);
  assert.equal(textsOf(guidance).at(-1), '編集中の規約');
  assert.ok(!textsOf(guidance).includes('在庫数は推測しない'));
  assert.deepEqual(snapshot.record?.scripts, [script]);
  assert.equal(pack[script].executable, true);

  // The name of the layer is what makes the preview and the history repeat the notice.
  const [notice] = snapshot.record?.warnings ?? [];
  assert.equal(notice.source, own?.name);
  assert.match(notice.message, /登録した Git で決まる規約の代わりに/);
  assert.ok(!JSON.stringify({ ...snapshot, origins: [] }).includes(root));

  const resolved = accepted<ResolvedProject>(await resolve(config, { mode: 'research' }));
  assert.deepEqual(resolved.guidance, guidance);
  assert.deepEqual(await host.connections(), [registered]);

  // A folder without Git works as well.
  const plain = await temporary(t);
  await write(plain, { 'contexts/team/rules/a.md': 'Git にない規約' });
  const folder = await guidanceOf(placed({ repo: plain, path: 'contexts/team' }, { directories: [plain] }));
  assert.equal(textsOf(folder).at(-1), 'Git にない規約');
});

test('a reference selects committed guidance on this host, and a branch before a tag', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1}'), rules]);
  const root = await temporary(t);
  const path = 'contexts/team';
  git(root, ['init', '-q', '--template=', '--initial-branch=main']);
  const tagged = commit(root, [['100644', `${path}/rules.md`, 'タグの規約']]);
  git(root, ['tag', 'stable']);
  const head = commit(root, [['100644', `${path}/rules.md`, 'ブランチの規約']], 'stable');
  await write(root, { [`${path}/rules.md`]: '編集中の規約' });

  const access = { directories: [root] };
  const look = async (): Promise<(string | undefined)[]> => {
    const guidance = await guidanceOf(placed({ repo: root, ref: 'stable', path }, access));
    const version = guidance.snapshot.versions?.at(-1);
    return [textsOf(guidance).at(-1), version?.commit, version?.ref, version?.directory];
  };
  assert.deepEqual(await look(), ['ブランチの規約', head, 'refs/heads/stable', path]);
  git(root, ['update-ref', '-d', 'refs/heads/stable']);
  assert.deepEqual(await look(), ['タグの規約', tagged, 'refs/tags/stable', path]);

  const { guidance } = accepted<ProjectReading>(await read(placed({ repo: root, ref: 'missing' }, access)));
  assertFault(guidance, 'invalid', '指定した版がありません');
});

test('only current content on this host can inherit from another place on it', async (t) => {
  const host = await serveHttps(t);
  const root = await temporary(t);
  const [child, committed, linked, outer, parent] = ['child', 'committed', 'linked', 'outer', 'parent'].map(
    (name) => join(root, name),
  );
  const url = (name: string): string => `https://github.com/example/${name}.git`;
  const inherit = (place: string): string => `extends: ${place}\n`;
  await write(root, {
    'child/sacty-context.yaml': inherit(parent),
    'linked/sacty-context.yaml': inherit(url('shared-rules')),
    'outer/sacty-context.yaml': inherit(url('escaping')),
    'parent/rules.md': '手元の親',
  });
  await mkdir(committed);
  git(committed, ['init', '-q', '--template=', '--initial-branch=main']);
  commit(committed, [['100644', 'sacty-context.yaml', inherit(parent)]]);
  const escape: Row = ['100644', 'sacty-context.yaml', inherit(parent)];
  await host.create('stock-context', [definition('{format: sacty-v1}'), escape]);
  await host.create('escaping', [escape]);
  await host.create('named', [definition(`{format: sacty-v1, repo: "${parent}"}`)]);
  await host.create('shared-rules', [rules]);

  const access = { ...listed, directories: [root] };
  const inherited = await guidanceOf(placed({ repo: child }, access));
  assert.equal(textsOf(inherited).at(-1), '手元の親');
  assert.deepEqual(inherited.snapshot.origins, [child, parent]);
  const remote = await guidanceOf(placed({ repo: linked }, access));
  assert.equal(textsOf(remote).at(-1), '在庫数は推測しない');
  assert.deepEqual(remote.snapshot.origins, [linked, url('shared-rules')]);

  // The parent is in a permitted directory each time, but Git leads to it.
  const refused = '手元の場所を参照できません';
  const configs = [
    placed({ repo: committed, ref: 'main' }, access),
    placed({ repo: outer }, access),
    settings(access),
  ];
  for (const config of configs) {
    assertFault(accepted<ProjectReading>(await read(config)).guidance, 'invalid', refused);
  }
  const named = settings(access, { registrations: { stock: url('named') } });
  assertFault(await read(named), 'invalid', 'context.repo');

  // A parent in Git needs the same permission as for any other project.
  const unlisted = placed({ repo: linked }, { directories: [root], repositories: [registered] });
  assertFault(accepted<ProjectReading>(await read(unlisted)).guidance, 'forbidden', url('shared-rules'));
});

test('guidance on this host that cannot be read stops one project, and Git never stands in for it', async (t) => {
  const host = await serveHttps(t);
  const other = 'https://github.com/example/other.git';
  await host.create('stock-context', [definition('{format: sacty-v1}'), rules]);
  await host.create('other', [definition('{format: sacty-v1}'), rules]);
  const [root, outside] = [await temporary(t), await temporary(t)];
  await write(root, { 'rules.md': '手元の規約' });
  await write(outside, { 'rules.md': '許可していない規約' });
  await symlink(outside, join(root, 'link'));
  const modules = join(root, 'modules');
  await mkdir(join(modules, 'skills/shared'), { recursive: true });
  git(modules, ['init', '-q', '--template=']);
  const submodule = `160000 ${'1'.repeat(40)}\tskills/shared\0`;
  git(modules, ['update-index', '-z', '--index-info'], submodule);

  const directories = [root];
  const registrations = { stock: registered, other };
  const cases: [guidance: LocalGuidance, access: GitAccess, code: ProjectFaultCode, text: string][] = [
    [{ repo: root }, {}, 'forbidden', '許可されていません'],
    [{ repo: outside }, { directories }, 'forbidden', '許可されていません'],
    [{ repo: join(root, 'link') }, { directories }, 'forbidden', '許可されていません'],
    [{ repo: root, path: 'link' }, { directories }, 'invalid', 'リンクの先は読みません'],
    [{ repo: root, path: 'gone' }, { directories }, 'invalid', 'フォルダーがありません'],
    [{ repo: join(root, 'gone') }, { directories }, 'unreachable', '見つかりません'],
    [{ repo: modules }, { directories }, 'invalid', 'サブモジュールが取り込まれていません'],
  ];
  const untouched = await read(settings(undefined, { registrations }), {}, 'other');
  accepted<ProjectReading>(untouched);
  for (const [local, access, code, text] of cases) {
    const config = { ...placed(local, access), registrations };
    const reading = accepted<ProjectReading>(await read(config));
    for (const refused of [reading.guidance, await resolve(config, { mode: 'research' })]) {
      assertFault(refused, code, text);
      assertFault(refused, code, '登録した Git の規約では代用しません');
      const message = refused.fault?.message ?? '';
      assert.ok(![root, outside].some((path) => message.includes(path)), message);
    }
    assert.deepEqual(await read(config, {}, 'other'), untouched);
  }

  // The other format is not read as if it were this one.
  await host.create('stock-context', [definition('{format: kouba}'), ['100644', 'README.md', '全体の決まり']]);
  const kouba = accepted<ProjectReading>(await read(placed({ repo: root }, { directories })));
  assertFault(kouba.guidance, 'invalid', 'sacty-v1 形式だけ');
});

test('an interruption is not a fault of the project', async (t) => {
  const host = await serveHttps(t);
  await host.create('stock-context', [definition('{format: sacty-v1}'), rules]);
  const secrets = (): Promise<string> => Promise.reject(new Error('No secret is needed'));
  const projects = createProjects({ shared: false, secrets });
  await assert.rejects(
    projects.read(settings(), 'stock', AbortSignal.abort()),
    (error) => error instanceof Error && error.name === 'AbortError',
  );
});
