import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Project } from '@sacty/contracts/config';

import { pick, readable, sameTarget, within } from '../../src/project.js';

test('a list of paths only fits into a list that covers all of it', () => {
  const cases: [string[] | undefined, string[] | undefined, boolean][] = [
    [undefined, undefined, true],
    [['src'], undefined, true],
    [['src/ui', 'docs'], ['src', 'docs'], true],
    [['src'], ['src/ui'], false],
    [['src-old'], ['src'], false],
    [['src', 'docs'], ['src'], false],
    // An omitted list is the whole project, not an empty selection.
    [undefined, ['src'], false],
    [[], ['src'], false],
    [['src/../docs'], ['src'], false],
    [['src/.env'], ['src'], false],
  ];
  for (const [paths, permitted, expected] of cases) {
    assert.equal(within(paths, permitted), expected, JSON.stringify([paths, permitted]));
  }
});

test('earlier material stays readable only from the same source', () => {
  const before: Project = { path: '/repo', branch: 'main', checks: [], max_files: 0, max_lines: 0 };
  const retested: Project = { ...before, source: 'local', checks: [['test']] };
  assert.equal(readable(before, retested), true);
  assert.equal(readable({ ...before, source_paths: ['src/ui'] }, { ...before, source_paths: ['src'] }), true);
  const changes: Partial<Project>[] = [
    { source_paths: ['src'] },
    { branch: 'release' },
    { path: '/other' },
    { github: 'owner/repo' },
    { source: 'github' },
  ];
  for (const change of changes) {
    assert.equal(readable(before, { ...before, ...change }), false, JSON.stringify(change));
  }
});

test('an alias of a repository is recognized', () => {
  const never = () => false;
  assert.equal(sameTarget({ github: 'Owner/Repo.git' }, { github: 'owner/repo' }, never), true);
  assert.equal(sameTarget({ github: 'owner/repo' }, { github: 'owner/other' }, never), false);
  assert.equal(sameTarget({ path: '/repo' }, { path: '/repo' }, never), true);
  assert.equal(sameTarget({ path: '/repo' }, { path: '/link' }, never), false);
  assert.equal(
    sameTarget({ path: '/repo' }, { path: '/link' }, (a, b) => a === '/repo' && b === '/link'),
    true,
  );
  // Without two paths there is nothing to ask the disk about.
  assert.equal(
    sameTarget({ path: '' }, { path: '' }, () => true),
    false,
  );
});

test('only a default gives way to the names of the project', () => {
  assert.equal(pick(undefined, 'base', undefined), 'base');
  assert.equal(pick(undefined, 'base', ['team', 'base']), 'base');
  assert.equal(pick('', 'base', ['team', 'other']), 'team');
  assert.equal(pick('other', 'base', ['team', 'other']), 'other');
  assert.equal(pick('other', 'base', undefined), 'other');
  assert.equal(pick('base', 'base', ['team']), undefined);
});
