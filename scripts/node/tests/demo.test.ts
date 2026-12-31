import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../bundle.js';

// 本体と Docker は、何もしない代役に替える。コンテナも接続も使わない。
test('デモのコミットは Sacty Demo の名前で 1 度だけ作る', async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), 'sacty-demo-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const name of ['scripts', 'bin', 'tools']) await mkdir(path.join(base, name));
  await copyFile(path.join(root, 'scripts/demo.sh'), path.join(base, 'scripts/demo.sh'));
  await symlink(path.join(root, 'examples'), path.join(base, 'examples'));
  await writeFile(path.join(base, 'bin/sacty-v2'), '#!/bin/sh\n', { mode: 0o755 });
  await writeFile(path.join(base, 'tools/docker'), '#!/bin/sh\necho unix:///synthetic.sock\n', { mode: 0o755 });

  // 呼び出し元の Git の設定と作業場所を引き継がない。
  const PATH = [path.join(base, 'tools'), process.env.PATH ?? ''].join(path.delimiter);
  const options = { cwd: base, env: { PATH, HOME: base }, encoding: 'utf8' } as const;
  for (let i = 0; i < 2; i++) execFileSync('sh', ['scripts/demo.sh', 'list'], options);

  const repo = path.join(base, '.local/demo/stock');
  const people = execFileSync('git', ['-C', repo, 'log', '--all', '--format=%an <%ae>, %cn <%ce>'], options);
  const person = 'Sacty Demo <demo@example.invalid>';
  assert.equal(people, `${person}, ${person}\n`);
});
