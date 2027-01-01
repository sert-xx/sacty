import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Pinned } from '@sacty/contracts/task';

import { definitionEdits, type GitRules, registeredOnGitHub } from '../../src/project.js';
import { accepted } from './support.js';

const context = 'https://github.com/example/context.git';
const shop = 'https://github.com/example/shop.git';
const both = ['sacty.project.yaml', 'repositories.yaml'];

const key = (url: string): string =>
  url
    .toLowerCase()
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/\.git$/, '');
const git: GitRules = {
  sameRepository: (a, b) => key(a) === key(b),
  onGitHub: (url) => /github\.com(?::443)?[:/](.+?)(?:\.git)?$/.exec(url)?.[1],
  permission: () => 'granted',
  permitsDirectory: () => false,
  assignsCheckout: () => false,
};

/** What a change of the paths would alter if the task works on this repository. */
function edits(
  paths: readonly string[],
  repository: string,
  registrations: Record<string, string> = { sample: context },
): string[] {
  const { config, pinned, task } = accepted();
  task.input.target = 'web';
  pinned.definition = {
    url: context,
    commit: 'd'.repeat(40),
    digest: 'e'.repeat(64),
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: '.' },
      base_environment: 'sacty-base',
      targets: { web: { repository } },
    },
  };
  return definitionEdits(paths, task, pinned, { config: { ...config, registrations }, git });
}

test('the definition of a registered project is no part of other work on its repository', () => {
  assert.deepEqual(edits(['src/stock.ts', ...both], context), both);
  assert.deepEqual(edits(['repositories.yaml'], context), ['repositories.yaml']);
  assert.deepEqual(edits(['src/stock.ts', 'rules.md', 'sacty-context.yaml'], context), []);
});

test('neither the name nor the spelling of a registration makes a difference', () => {
  for (const url of ['git@github.com:Example/context', 'https://github.com/example/context']) {
    assert.deepEqual(edits(both, context, { other: url }), both, url);
    assert.deepEqual(edits(both, url, { sample: context }), both, url);
  }
  // The project of the task is not the only one that the change would reach.
  assert.deepEqual(edits(both, shop, { sample: context, shop }), both);
});

test('another host of GitHub does not hide that the repository is registered', () => {
  const second = 'ssh://git@ssh.github.com:443/Example/context.git';
  assert.equal(git.sameRepository(second, context), false);
  assert.deepEqual(edits(both, context, { sample: second }), both);
  assert.deepEqual(edits(both, second, { sample: context }), both);
  assert.deepEqual(edits(both, shop, { sample: second }), []);
  assert.deepEqual(edits(['src/stock.ts'], context, { sample: second }), []);
});

test('only a change of these files needs the names under which GitHub is asked', () => {
  const { config } = accepted();
  const registrations = {
    sample: context,
    again: 'git@github.com:Example/Context',
    second: 'ssh://git@ssh.github.com:443/example/old-shop.git',
    hosted: 'https://git.example.org/team/context.git',
  };
  const settings = { config: { ...config, registrations }, git };
  assert.deepEqual(registeredOnGitHub(['repositories.yaml'], settings), [
    'example/context',
    'example/old-shop',
  ]);
  assert.deepEqual(registeredOnGitHub(['src/stock.ts', 'config/repositories.yaml'], settings), []);
  assert.deepEqual(registeredOnGitHub(both, { config, git }), []);
});

test('files with these names are ordinary ones everywhere else', () => {
  assert.deepEqual(edits(both, shop), []);
  assert.deepEqual(edits(both, context, {}), []);
  assert.deepEqual(edits(['examples/sacty.project.yaml', 'config/repositories.yaml'], context), []);
});

test('a name that a disk or a directory puts in place of the file counts as the file', () => {
  assert.deepEqual(edits(['Repositories.yaml'], context), ['repositories.yaml']);
  assert.deepEqual(edits(['sacty.project.yaml/part.yaml'], context), ['sacty.project.yaml']);
});

test('a project of the settings file is judged by its repository on GitHub', () => {
  const { config, pinned, task } = accepted();
  const settings = { config: { ...config, registrations: { other: context } }, git };
  const judge = (project: Partial<Pinned['project']>): string[] =>
    definitionEdits(both, task, { ...pinned, project: { ...pinned.project, ...project } }, settings);
  assert.deepEqual(judge({ source: 'github', path: '', github: 'Example/context' }), both);
  assert.deepEqual(judge({ source: 'github', path: '', github: 'example/shop' }), []);
  // Without a repository, there is no pull request either.
  assert.deepEqual(judge({}), []);
  assert.deepEqual(judge({ github: '' }), []);
});

test('without the rules for Git, a registration is never overlooked', () => {
  const { config, pinned, task } = accepted();
  const project = { ...pinned.project, github: 'example/shop' };
  const judge = (registrations?: Record<string, string>): string[] =>
    definitionEdits(both, task, { ...pinned, project }, { config: { ...config, registrations } });
  assert.deepEqual(judge({ sample: context }), both);
  assert.deepEqual(judge(), []);
});
