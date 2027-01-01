import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HostedRepository } from '../definitions/support.js';
import { git, serve, session } from './support.js';

const repository = 'git@git.example.invalid:app.git';

test('the history follows the branch and names only what changed one of the paths', async (t) => {
  const server = await serve(t);
  const hosted = new HostedRepository(await server.create('app.git'));
  const first = hosted.commit({ 'a.yaml': '1', 'b.md': '1' }, 'add');
  const unrelated = hosted.commit({ 'a.yaml': '1', 'b.md': '2' }, 'unrelated');
  const second = hosted.commit({ 'a.yaml': '2', 'b.md': '2' }, 'change');
  // A state that was only on another branch has never been in force.
  hosted.commit({ 'a.yaml': '3', 'b.md': '2' }, 'draft', 'side', second);
  const reviewed = hosted.commit({ 'a.yaml': '4', 'b.md': '2' }, 'reviewed', 'side');
  const tree = git(hosted.dir, ['rev-parse', `${reviewed}^{tree}`]);
  const merge = git(hosted.dir, ['commit-tree', tree, '-p', second, '-p', reviewed, '-m', 'merge\n\ndetails']);
  git(hosted.dir, ['update-ref', 'refs/heads/main', merge]);

  await session(async (sources) => {
    const source = await sources.open({ repository });
    const history = await sources.history(source, ['a.yaml', 'missing.yaml']);
    assert.deepEqual(
      history.map(({ commit, title }) => [commit, title]),
      [
        [merge, 'merge'],
        [second, 'change'],
        [first, 'add'],
      ],
    );
    assert.ok(history.every(({ at }) => at > 1_600_000_000_000 && at % 1000 === 0));

    // The names have arrived with the history, so only the content is still fetched.
    const before = (await server.connections()).length;
    assert.deepEqual(await sources.line(source), [merge, second, unrelated, first]);
    const earlier = await sources.open({ repository, commit: first });
    const [entry] = await earlier.list('.');
    const [file] = await earlier.read([entry]);
    assert.deepEqual([file.path, Buffer.from(file.data).toString()], ['a.yaml', '1']);
    assert.equal((await server.connections()).length, before + 1);
  });
  assert.deepEqual(await server.leftovers(), []);
});

test('the oldest commit of a limited transfer is not reported as a change', async (t) => {
  const server = await serve(t);
  const hosted = new HostedRepository(await server.create('app.git'));
  const texts = ['1', '1', '1', '2'];
  const commits = texts.map((text, index) => {
    return hosted.commit({ 'a.yaml': text, 'b.md': String(index) }, `commit ${index}`);
  });
  const read = (depth?: number) =>
    session(async (sources) => {
      const history = await sources.history(await sources.open({ repository }), ['a.yaml'], depth);
      return history.map(({ commit }) => commit);
    });
  assert.deepEqual(await read(3), [commits[3]]);
  assert.deepEqual(await read(), [commits[3], commits[0]]);
});
