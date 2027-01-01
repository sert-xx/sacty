import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { startProblems } from '@sacty/domain/job/start';

import { readCliRules } from '../src/cli-rules.js';
import { readDefinition } from '../src/definition.js';
import type { UsableDefinition } from '../src/definition.js';
import { createGitRules } from '../src/git-rules.js';
import { parseConfig } from '../src/load.js';
import { matchEnvironments, permitTarget, repositoryPermission } from '../src/permit.js';
import type { RepositoryPolicy } from '../src/permit.js';
import { draftFromExport } from '../src/project-export.js';
import { readRegistry } from '../src/registry.js';
import { chooseTarget } from '../src/target.js';

const files = {
  registry: 'config.yaml',
  settings: 'sacty-v2.yaml',
  project: 'project-context/sacty.project.yaml',
  repositories: 'project-context/repositories.yaml',
} as const;

const read = (path: string): Promise<string> => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
const example = (file: keyof typeof files): Promise<string> => read(`examples/git-project/${files[file]}`);

async function define(): Promise<UsableDefinition> {
  const [project, repositories] = await Promise.all([example('project'), example('repositories')]);
  const reading = readDefinition('stock', {
    project: Buffer.from(project),
    repositories: Buffer.from(repositories),
  });
  assert.ok(reading.definition, reading.fault?.message);
  return reading;
}

/** The URL that the example registers. */
async function register(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-git-project-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.yaml');
  await writeFile(file, await example('registry'));
  const registry = await readRegistry({ env: { SACTY_CONFIG: file }, settingsProjects: [], state: '' });
  assert.deepEqual([Object.keys(registry.registrations), registry.faults], [['stock'], {}]);
  const [registered] = Object.values(registry.registrations);
  return registered;
}

test('the example of a Git project works as a whole, alone and shared', async (t) => {
  const registered = await register(t);
  const { git_access: access, environments } = parseConfig(await example('settings'), '/srv');
  const { definition } = await define();
  assert.equal(definition.faults, undefined);
  for (const shared of [false, true]) {
    const policy = { access, registered, shared };
    assert.equal(repositoryPermission(registered, policy), 'granted');
    for (const [name, target] of Object.entries(definition.targets)) {
      // Permitted, and without a local copy that the example would have to mention.
      assert.deepEqual(permitTarget(target, policy), {}, name);
      const { environments: usable, fault } = matchEnvironments(target, environments);
      assert.deepEqual(usable, target.environments, fault?.message);
    }
  }
  // As the guide says, research needs no code, and the only target needs no name.
  assert.deepEqual(chooseTarget(definition, { mode: 'research' }), {});
  assert.deepEqual(chooseTarget(definition, { mode: 'plan' }), { target: 'web' });
});

test('a target of v1 needs a selected check in the example, but not where one always runs', async () => {
  const target = { scope: 'repo', target: 'https://github.com/example/warehouse' };
  const project = { name: '在庫管理', targets: [target] };
  const { files, notes, open } = draftFromExport(JSON.stringify({ sacty: 'project', version: 5, project }));
  assert.deepEqual(open, []);
  assert.match(notes[0], /検証（checks）は入れていません.*PR にする前に/);

  const settings = await example('settings');
  const use = (repositories: string, text = settings) => {
    const { definition, fault } = readDefinition('stock', {
      project: Buffer.from(files.project ?? ''),
      repositories: Buffer.from(repositories),
    });
    assert.ok(definition, fault?.message);
    return matchEnvironments(definition.targets.warehouse, parseConfig(text, '/srv').environments);
  };
  assert.match(use(files.repositories).fault?.message ?? '', /編集者が.*その対象の checks に/);
  const selected = `${files.repositories}    checks: [["node","--test"]]\n`;
  assert.ok(use(selected).environments?.includes('nodejs'));

  const always = `${settings}\nenvironments: {nodejs: {image: app:1, checks: [[node, --test]]}}\n`;
  assert.deepEqual(use(files.repositories, always).environments, ['nodejs']);
});

