import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Config } from '@sacty/contracts/config';
import type { TargetDefinition } from '@sacty/contracts/project';

import { gitFeatures, pageTargets, targetOptions } from '../../src/project/features.js';
import { accepted } from './support.js';

const url = 'https://git.example.org/org/context.git';
const repository = 'https://git.example.org/org/app.git';
const command = ['node', '--test'];
const inspection = { command, title: '動作', scope: '数量', impact: '不一致' };
const profile = { repository, inspections: [inspection] };
const page = {
  provider: 'notion',
  title: 'ガイド',
  site: '',
  space: '',
  parent: 'a'.repeat(32),
  email: '',
  secret: 'env:EXAMPLE',
  mock_url: '',
} as const;
const offer = { url, profiles: { qa: profile }, pages: { manual: page, other: page } };
const target = { repository, features: 'qa' };

function fixture(): Config {
  return {
    ...accepted().config,
    projects: {},
    registrations: { app: url },
    git_access: { features: { app: offer } },
  };
}

test('no name or URL alone can select a project or target grant', () => {
  const config = fixture();
  assert.equal(gitFeatures(config, 'app', url), offer);
  assert.equal(gitFeatures(config, 'other', url), undefined);
  assert.equal(gitFeatures(config, 'app', url + 'x'), undefined);
  assert.equal(
    targetOptions(config, 'app', url, { ...target, repository: repository + 'x' }).issue,
    'repository',
  );
  assert.equal(targetOptions(config, 'app', url, { ...target, features: 'constructor' }).issue, 'missing');
  assert.deepEqual(targetOptions(config, 'app', url, { repository }).options, { checks: [] });
  assert.equal(gitFeatures({ ...config, registrations: { app: url + 'x' } }, 'app', url), undefined);
  const conflict = { app: { code: 'invalid', message: '重複' } } as const;
  assert.equal(gitFeatures({ ...config, registration_faults: conflict }, 'app', url), undefined);
});

test('GitHub spelling and transport do not change grants, a different host still cannot use them', () => {
  const config = fixture();
  config.defaults.orchestrator = 'lead';
  const main = 'https://github.com/example/context.git';
  const grant = {
    ...offer,
    url: main,
    profiles: { qa: { ...profile, repository: 'git@github.com:example/app.git' } },
  };
  config.git_access = { features: { app: grant } };
  config.registrations = { app: 'git@github.com:Example/context' };
  assert.equal(gitFeatures(config, 'app', main), grant);
  assert.equal(
    targetOptions(config, 'app', main, { ...target, repository: 'https://github.com/example/app' }).issue,
    undefined,
  );
  assert.equal(
    targetOptions(config, 'app', main, { ...target, repository: 'https://other.test/example/app' }).issue,
    'repository',
  );
});

test('inspection positions follow exact commands and never a prefix or a former number', () => {
  const config = fixture();
  config.defaults.orchestrator = 'lead';
  const select = (checks: TargetDefinition['checks']) =>
    targetOptions(config, 'app', url, { ...target, checks });
  const similar = ['node', '--test', 'extra'];
  for (const commands of [[similar, command], [similar]]) {
    const { options } = select(commands);
    assert.deepEqual(options?.checks, [similar, command]);
    assert.equal(options?.inspections?.[0].check, 2);
  }
  assert.equal(select(Array.from({ length: 8 }, (_, n) => ['task', String(n)])).issue, 'checks');
  assert.equal(select([command, similar]).options?.inspections?.[0].check, 1);
  assert.deepEqual(offer.profiles.qa.inspections, [inspection]);
});

test('page names are the intersection of the fixed selection with the current registration', () => {
  const config = fixture();
  const { task } = accepted();
  const origin = {
    ...task,
    input: { ...task.input, project: 'app' },
    definition: { url, commit: 'a', digest: 'b' },
    page_targets: ['manual', 'constructor'],
  };
  assert.deepEqual(pageTargets(config, origin), { manual: page });
  assert.deepEqual(pageTargets(config, { ...origin, page_targets: [] }), {});
  assert.deepEqual(pageTargets({ ...config, git_access: {} }, origin), {});
  assert.deepEqual(pageTargets({ ...config, registrations: { app: url + 'x' } }, origin), {});
  assert.deepEqual(pageTargets(config, { ...origin, definition: undefined }), {});
});
