import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Environment, GitAccess } from '@sacty/contracts/config';

import { checkGitAccess, matchEnvironments, permitTarget, repositoryPermission } from '../src/permit.js';
import type { RepositoryPolicy } from '../src/permit.js';

const registered = 'https://github.com/example/project-context.git';
const warehouse = 'https://github.com/example/warehouse.git';
const hosted = 'https://git.example.org/team/app.git';

const policy = (access?: GitAccess, shared = false): RepositoryPolicy => ({ access, registered, shared });

test('without a list, a single person gets what follows from the registration', () => {
  for (const [url, expected] of [
    ['git@github.com:Example/project-context.git', 'granted'],
    [warehouse, 'anonymous'],
    ['git@github.com:example/warehouse.git', 'denied'],
    [hosted, 'denied'],
    ['https://github.com.example.org/example/warehouse', 'denied'],
  ] as const) {
    assert.equal(repositoryPermission(url, policy()), expected, url);
    // Other statements of the operator do not replace the list.
    assert.equal(repositoryPermission(url, policy({ checkouts: { [url]: '/srv/app' } })), expected, url);
  }
});

test('a shared installation gets nothing without a list', () => {
  for (const url of [registered, warehouse, hosted]) {
    assert.equal(repositoryPermission(url, policy(undefined, true)), 'denied', url);
    assert.equal(repositoryPermission(url, policy({}, true)), 'denied', url);
  }
});

test('a list decides alone, whoever uses the installation', () => {
  const repositories = ['https://github.com/Example/warehouse', 'https://git.example.org/team/'];
  for (const shared of [false, true]) {
    for (const [url, expected] of [
      [warehouse, 'granted'],
      ['git@github.com:example/warehouse.git', 'granted'],
      [hosted, 'granted'],
      ['https://git.example.org/team/sub/app', 'granted'],
      [registered, 'denied'],
      ['https://github.com/example/warehouse-private', 'denied'],
      ['https://git.example.org/team-private/app', 'denied'],
      ['https://git.example.org/Team/app', 'denied'],
      ['https://git.example.org:8443/team/app', 'denied'],
      ['git@git.example.org:team/app', 'denied'],
    ] as const) {
      assert.equal(repositoryPermission(url, policy({ repositories }, shared)), expected, url);
    }
    assert.equal(repositoryPermission(registered, policy({ repositories: [] }, shared)), 'denied');
  }
  const owner = policy({ repositories: ['https://github.com/Example/'] });
  assert.equal(repositoryPermission(warehouse, owner), 'granted');
  assert.equal(repositoryPermission('https://github.com/example-private/app', owner), 'denied');
});

test('an error in the list is reported even if another entry matches', () => {
  for (const entry of [
    'https://github.com/',
    'https://github.com/example/warehouse/',
    'https://synthetic@github.com/example/',
    '/srv/synthetic',
    '',
  ]) {
    const access = { repositories: [warehouse, entry] };
    const expected = (error: unknown): boolean =>
      error instanceof Error &&
      error.message.startsWith('git_access.repositories の2件目: ') &&
      !error.message.includes('synthetic');
    assert.throws(() => checkGitAccess(access), expected, entry);
    assert.throws(() => repositoryPermission(warehouse, policy(access)), expected, entry);
  }
  assert.throws(
    () => checkGitAccess({ checkouts: { 'https://synthetic@git.example.org/app': '/srv/synthetic' } }),
    (error) =>
      error instanceof Error &&
      error.message.startsWith('git_access.checkouts の1件目: ') &&
      !error.message.includes('synthetic'),
  );
  checkGitAccess({});
  checkGitAccess({
    repositories: [warehouse, 'git@git.example.org:team/'],
    checkouts: { [hosted]: '/srv/app' },
  });
});