test('a registration alone permits its own repository, but no code of another one', async (t) => {
  const registered = await register(t);
  const { web } = (await define()).definition.targets;
  const alone: RepositoryPolicy = { access: undefined, registered, shared: false };
  assert.equal(repositoryPermission(registered, alone), 'granted');
  assert.deepEqual(permitTarget({ ...web, repository: registered }, alone), {});
  // Public guidance on the same host can be read, which is no permission for code.
  assert.equal(repositoryPermission(web.repository, alone), 'anonymous');

  const listed = (...repositories: string[]): RepositoryPolicy => ({ ...alone, access: { repositories } });
  const shared = { ...alone, shared: true };
  for (const policy of [alone, listed(registered), shared]) {
    const { fault } = permitTarget(web, policy);
    assert.equal(fault?.code, 'forbidden');
    assert.match(fault.message, /git_access\.repositories/);
  }
  // Several people need the list for the registration too, and a list has to include it.
  for (const policy of [shared, listed(web.repository)]) {
    assert.equal(repositoryPermission(registered, policy), 'denied');
  }
});

test('subagents of a CLI are reported as unused and stop nothing', () => {
  const layer = {
    name: 'team',
    files: {
      'agents/claude/agents/reviewer.md': null,
      'agents/codex/agents/reviewer.toml': null,
      'agents/codex/config.toml': '[agents.reviewer]\ndescription = "Reviews a change"\n',
    },
  };
  const { denials, warnings } = readCliRules([layer]);
  assert.deepEqual(denials, []);
  assert.deepEqual(
    warnings.map(({ source }) => source),
    ['team/agents/claude/agents', 'team/agents/codex/agents', 'team/agents/codex/config.toml'],
  );
});

test('a prohibition with braces stops Claude Code, and the two rules of the guide replace it', async () => {
  const guide = await read('docs/git-project.md');
  const problems = (...deny: string[]): string[] => {
    const files = { 'agents/claude/settings.json': JSON.stringify({ permissions: { deny } }) };
    const { denials } = readCliRules([{ name: 'team', files }]);
    const context = { denials, skills: {} };
    return startProblems({ agent: { provider: 'claude' }, stage: 'respond', context });
  };
  const braces = 'Read(**/*.{pem,key})';
  const separate = ['Read(**/*.pem)', 'Read(**/*.key)'];
  for (const rule of [braces, ...separate]) assert.ok(guide.includes(`\`${rule}\``), rule);
  assert.equal(problems(braces).length, 1);
  assert.deepEqual(problems(...separate), []);
});

test('a directory behind a link is only permitted while the link leads there', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sacty-git-project-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const [real, other, link] = ['real', 'other', 'link'].map((name) => join(base, name));
  await Promise.all([mkdir(real), mkdir(other)]);
  await symlink(real, link);
  // Tasks record the real path, and the same rules stay in use until a restart.
  const plain = createGitRules({ directories: [real] }, false);
  const linked = createGitRules({ directories: [link] }, false);
  const permitted = (): boolean[] => [plain, linked].map((rules) => rules.permitsDirectory(real));
  assert.deepEqual(permitted(), [true, true]);

  await rm(real, { recursive: true });
  assert.deepEqual(permitted(), [true, false]);
  await mkdir(real);
  assert.deepEqual(permitted(), [true, true]);

  await rm(link);
  await symlink(other, link);
  assert.deepEqual(permitted(), [true, false]);
});

test('the login in the example only has to be uncommented', async () => {
  const text = await example('settings');
  const enabled = text.replace(/^ {2}# (?=credentials:| {2}github\.com:)/gm, '  ');
  assert.equal(parseConfig(text, '/srv').git_access?.credentials, undefined);
  assert.deepEqual(parseConfig(enabled, '/srv').git_access?.credentials, {
    'github.com': 'env:GIT_READ_TOKEN',
  });
});

test('the guide shows the content of the example files', async () => {
  const guide = await read('docs/git-project.md');
  // Blocks in a list are indented, and comments differ between the guide and the files.
  const plain = (text: string): string =>
    text
      .split('\n')
      .filter((line) => !/^\s*(?:#|$)/.test(line))
      .join('\n');
  const blocks = [...guide.matchAll(/^( *)```yaml\n([\s\S]*?)^ *```$/gm)].map(([, indent = '', text = '']) =>
    plain(text.replaceAll(new RegExp(`^${indent}`, 'gm'), '')),
  );
  for (const file of Object.keys(files) as (keyof typeof files)[]) {
    assert.ok(blocks.includes(plain(await example(file))), files[file]);
  }
});
