import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LayerError } from '@sacty/config/sacty-v1';
import type { LayerEntry } from '@sacty/config/sacty-v1';
import { createFile } from '@sacty/system/worktree/files';

import { readParent } from '../../src/contextlayers/parent.js';
import type { ParentLocation } from '../../src/contextlayers/parent.js';

function parentOf(manifest: LayerEntry): ParentLocation | undefined {
  return readParent({ source: 'team', entries: { 'sacty-context.yaml': manifest } }, 'teams/a');
}

function written(text: string): LayerEntry {
  return createFile(Buffer.from(text));
}

function stops(manifest: LayerEntry, name: string): void {
  assert.throws(
    () => parentOf(manifest),
    (error) =>
      error instanceof LayerError &&
      error.message.startsWith('team/sacty-context.yaml: ') &&
      !error.message.includes('synthetic'),
    name,
  );
}

test('a layer without extends has no parent', () => {
  assert.equal(readParent({ source: 'team', entries: { 'rules.md': 'unread' } }, ''), undefined);
  for (const text of ['', '# extends: ../base\n', 'locked:\n  skills: [review]\n']) {
    assert.equal(parentOf(written(text)), undefined, text);
  }
});

test('a relative parent stays in the same repository', () => {
  const cases = { '../base': 'teams/base', '../base/': 'teams/base', './sub': 'teams/a/sub', './': 'teams/a' };
  for (const [value, directory] of Object.entries({ ...cases, '..': 'teams', '../..': '' })) {
    assert.deepEqual(parentOf(written(`extends: ${value}\n`)), { directory }, value);
  }
  for (const value of ['../../..', './../../../x']) stops(written(`extends: ${value}\n`), value);
});

test('another repository is given as text or by its fields', () => {
  const repository = 'https://git.example.invalid/company/rules.git';
  const cases: [string, ParentLocation][] = [
    [repository, { repository, directory: '' }],
    [`"${repository}#"`, { repository, directory: '' }],
    [`${repository}#v1`, { repository, ref: 'v1', directory: '' }],
    [`{ repo: "${repository}" }`, { repository, directory: '' }],
    [`{ repo: "${repository}", ref: "", path: "" }`, { repository, directory: '' }],
    [`{ repo: "${repository}", ref: v1, path: org/base }`, { repository, ref: 'v1', directory: 'org/base' }],
  ];
  for (const [value, expected] of cases) {
    assert.deepEqual(parentOf(written(`extends: ${value}\n`)), expected, value);
  }
});

test('an unclear parent stops without repeating the value', () => {
  const values = [
    '',
    '""',
    '[synthetic]',
    '{ ref: synthetic }',
    '{ repo: synthetic, ref: }',
    '{ repo: synthetic, path: ../synthetic }',
    '{ repo: synthetic, path: /synthetic }',
    '{ repo: synthetic, token: synthetic }',
    '"./synthetic\\nname"',
  ];
  for (const value of values) stops(written(`extends: ${value}\n`), value);
  stops(written('extends: synthetic\nextends: other\n'), 'twice');
  stops(createFile(Uint8Array.from([0xff])), 'not a text');
  for (const obstacle of ['unread', 'pointer', 'link', 'submodule', 'other'] as const) {
    stops(obstacle, obstacle);
  }
});
