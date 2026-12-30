import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { executionCode } from '@sacty/application/ports';
import { parseConfig } from '@sacty/config/load';
import type { Project } from '@sacty/contracts/config';
import { openStore } from '@sacty/storage/index';

import { createPorts } from '../src/ports.js';
import { createSources } from '../src/sources.js';
import { git, settings, tempDir } from './support.js';

const project: Project = { path: '', branch: 'main', checks: [], max_files: 0, max_lines: 0 };
const commit = 'a'.repeat(40);

type Remote = Parameters<typeof createSources>[0];

const unused: Remote = {
  resolve: () => assert.fail('GitHub was contacted'),
  inventory: () => assert.fail('GitHub was contacted'),
  manifestFile: () => assert.fail('GitHub was contacted'),
};

test('a local project is read from its registered branch and paths', async (t) => {
  const path = await tempDir(t);
  const put = async (name: string, text: string): Promise<string> => {
    await mkdir(join(path, name, '..'), { recursive: true });
    await writeFile(join(path, name), text);
    git(path, 'add', '--', name);
    git(path, 'commit', '-qm', 'fixture');
    return git(path, 'rev-parse', 'HEAD');
  };
  git(path, 'init', '-q', '--template=', '--initial-branch=main');
  await put('docs/guide.md', 'guide\n');
  // Git prefers a tag if only the short name is given.
  git(path, 'tag', 'main');
  const head = await put('src/stock.mjs', 'export {};\n');

  const sources = createSources(unused);
  const local = { ...project, path, source_paths: ['src'] };
  assert.equal(await sources.resolve(local), head);
  const snapshot = await sources.capture(local, head);
  assert.equal(snapshot.commit, head);
  assert.deepEqual(Object.keys(snapshot.files), ['src/stock.mjs']);
  const { report, missing } = await sources.survey(local, head, undefined);
  assert.deepEqual([report.commit, report.files, report.languages], [head, 1, ['JavaScript']]);
  assert.deepEqual(missing(['src/stock.mjs', 'docs/guide.md']), ['docs/guide.md']);
});

test('a project on GitHub is never read from this host', async () => {
  const { signal } = new AbortController();
  const calls: unknown[][] = [];
  const sources = createSources({
    ...unused,
    resolve: async (...args) => {
      calls.push(args);
      return commit;
    },
    inventory: async (...args) => {
      calls.push(args);
      return [{ path: 'src/stock.mjs', oid: 'b'.repeat(40), size: 1 }];
    },
  });
  const remote: Project = { ...project, source: 'github', github: 'example/shop', source_paths: ['src'] };
  assert.equal(await sources.resolve(remote, signal), commit);
  assert.equal((await sources.survey(remote, commit, undefined, signal)).report.files, 1);
  assert.deepEqual(calls, [
    ['example/shop', 'main', signal],
    ['example/shop', commit, ['src'], signal],
  ]);
  await assert.rejects(sources.capture(remote, commit), /手元の Git リポジトリがありません/);
});

test('a project without a repository does not fall back to the working directory', async () => {
  const sources = createSources(unused);
  const notes: Project = { ...project, source: 'notes', branch: '' };
  const expected = /手元の Git リポジトリがありません/;
  await assert.rejects(sources.resolve(notes), expected);
  await assert.rejects(sources.capture(notes, commit), expected);
  await assert.rejects(sources.survey(notes, commit, undefined), expected);
});

test('the ports are connected to the adapters of this host', async (t) => {
  const dir = await tempDir(t);
  const store = await openStore({ driver: 'sqlite', directory: join(dir, 'state') });
  t.after(() => store.close());
  const config = parseConfig(settings, dir);
  const ports = createPorts(config, store);

  assert.equal(ports.store, store);
  assert.deepEqual(await ports.settings(), { config, revision: 0 });
  assert.deepEqual(ports.contexts.layers(config, 'default'), []);
  assert.deepEqual(ports.compareDecisions({}, {}, 'shop'), { added: [], changed: [], removed: [] });
  await assert.rejects(ports.secrets.resolve('not a reference'), /認証情報を取得できません/);
  await assert.rejects(ports.secrets.subscription(join(dir, 'auth.json')), /認証情報を取得できません/);

  const file = { data: Buffer.from('text\n').toString('base64') };
  const { paths, added, deleted } = await ports.diff({}, { 'src/new.txt': file });
  assert.deepEqual([paths, added, deleted], [['src/new.txt'], 1, 0]);

  const image = `registry.example.com/worker@sha256:${'c'.repeat(64)}`;
  const manager = { kind: 'manager', workspace: 'task', base_url: 'http://127.0.0.1:4782', image } as const;
  assert.deepEqual(await ports.images.resolve(manager, { image }), { reference: image, id: image });
  await assert.rejects(ports.images.resolve(manager, { image: 'worker:test' }), /@sha256/);

  const docker = { kind: 'docker', image: 'worker:test' } as const;
  assert.equal(typeof (await ports.execution.open(docker)).ensure, 'function');
  await assert.rejects(ports.execution.open({ ...docker, image: '--privileged' }), /イメージ名/);
  assert.throws(
    () => ports.execution.publisher(docker),
    (error) => executionCode(error) === 'configuration',
  );
});
