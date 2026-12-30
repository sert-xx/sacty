import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { maxFile } from '../../src/worktree.js';
import { blob, commit, git, repository } from './support.js';

test('a commit by the Git helper starts no maintenance', async (t) => {
  const dir = await repository(t);
  // Makes maintenance due after every commit. It would finish before the commit
  // returns, so its result can be checked without waiting.
  const due = [
    '[maintenance]',
    'autoDetach = false',
    '[gc]',
    'autoDetach = false',
    '[maintenance "commit-graph"]',
    'enabled = true',
    'auto = -1',
  ];
  await appendFile(join(dir, '.git', 'config'), `${due.join('\n')}\n`);
  const result = join(dir, '.git', 'objects', 'info', 'commit-graphs');

  commit(dir, [['100644', blob(dir, 'x'), 'a']]);
  assert.equal(existsSync(result), false);

  // The same repository does have maintenance to do when it is asked for.
  git(dir, ['maintenance', 'run', '--auto', '--quiet']);
  assert.equal(existsSync(result), true);
});

test('the Git helper passes on an input of any size completely', async (t) => {
  const dir = await repository(t);
  for (const content of [Buffer.alloc(0), Buffer.from([0, 255, 10]), Buffer.alloc(maxFile + 1, 'line\n')]) {
    await writeFile(join(dir, 'content'), content);
    const expected = git(dir, ['hash-object', '--no-filters', 'content']);
    assert.equal(blob(dir, content), expected);
    assert.equal(git(dir, ['cat-file', '-s', expected]), String(content.length));
  }
});
