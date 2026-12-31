import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { describeFailure } from '@sacty/application/errors';

import { openService, resolvePaths } from '../src/start.js';
import { settings, tempDir } from './support.js';

const example = (name: string): string => fileURLToPath(new URL(`../../../examples/${name}`, import.meta.url));

/** Checks what a person would see. */
const shows =
  (expected: RegExp) =>
  (error: unknown): boolean => {
    assert.match(describeFailure(error).message, expected);
    return true;
  };

const isMissing = async (path: string): Promise<void> => {
  await assert.rejects(stat(path), { code: 'ENOENT' });
};

test('the settings of the demo open an empty private journal that can be opened again', async (t) => {
  const state = join(await tempDir(t), 'state');
  const paths = resolvePaths({ config: example('sacty-v2.demo.yaml'), state }, {});
  for (let start = 0; start < 2; start++) {
    const { service, close } = await openService(paths);
    try {
      const { config, revision } = await service.current();
      assert.deepEqual(Object.keys(config.projects), ['stock']);
      assert.equal(revision, 0);
      assert.deepEqual(await service.list(10), []);
    } finally {
      await close();
    }
    await close();
    assert.equal((await stat(state)).mode & 0o777, 0o700);
  }
});

test('a selected database replaces the one in the settings for the cloud', async (t) => {
  const state = join(await tempDir(t), 'state');
  const paths = resolvePaths({ config: example('cloud/sacty-v2.yaml'), state, driver: 'sqlite' }, {});
  const { service, close } = await openService(paths);
  t.after(close);
  const { config } = await service.current();
  assert.deepEqual(config.database, { driver: 'sqlite', dsn: '' });
  assert.equal(config.projects['app']?.source, 'github');
});

test('a database on a server needs its secret but no directory', async (t) => {
  const dir = await tempDir(t);
  const config = join(dir, 'sacty-v2.yaml');
  const state = join(dir, 'state');
  await writeFile(config, `${settings}database: {driver: postgres, dsn: 'env:SACTY_TEST_UNSET_DSN'}\n`);
  for (const place of [state, '']) {
    await assert.rejects(openService({ config, state: place }), (error) => {
      const { message } = describeFailure(error);
      assert.match(message, /認証情報を取得できません/);
      return !message.includes('SACTY_TEST_UNSET_DSN');
    });
  }
  await isMissing(state);
});

test('a directory with only the settings of another product is refused and left alone', async (t) => {
  const dir = await tempDir(t);
  const config = join(dir, 'sacty-v2.yaml');
  const state = join(dir, 'other');
  await writeFile(config, settings);
  await mkdir(state, { mode: 0o700 });
  await writeFile(join(state, 'config.yaml'), 'gateway: {}\n');
  await assert.rejects(openService({ config, state }), shows(/確認できないデータ.*空のディレクトリ/));
  assert.deepEqual(await readdir(state), ['config.yaml']);
  assert.equal(await readFile(join(state, 'config.yaml'), 'utf8'), 'gateway: {}\n');
});

test('a start that fails explains the reason and creates nothing', async (t) => {
  const dir = await tempDir(t);
  const config = join(dir, 'sacty-v2.yaml');
  const state = join(dir, 'state');
  await assert.rejects(openService({ config, state }), shows(/設定ファイル .* を読み取れません/));
  await writeFile(config, `${settings}unexpected: field\n`);
  await assert.rejects(openService({ config, state }), shows(/unexpected は未定義の項目/));
  await writeFile(config, settings);
  await assert.rejects(openService({ config, state: '' }), shows(/-state または SACTY_V2_STATE/));
  await assert.rejects(openService({ config, state }, AbortSignal.abort()), { name: 'AbortError' });
  await isMissing(state);
});