test('a target needs a permission, and a local copy unless it is on GitHub', () => {
  assert.deepEqual(permitTarget({ repository: registered }, policy()), {});
  // Neither a public repository nor the place of a local copy is a permission.
  const checkout = { [warehouse]: '/srv/synthetic', [hosted]: '/srv/synthetic' };
  const denied = [warehouse, hosted].map((repository) => {
    const { fault } = permitTarget({ repository }, policy({ checkouts: checkout }));
    assert.equal(fault?.code, 'forbidden', repository);
    assert.match(fault.message, /運用者が.*git_access\.repositories.*登録した URL/, repository);
    return fault;
  });
  // The registered URL is in an existing list already.
  const missing = permitTarget({ repository: hosted }, policy({ repositories: [registered] }));
  assert.match(missing.fault?.message ?? '', /git_access\.repositories にこの URL を追加/);

  const repositories = [warehouse, hosted];
  assert.deepEqual(permitTarget({ repository: warehouse }, policy({ repositories })), {});
  const checkouts = { 'https://git.example.org/team/app': '/srv/synthetic' };
  assert.match(
    permitTarget({ repository: hosted }, policy({ repositories })).fault?.message ?? '',
    /git_access\.checkouts/,
  );
  assert.deepEqual(permitTarget({ repository: hosted }, policy({ repositories, checkouts })), {
    checkout: '/srv/synthetic',
  });
  const twice = { ...checkouts, [hosted]: '/srv/synthetic-2' };
  const several = permitTarget({ repository: hosted }, policy({ repositories, checkouts: twice }));
  assert.match(several.fault?.message ?? '', /作業先が複数/);
  assert.ok(!JSON.stringify([denied, several]).includes('synthetic'));
});

const unit = ['node', '--test'];
const browser = ['npx', 'playwright', 'test'];
const environment = (fields: Partial<Environment>): Environment => ({ image: 'example/app:1', ...fields });
const environments = {
  plain: environment({}),
  nodejs: environment({ checks: [unit] }),
  browser: environment({ selectable_checks: [unit, browser] }),
};

test('a definition only narrows the registered environments', () => {
  const target = { repository: warehouse };
  assert.deepEqual(matchEnvironments(target, environments), {
    environments: ['nodejs'],
    excluded: { plain: '実行する検証がない', browser: '実行する検証がない' },
  });
  // The order of the definition states a preference.
  const both = { ...target, environments: ['browser', 'missing', 'nodejs'], checks: [unit] };
  assert.deepEqual(matchEnvironments(both, environments), {
    environments: ['browser', 'nodejs'],
    excluded: { missing: '未登録' },
  });
});

test('a selected check has to be registered with exactly these arguments', () => {
  const target = { repository: warehouse, environments: ['nodejs', 'browser'] };
  assert.deepEqual(matchEnvironments({ ...target, checks: [browser] }, environments), {
    environments: ['browser'],
    excluded: { nodejs: '選んだ検証が未登録' },
  });
  const { fault } = matchEnvironments({ ...target, checks: [[...unit, '--watch']] }, environments);
  assert.equal(fault?.code, 'forbidden');
  assert.match(fault.message, /（nodejs、browser は選んだ検証が未登録）。運用者が/);
});

test('a target without a check is told how to select one, unless one always runs', () => {
  const { nodejs, ...others } = environments;
  const target = { repository: warehouse };
  const { fault } = matchEnvironments(target, others);
  assert.match(fault?.message ?? '', /（plain、browser は実行する検証がない）。プロジェクトの編集者が/);
  // The person who asks may not see the commands in the settings of the operator.
  assert.doesNotMatch(fault?.message ?? '', /--test|playwright/);
  assert.deepEqual(matchEnvironments(target, { ...others, nodejs }).environments, ['nodejs']);
  // Without anything to select, it takes the operator.
  assert.match(matchEnvironments(target, { plain: others.plain }).fault?.message ?? '', /。運用者が/);
});

test('without a usable environment, the target is refused with the reasons', () => {
  const target = { repository: warehouse };
  assert.match(matchEnvironments(target).fault?.message ?? '', /^使える作業環境がありません。運用者/);
  assert.match(
    matchEnvironments({ ...target, environments: ['constructor'] }, environments).fault?.message ?? '',
    /constructor は未登録/,
  );
});

test('selected checks count towards the limit together with the other ones', () => {
  const checks = Array.from({ length: 7 }, (_, index) => ['check', `${index}`]);
  const full = environment({
    checks,
    selectable_checks: [unit],
    checks_on_change: [{ paths: ['web'], command: browser }],
  });
  const target = { repository: warehouse };
  assert.deepEqual(matchEnvironments(target, { full }).environments, ['full']);
  assert.match(matchEnvironments({ ...target, checks: [unit] }, { full }).fault?.message ?? '', /8件を超える/);
});
