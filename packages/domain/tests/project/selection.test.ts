import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Environment, Material } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Selection } from '@sacty/contracts/task';

import { chooseEnvironment, matchEnvironment } from '../../src/project.js';
import { accepted } from './support.js';

const web: Environment = { image: 'web:stable', description: '画面', requires: ['package.json'] };
const material = (changes: Partial<Material>): Material => ({ rules: [], skills: {}, ...changes });
const present = () => [];

test('a context can explain an environment and ask for more files', () => {
  const profiles = { web: { description: '管理画面', requires: ['package.json', 'src/index.ts'] } };
  assert.deepEqual(matchEnvironment('web', web, 'team', material({ profiles }), present), {
    option: {
      name: 'web',
      context: 'team',
      purpose: '管理画面',
      confirmed_files: ['package.json', 'src/index.ts'],
    },
  });
  assert.deepEqual(matchEnvironment('web', web, 'team', undefined, present), {
    option: { name: 'web', context: 'team', purpose: '画面', confirmed_files: ['package.json'] },
  });
  assert.deepEqual(matchEnvironment('tool', { image: 'tool:dev' }, 'team', undefined, present), {
    option: { name: 'tool', context: 'team' },
  });
  const listed = { image: 'tool:dev', tools: { go: '1.26' } };
  assert.deepEqual(matchEnvironment('tool', listed, 'team', undefined, present), {
    option: { name: 'tool', context: 'team', tools: { go: '1.26' } },
  });
});

test('an environment that does not fit gives its reasons', () => {
  const rules = material({
    profiles: { web: { requires: ['go.mod', 'package.json'] } },
    references: { environments: ['other'] },
  });
  const missing = (files: readonly string[]) => files.filter((file) => file === 'go.mod');
  assert.deepEqual(matchEnvironment('web', web, 'team', rules, missing), {
    missing: ['go.mod', '規約 team の環境指定と不一致'],
  });
  // An empty list of names does not restrict anything.
  const open = material({ references: { environments: [] } });
  assert.ok(matchEnvironment('web', web, 'team', open, present).option);
  // A name from outside must not reach an inherited property.
  assert.ok(matchEnvironment('constructor', web, 'team', material({ profiles: {} }), present).option);
  const unsafe = material({ profiles: { web: { requires: ['../secret'] } } });
  assert.throws(() => matchEnvironment('web', web, 'team', unsafe, present), /requires/);
});

function offered() {
  const { pinned } = accepted();
  const stages = { implement: material({ rules: [{ source: 'team.md', text: '規約' }] }) };
  const versions = [{ name: 'team', ref: 'main', commit: 'a'.repeat(40), digest: 'b'.repeat(64) }];
  const selection: Selection = {
    then: 'implement',
    choices: [
      { name: 'web', context: 'base' },
      { name: 'other', context: 'team' },
    ],
    profiles: { web, other: { image: 'other:stable', checks: [['other-check']] } },
    contexts: {
      base: { stages: {}, digest: digest({}) },
      team: { stages, versions, digest: digest(stages) },
    },
    checks: [['node', '--test']],
  };
  return { pinned: { ...pinned, selection }, selection, stages, versions };
}

test('a choice replaces the settings with those fixed at intake', () => {
  const { pinned, stages, versions } = offered();
  const before = structuredClone(pinned);
  const chosen = chooseEnvironment(pinned, 'other');
  assert.deepEqual(chosen, {
    option: { name: 'other', context: 'team' },
    pinned: {
      ...accepted().pinned,
      environment: { image: 'other:stable', checks: [['other-check']] },
      context: stages,
      versions,
      // The checks of the environment assumed so far must not remain.
      project: { ...pinned.project, checks: [['node', '--test'], ['other-check']] },
      backend: { kind: 'docker', image: 'other:stable' },
    },
  });
  assert.deepEqual(pinned, before);
  assert.equal(chooseEnvironment(pinned, 'unregistered'), undefined);
});

test('a contradictory selection is never applied', () => {
  const { pinned, selection } = offered();
  const { web: profile } = selection.profiles;
  const { base, team } = selection.contexts;
  const broken: (Selection | undefined)[] = [
    undefined,
    { ...selection, profiles: { web: profile } },
    { ...selection, contexts: { base } },
    { ...selection, contexts: { base, team: { ...team, stages: {} } } },
  ];
  for (const stored of broken) {
    assert.throws(() => chooseEnvironment({ ...pinned, selection: stored }, 'other'), /記録/);
  }
});
