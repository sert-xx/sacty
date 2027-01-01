import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { publish } from '../../src/github/publish.js';
import { commit, fixture, publication, proves, token } from './support.js';

test('an enterprise repair turns the staged patch into one conditional commit using the target host credential', async (t) => {
  const { remote, state, calls, leftovers } = await fixture(t);
  const comparison = commit(remote, 'main', [['100644', 'src/a', 'zero\n']]);
  const base = commit(remote, 'author', [['100644', 'src/a', 'one\n']], comparison);
  const server = {
    id: 7,
    html_url: 'https://code.example.org/test/example',
    archived: false,
    default_branch: 'main',
    permissions: { push: true },
  };
  const pr = {
    number: 13,
    html_url: server.html_url + '/pull/13',
    state: 'open',
    merged: false,
    base: { ref: 'main', repo: { id: 7 }, sha: comparison },
    head: { ref: 'author', repo: { id: 7 }, sha: base },
  };
  const updated = 'c'.repeat(40);
  const save = (file: string, value: unknown) => writeFile(join(state, file), JSON.stringify(value));
  await save('server', server);
  await save('existing', pr);
  await save('answer', { data: { createCommitOnBranch: { commit: { oid: updated } } } });
  const input = {
    ...(await publication(base)),
    github: 'code.example.org/test/example',
    previous: { head: base, number: 13, append: { ref: 'author', comparison } },
  };
  assert.equal(await publish(input, token), updated);
  const {
    variables: { input: change },
  } = JSON.parse(await readFile(join(state, 'mutation'), 'utf8'));
  assert.equal(change.expectedHeadOid, base);
  assert.equal(change.branch.repositoryNameWithOwner, 'test/example');
  assert.deepEqual(change.fileChanges.additions, [
    { path: 'src/a', contents: Buffer.from('two\n').toString('base64') },
    { path: 'src/new file', contents: Buffer.from('new\n').toString('base64') },
  ]);
  const log = await calls();
  assert.equal(log.filter((line) => line.startsWith('gh api --hostname code.example.org graphql')).length, 1);
  for (const line of log) {
    assert.doesNotMatch(line, / push | pr create |github\.com/i);
    if (line.startsWith('gh ')) {
      assert.deepEqual(line.split(' ').slice(0, 4), [
        'gh',
        'api',
        '--hostname',
        new URL(server.html_url).hostname,
      ]);
    }
  }
  await save('refuse', true);
  await save('answer', { errors: [{ type: 'FORBIDDEN' }] });
  await assert.rejects(publish(input, token), proves('refused'));
  await save('answer', { errors: [{ type: 'INTERNAL' }] });
  await assert.rejects(publish(input, token), proves());
  assert.deepEqual(await leftovers(), []);
});
