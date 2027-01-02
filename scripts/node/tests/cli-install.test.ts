import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import release from '../../../package.json' with { type: 'json' };
import { install, pathWarning, shellPath } from '../cli-install.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'sacty-cli-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const repo = join(root, "source ' $HOME $(exit 5)");
  const dir = join(root, 'my bin');
  const entry = join(repo, 'bin', 'sacty-v2');
  mkdirSync(join(repo, 'bin'), { recursive: true });
  writeFileSync(
    entry,
    `console.log(process.argv[2]==='--version' ? 'sacty-v2 ${release.version}' : JSON.stringify([process.execPath, ...process.argv.slice(2)]))`,
  );
  return { root, repo, dir, entry, target: join(dir, 'sacty') };
}

test('launcher pins Node and forwards arguments from any directory without shell expansion', (t) => {
  const { root, repo, dir, entry, target } = fixture(t);
  assert.equal(install(repo, dir), target);
  const args = ['create', 'a b', "'", '$(exit 8)', '', '日本語'];
  const result = execFileSync(target, args, { cwd: root, env: { PATH: '/nonexistent' }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), [process.execPath, ...args]);
  rmSync(entry);
  const missing = spawnSync(target, ['--version'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /npm run cli:install/);
});

test('updates a v1 launcher, supports reinstall and keeps the previous launcher on a failed version check', (t) => {
  const { repo, dir, entry, target } = fixture(t);
  mkdirSync(dir);
  const other = join(dir, 'sacty-v2');
  writeFileSync(other, 'personal');
  writeFileSync(target, '#!/bin/sh\n# sacty-launcher: npm run cli:install が作った sacty の起動の入口\n# v1\n');
  install(repo, dir);
  const contents = readFileSync(target, 'utf8');
  assert.ok(contents.includes('bin/sacty-v2'));
  install(repo, dir);
  writeFileSync(entry, "console.log('wrong version')");
  assert.throws(() => install(repo, dir), /版が一致/);
  assert.equal(readFileSync(target, 'utf8'), contents);
  assert.equal(readFileSync(other, 'utf8'), 'personal');
  assert.deepEqual(readdirSync(dir).sort(), ['sacty', 'sacty-v2']);
});

test('leaves foreign launchers, links and directories untouched', (t) => {
  const { repo, dir, target, root } = fixture(t);
  mkdirSync(dir);
  writeFileSync(target, '#!/bin/sh\n# personal\n');
  assert.throws(() => install(repo, dir), /SACTY_BIN_DIR/);
  assert.equal(readFileSync(target, 'utf8'), '#!/bin/sh\n# personal\n');
  rmSync(target);
  const destination = join(root, 'missing');
  symlinkSync(destination, target);
  assert.throws(() => install(repo, dir), /上書き/);
  assert.equal(readlinkSync(target), destination);
  assert.equal(existsSync(destination), false);
  rmSync(target);
  mkdirSync(target);
  assert.throws(() => install(repo, dir), /上書き/);
});

test('PATH diagnostics ignore npm additions and recognize aliases of the destination directory', (t) => {
  const { root, repo, dir, target } = fixture(t);
  install(repo, dir);
  const alias = join(root, 'link');
  symlinkSync(dir, alias);
  const first = join(root, 'sacty');
  writeFileSync(first, '', { mode: 0o755 });
  const path = [
    join(repo, 'node_modules', '.bin'),
    join(root, 'node_modules', '.bin'),
    '/npm/node-gyp-bin',
    root,
    alias,
  ];
  assert.deepEqual(shellPath(repo, path.join(delimiter), false), path);
  const dirs = shellPath(repo, path.join(delimiter), true);
  assert.deepEqual(dirs, [root, alias]);
  assert.ok(pathWarning(target, dirs)?.includes(first));
  const outside = pathWarning(target, [root])!;
  assert.ok(outside.includes(first) && outside.includes(dir));
  assert.match(outside, /フルパス/);
  assert.match(pathWarning(target, [])!, /追加/);
  assert.equal(pathWarning(target, [alias, root]), undefined);
});
