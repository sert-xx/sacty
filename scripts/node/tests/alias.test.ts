import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { bundle, programs, root } from '../bundle.js';

const run = promisify(execFile);

test('別の場所に作った別名から起動しても、同じ配布物の v2 として動く', { timeout: 60_000 }, async (t) => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'sacty-alias-test-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = path.join(directory, 'release/bin');
  const home = path.join(directory, 'home');
  const alias = path.join(directory, 'alias/sacty');
  for (const folder of [bin, path.join(home, '.sacty'), path.dirname(alias)]) {
    await mkdir(folder, { recursive: true });
  }
  const program = path.join(bin, programs.cli);
  await writeFile(program, await bundle(path.join(root, 'apps/cli/src/main.ts')), { mode: 0o755 });
  const control = path.join(bin, programs.control);
  await writeFile(control, 'console.log(JSON.stringify(process.argv.slice(1)));\n');
  await symlink(program, alias);
  // 旧版の設定と DB の代わり。設定は、読めば別のエラーになる内容にする。
  await writeFile(path.join(home, '.sacty/config.yaml'), 'gateway: {}\n');
  await writeFile(path.join(home, '.sacty/sacty.db'), 'synthetic\n');

  const PATH = [path.dirname(process.execPath), process.env.PATH ?? ''].join(path.delimiter);
  const options = { cwd: home, env: { HOME: home, PATH } };
  for (const file of [program, alias]) {
    assert.match((await run(file, ['version'], options)).stdout, /^sacty-v2 \d+\.\d+\.\d+\S*\n$/);
    assert.match((await run(file, ['help'], options)).stdout, /^Sacty {2}調査/);
    const up = await run(file, ['up', '--port', '4790'], options);
    assert.deepEqual(JSON.parse(up.stdout), [control, 'serve', '-listen=127.0.0.1:4790']);
    // 別のデーモンのポートを黙って無視しない。
    await assert.rejects(run(file, ['up', '--daemon-port', '4710'], options), {
      code: 1,
      stdout: '',
      stderr: /--daemon-port.*--port/m,
    });
    // 別名の隣ではなく、実体の隣にあるプログラムへ続ける。
    const { stdout } = await run(file, ['serve', '-listen', '127.0.0.1:0'], options);
    assert.deepEqual(JSON.parse(stdout), [control, 'serve', '-listen', '127.0.0.1:0']);
  }
  assert.deepEqual((await readdir(home, { recursive: true })).sort(), [
    '.sacty',
    '.sacty/config.yaml',
    '.sacty/sacty.db',
  ]);
});
