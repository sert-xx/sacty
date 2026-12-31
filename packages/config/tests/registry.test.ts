import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { readRegistry } from '../src/registry.js';
import type { Registry, RegistryOptions } from '../src/registry.js';

const url = 'https://github.com/example/project-context.git';
const other = 'https://github.com/example/other-context.git';

interface Place {
  home: string;
  /** Writes ~/.sacty/config.yaml. */
  register(text: string): Promise<string>;
  read(env?: NodeJS.ProcessEnv, options?: Partial<RegistryOptions>): Promise<Registry>;
}

async function place(t: TestContext): Promise<Place> {
  const home = await mkdtemp(join(tmpdir(), 'sacty-registry-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return {
    home,
    async register(text) {
      const file = join(home, '.sacty', 'config.yaml');
      await mkdir(join(home, '.sacty'), { recursive: true });
      await writeFile(file, text);
      return file;
    },
    read: (env = {}, options = {}) =>
      readRegistry({
        env: { HOME: home, ...env },
        settingsProjects: [],
        state: join(home, '.sacty-v2'),
        ...options,
      }),
  };
}

const names = ({ registrations }: Registry): string[] => Object.keys(registrations);
const json = (value: unknown): NodeJS.ProcessEnv => ({ SACTY_PROJECTS_JSON: JSON.stringify(value) });

test('a name and a URL in the default file are enough', async (t) => {
  const { read, register } = await place(t);
  await register(`projects:\n  sacty: ${url}\n`);
  assert.deepEqual(await read(), {
    source: 'default',
    registrations: { sacty: url },
    faults: {},
    warnings: [],
  });
});

test('each source is used alone, and the projects of the settings stay', async (t) => {
  const { home, read, register } = await place(t);
  // Neither case may open the default file, so a broken one must not matter.
  await register('projects: [');
  const file = join(home, 'projects.yaml');
  await writeFile(file, `projects: {shared: "${url}"}\n`);

  const only = await read({}, { settingsProjects: ['demo'] });
  assert.deepEqual([only.source, names(only)], ['settings', []]);
  for (const settingsProjects of [[], ['demo']]) {
    const fromFile = await read({ SACTY_CONFIG: file }, { settingsProjects });
    assert.deepEqual([fromFile.source, names(fromFile)], ['file', ['shared']]);
    const fromJson = await read(json({ team: url }), { settingsProjects });
    assert.deepEqual([fromJson.source, names(fromJson)], ['environment', ['team']]);
  }
  await assert.rejects(read(), /config\.yaml: YAML の構文/);
});

test('both variables are an error, and an empty one is not selected', async (t) => {
  const { home, read } = await place(t);
  const both = { ...json({ team: url }), SACTY_CONFIG: join(home, 'missing.yaml') };
  await assert.rejects(read(both), /同時に指定できません/);
  await assert.rejects(read(both, { settingsProjects: ['demo'] }), /同時に指定できません/);
  assert.equal((await read({ ...both, SACTY_CONFIG: '' })).source, 'environment');
  assert.equal((await read({ SACTY_CONFIG: '', SACTY_PROJECTS_JSON: '' })).source, 'default');
});

test('a name that the settings also have is unusable in both', async (t) => {
  const { read } = await place(t);
  const registry = await read(json({ demo: url, team: other, app: 'broken' }), {
    settingsProjects: ['demo', 'app'],
  });
  assert.deepEqual(names(registry), ['team']);
  assert.deepEqual(Object.keys(registry.faults), ['demo', 'app']);
  for (const { code, message } of Object.values(registry.faults)) {
    assert.equal(code, 'ambiguous');
    assert.match(message, /どちらも使えません.*SACTY_PROJECTS_JSON/);
  }
});

test('an invalid entry leaves the other ones usable', async (t) => {
  const { read, register } = await place(t);
  await register(`projects:
  good: ${url}
  token: https://synthetic@github.com/example/project
  local: /srv/git/app
  settings: {path: ./app, checks: [[synthetic]]}
  empty:
  number: 1
  bad name: ${other}
  constructor: ${other}
`);
  const registry = await read();
  assert.deepEqual(names(registry), ['good', 'constructor']);
  const expected = {
    token: /認証情報/,
    local: /手元のパス/,
    settings: /-config の運用設定/,
    empty: /文字列/,
    number: /文字列/,
    '（不正な名前）': /登録の名前が不正/,
  };
  assert.deepEqual(Object.keys(registry.faults), Object.keys(expected));
  for (const [name, reason] of Object.entries(expected)) {
    const { code, message } = registry.faults[name];
    assert.equal(code, 'invalid', name);
    assert.match(message, reason);
    assert.match(message, /管理者が 登録ファイル（~\/\.sacty\/config\.yaml） を直し/);
  }
  assert.ok(!JSON.stringify(registry).includes('synthetic'));

  const input = `{"__proto__": "${url}", "list": ["${url}"], "good": "${url}"}`;
  const fromJson = await read({ SACTY_PROJECTS_JSON: input });
  assert.deepEqual([names(fromJson), Object.keys(fromJson.faults)], [['good'], ['（不正な名前）', 'list']]);
});

test('two names for one repository work with a warning', async (t) => {
  const { read } = await place(t);
  const registry = await read(json({ a: url, b: 'git@github.com:Example/project-context.git', c: other }));
  assert.deepEqual(names(registry), ['a', 'b', 'c']);
  assert.equal(registry.warnings.length, 1);
  assert.match(registry.warnings[0] ?? '', /^a、b は同じ Git/);
});

test('repeated names and broken text stop the start without their content', async (t) => {
  const { read, register } = await place(t);
  for (const text of [
    `{"a": "${url}", "a": "${other}"}`,
    '{"a": "https://synthetic@github.com/example/project"',
    '["synthetic"]',
    '"synthetic"',
  ]) {
    await assert.rejects(
      read({ SACTY_PROJECTS_JSON: text }),
      (error) =>
        error instanceof Error &&
        error.message.startsWith('SACTY_PROJECTS_JSON') &&
        !`${error.stack} ${String(error.cause)}`.includes('synthetic'),
      text,
    );
  }
  await register(`projects:\n  a: ${url}\n  a: ${other}\n`);
  await assert.rejects(read(), /重複した項目.*3 行目/);
  await register('projects: [synthetic]\n');
  await assert.rejects(read(), /projects には項目の集まり/);
});

test('only the default source may be missing or empty', async (t) => {
  const { home, read, register } = await place(t);
  const none = { source: 'default', registrations: {}, faults: {}, warnings: [] };
  assert.deepEqual(await read(), none);
  assert.deepEqual(await read({ HOME: undefined }), none);
  // Looking for the file must not create its folder.
  assert.deepEqual(await readdir(home), []);

  for (const text of ['', '# comment\r\n\r\n', 'projects:\n']) {
    const file = await register(text);
    assert.deepEqual(await read(), none, text);
    await assert.rejects(read({ SACTY_CONFIG: file }), /登録がありません.*projects: \{\}/, text);
  }
  await assert.rejects(read({ SACTY_CONFIG: join(home, 'missing.yaml') }), /読み取れません/);
});

test('an empty list that somebody wrote is told apart from a missing one', async (t) => {
  const { read, register } = await place(t);
  const cleared = { registrations: {}, faults: {}, warnings: [], cleared: true };
  const file = await register('projects: {}\n');
  assert.deepEqual(await read(), { source: 'default', ...cleared });
  assert.deepEqual(await read({ SACTY_CONFIG: file }), { source: 'file', ...cleared });
  assert.deepEqual(await read(json({})), { source: 'environment', ...cleared });
  // The projects of the settings are not affected, because the default file is not read.
  assert.equal('cleared' in (await read({}, { settingsProjects: ['demo'] })), false);
});

test('a file for another purpose is explained and stays unchanged', async (t) => {
  const { home, read, register } = await place(t);
  for (const [text, expected] of [
    [`version: 1\nprojects: {a: "${url}"}\n`, /version は.*運用設定は -config/],
    ['version: 1\nbackends: {local: {secret: synthetic}}\n', /version は.*運用設定は -config/],
    [
      `projects: {a: "${url}"}\ngit_access: {credentials: {github.com: synthetic}}\n`,
      /git_access は運用設定の項目.*運用設定は -config.*SACTY_CONFIG/,
    ],
    [
      // Moving it to the settings would only lead to the next error.
      `projects: {a: "${url}"}\npr_first: [synthetic/app]\n`,
      /config\.yaml: pr_first は廃止しました。この項目を削除/,
    ],
    ['pr_first: []\ngateway: {token: synthetic}\n', /gateway は登録ファイル.*旧版.*変更せずに残し/],
    ['version: 1\ngateway: {token: synthetic}\n', /gateway は.*旧版.*変更せずに残し.*SACTY_CONFIG/],
    // A file of the earlier version stays one, even if somebody has added a setting to it.
    ['git_access: {}\ngateway: {token: synthetic}\n', /gateway は登録ファイル.*旧版.*変更せずに残し/],
    ['"synthetic value": 1\n', /不明な項目 は/],
  ] as const) {
    const file = await register(text);
    await assert.rejects(
      read(),
      (error) => error instanceof Error && expected.test(error.message) && !error.message.includes('synthetic'),
      text,
    );
    assert.equal(await readFile(file, 'utf8'), text);
  }
  assert.deepEqual(await readdir(join(home, '.sacty')), ['config.yaml']);
});

test('the file must be a regular one, and its folder cannot hold the state', async (t) => {
  const { home, read, register } = await place(t);
  const file = await register(`projects: {a: "${url}"}\n`);
  await symlink(file, join(home, 'link.yaml'));
  await assert.rejects(read({ SACTY_CONFIG: join(home, 'link.yaml') }), /読み取れません/);
  await assert.rejects(read({ SACTY_CONFIG: join(home, '.env.yaml') }), /専用の YAML/);
  await assert.rejects(read({ SACTY_CONFIG: join(home, 'projects.json') }), /専用の YAML/);

  const folder = join(home, '.sacty');
  await symlink(folder, join(home, 'state'));
  for (const state of [folder, join(home, 'state')]) {
    await assert.rejects(read({}, { state }), /状態の保存先に使えません/);
    await assert.rejects(read({ SACTY_CONFIG: file }, { state }), /状態の保存先に使えません/);
  }
  assert.deepEqual(names(await read({}, { state: '' })), ['a']);

  await rm(file);
  await symlink(join(home, 'missing.yaml'), file);
  await assert.rejects(read(), /読み取れません/);
});
