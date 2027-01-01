import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bundle, programs, root } from './bundle.js';
import { collectNotices } from './notices.js';

// 利用条件の表示がない古いビルドを、配布の前に見つける。
await collectNotices(root);

// node_modules のない場所に置き、配布先と同じく Node だけで読めることを確かめる。
const directory = await mkdtemp(path.join(tmpdir(), 'sacty-bundle-'));

function runNode(label: string, args: readonly string[]): void {
  const { status } = spawnSync(process.execPath, args, { cwd: directory, stdio: 'inherit' });
  if (status === 0) return;
  console.error(`${label}: 確認に失敗しました`);
  process.exitCode = 1;
}

try {
  for (const name of Object.values(programs)) {
    const copy = path.join(directory, `${name}.mjs`);
    await copyFile(path.join(root, 'bin', name), copy);
    runNode(name, ['--check', copy]);
  }
  // Exercise npm's resolution of the local command from the built source tree.
  const up = spawnSync('npx', ['--offline', '--no-install', 'sacty', 'up', '--help'], {
    cwd: root,
    env: { HOME: directory, PATH: process.env.PATH },
    encoding: 'utf8',
  });
  if (up.status !== 0 || !/^sacty up .*--port/m.test(up.stdout)) {
    throw new Error('npx sacty up からビルドした CLI を起動できません');
  }
  const probe = path.join(directory, 'driver-probe');
  await writeFile(probe, await bundle(path.join(import.meta.dirname, 'driver-probe.ts')));
  runNode('ドライバ', [probe]);
} finally {
  await rm(directory, { recursive: true, force: true });
}
