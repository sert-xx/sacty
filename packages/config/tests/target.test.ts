import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProjectDefinition, ProjectFault, TargetDefinition } from '@sacty/contracts/project';
import { TaskMode } from '@sacty/contracts/task';

import { chooseTarget } from '../src/target.js';
import type { TargetRequest } from '../src/target.js';

const web: TargetDefinition = { repository: 'https://github.com/example/warehouse.git' };
const api: TargetDefinition = { repository: 'git@github.com:example/api.git' };
const hosted: TargetDefinition = { repository: 'https://git.example.org/team/app' };
const broken: ProjectFault = { code: 'invalid', message: 'repositories.yaml: broken' };

const issues = 'https://github.com/Example/Warehouse/issues';
const talking: TaskMode[] = ['ask', 'research', 'epic', 'research-epic', 'page'];
const working = Object.values(TaskMode).filter((mode) => !talking.includes(mode));

function define(
  targets: Record<string, TargetDefinition>,
  faults?: Record<string, ProjectFault>,
): ProjectDefinition {
  return {
    name: 'app',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets,
    ...(faults !== undefined && { faults }),
  };
}

const choose = (definition: ProjectDefinition, request: Partial<TargetRequest> = {}) =>
  chooseTarget(definition, { mode: 'plan', ...request });

function refuses(
  definition: ProjectDefinition,
  request: Partial<TargetRequest>,
  expected: RegExp,
  candidates: string[],
): void {
  const choice = choose(definition, request);
  assert.ok(choice.fault, JSON.stringify(request));
  assert.match(choice.fault.message, expected);
  assert.deepEqual(choice.candidates, candidates);
}

test('work without code never takes a target by itself', () => {
  for (const mode of talking) {
    assert.deepEqual(choose(define({ web }), { mode }), {}, mode);
    assert.deepEqual(choose(define({}, { web: broken }), { mode }), {}, mode);
    assert.deepEqual(choose(define({ web, api }), { mode, target: 'api' }), { target: 'api' }, mode);
  }
});

test('other work uses the only target and never guesses between several', () => {
  for (const mode of working) {
    assert.deepEqual(choose(define({ web }), { mode }), { target: 'web' }, mode);
    refuses(define({ web, api }), { mode }, /1件に決められません。target を/, ['web', 'api']);
    refuses(define({}), { mode }, /作業対象がありません/, []);
  }
});

test('a target with an error still counts', () => {
  refuses(define({ web }, { api: broken }), {}, /決められません.*不備がある対象: api/, ['web']);
  refuses(define({ web }, { api: broken }), { issue: 3 }, /決められません/, ['web']);
  // The broken one could belong to the same repository.
  refuses(define({ web }, { api: broken }), { issue_url: `${issues}/3` }, /決められません/, ['web']);
  refuses(define({}, { web: broken }), {}, /repositories\.yaml: broken/, []);
  refuses(define({ api }, { web: broken }), { target: 'web' }, /repositories\.yaml: broken/, ['api']);
  assert.deepEqual(choose(define({ web }, { api: broken }), { target: 'web' }), { target: 'web' });
});

test('a named target must exist', () => {
  for (const target of ['missing', 'constructor', '']) {
    refuses(define({ web }), { target }, /repositories\.yaml にありません。選べる対象: web/, ['web']);
  }
});

test('the URL of an issue selects the target of its repository', () => {
  const both = define({ web, api });
  for (const mode of Object.values(TaskMode)) {
    assert.deepEqual(choose(both, { mode, issue_url: `${issues}/12` }), { target: 'web', issue: 12 }, mode);
  }
  assert.deepEqual(choose(both, { issue_url: `${issues}/12`, target: 'web' }), { target: 'web', issue: 12 });
  refuses(both, { issue_url: `${issues}/12`, target: 'api' }, /対象 api とは別のリポジトリ/, ['web', 'api']);
  refuses(define({ api }), { issue_url: `${issues}/12` }, /対象にありません/, ['api']);
  refuses(define({}), { issue_url: `${issues}/12` }, /作業対象がありません/, []);

  const parts = define({
    web: { ...web, allowed_paths: ['web'] },
    api,
    jobs: { ...web, allowed_paths: ['jobs'] },
  });
  refuses(parts, { issue_url: `${issues}/12` }, /。target を指定/, ['web', 'jobs']);
  assert.deepEqual(choose(parts, { issue_url: `${issues}/12`, target: 'jobs' }), { target: 'jobs', issue: 12 });
});

test('the number of an issue needs a single target on GitHub', () => {
  assert.deepEqual(choose(define({ web }), { issue: 12, mode: 'ask' }), { target: 'web', issue: 12 });
  assert.deepEqual(choose(define({ web, api }), { issue: 12, target: 'api' }), { target: 'api', issue: 12 });
  refuses(define({ web, api }), { issue: 12 }, /target か Issue の URL/, ['web', 'api']);
  refuses(define({ hosted }), { issue: 12 }, /github\.com にない/, ['hosted']);
  refuses(define({ hosted, web }), { issue: 12, target: 'hosted' }, /github\.com にない/, ['hosted', 'web']);
});

test('an unclear issue is refused instead of repaired', () => {
  const only = define({ web });
  refuses(only, { issue: 12, issue_url: `${issues}/12` }, /どちらか一方/, ['web']);
  for (const issue_url of [
    '',
    `${issues}/0`,
    `${issues}/12/`,
    `${issues}/12#issuecomment-1`,
    `${issues}/12?tab=1`,
    `${issues}/${'9'.repeat(30)}`,
    'https://github.com/example/warehouse/pull/12',
    'https://github.com/example/../issues/12',
    'http://github.com/example/warehouse/issues/12',
    'https://git.example.org/example/warehouse/issues/12',
    'https://synthetic@github.com/example/warehouse/issues/12',
  ]) {
    refuses(only, { issue_url }, /^Issue の URL は/, ['web']);
  }
});
