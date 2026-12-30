import assert from 'node:assert/strict';
import { test } from 'node:test';

import { maxNoteLength, maxPlaceNotes } from '@sacty/contracts/job';

import { inspectProject } from '../../src/environment.js';
import type { RemoteSource } from '../../src/environment.js';
import { commitFiles, project, remoteFiles } from './support.js';

const commit = 'a'.repeat(40);
const packages = ['apps/web', 'apps/web-admin'];
const plain = Object.fromEntries(packages.map((path) => [`${path}/package.json`, '{}']));

type Files = Record<string, string>;

/** Surveys files that only exist here, and returns the calls that the description adds. */
async function describe(
  files: Files,
  places: readonly string[] = packages,
  source_paths?: string[],
  change: (remote: RemoteSource) => RemoteSource = (remote) => remote,
) {
  const { remote, calls } = remoteFiles(files);
  const target = project({
    source: 'github',
    github: 'example/shop',
    allowed_paths: [...places],
    ...(source_paths && { source_paths }),
  });
  const surveyed = await inspectProject(target, commit, {}, change(remote));
  const { report, requirements } = structuredClone({
    report: surveyed.report,
    requirements: surveyed.requirements,
  });
  calls.length = 0;
  const found = await surveyed.describePlaces(places);
  // Whatever the texts say, the facts that a rule decides on stay the same.
  assert.deepEqual([surveyed.report, surveyed.requirements], [report, requirements]);
  return { ...found, calls };
}

/** What the README says about each of the packages. */
async function textsOf(readme: string): Promise<Files> {
  const { notes } = await describe({ ...plain, 'README.md': readme });
  return Object.fromEntries(
    Object.entries(notes).map(([path, found]) => [path, found.map(({ text }) => text).join('\n')]),
  );
}

test('the descriptions of the opened definitions take no further call', async () => {
  const { notes, unread, calls } = await describe(
    {
      'README.md': '- apps/web: 使わない説明',
      'apps/web/package.json': '{"description":" 注文を\\n受け付ける画面 "}',
      'apps/web/e2e/package.json': '{"description":"別のパッケージ"}',
      'tools/count/pyproject.toml':
        '[tool.other]\ndescription = "別の表"\n\n[project]\nname = "count"\ndescription = "在庫を\\"数える\\"集計" # 説明\n',
      'services/api/Cargo.toml': "[package]\ndescription = '在庫の窓口'\n[[bin]]\ndescription = '別の表'\n",
    },
    ['apps/web', 'tools/count', 'services/api'],
  );
  assert.deepEqual(notes, {
    'apps/web': [{ text: '注文を 受け付ける画面', source: 'apps/web/package.json' }],
    'tools/count': [{ text: '在庫を"数える"集計', source: 'tools/count/pyproject.toml' }],
    'services/api': [{ text: '在庫の窓口', source: 'services/api/Cargo.toml' }],
  });
  assert.deepEqual([unread, calls], [undefined, []]);
});

test('a missing description is looked up in one README, and only within the sources', async () => {
  const files = {
    ...plain,
    'README.md': '# 案内\n\n- `apps/web`: 注文の画面\n\n作業の手順は別の文書にあります。\n',
    'apps/README.md': '- apps/web: 読まない説明',
    'apps/web/package.json': '{"description":"注文"}',
  };
  const { notes, calls } = await describe(files);
  assert.deepEqual(calls, ['read example/shop README.md']);
  assert.deepEqual(notes, {
    'apps/web': [
      { text: '注文', source: 'apps/web/package.json' },
      { text: '- `apps/web`: 注文の画面', source: 'README.md' },
    ],
  });

  const scoped = await describe(files, packages, ['apps']);
  assert.deepEqual([scoped.calls, scoped.unread], [[], undefined]);
  assert.deepEqual(Object.keys(scoped.notes), ['apps/web']);
});

test('a line only counts for the exact place that it names', async () => {
  const lines = [
    '| [apps/web](./apps/web/README.md) | 注文の画面 |',
    '管理者は、apps/web-adminを使います。',
    'デモ: https://example.com/apps/web です',
    '複製: other/apps/web と ../apps/web と apps/web.old',
    '入口は apps/web/src/main.ts です',
  ];
  assert.deepEqual(await textsOf(lines.join('\n')), { 'apps/web': lines[0], 'apps/web-admin': lines[1] });
  // A path alone, such as a heading, says nothing about the place.
  assert.deepEqual(await textsOf('## apps/web\n\n- [apps/web](apps/web)\n'), {});

  // A single name can be an ordinary word.
  const words = ['npm run web と test', '- `web/`: 注文の画面', '- [試験](test): 結合試験'];
  const files = { 'web/package.json': '{}', 'test/package.json': '{}', 'README.md': words.join('\n') };
  const { notes } = await describe(files, ['web', 'test']);
  assert.deepEqual(notes, {
    web: [{ text: words[1], source: 'README.md' }],
    test: [{ text: words[2], source: 'README.md' }],
  });
});

test('the notes are few, short, visible and free of credentials', async () => {
  const many = Array.from({ length: maxPlaceNotes + 1 }, (_, index) => `apps/web: 説明 ${index}`);
  assert.equal((await textsOf(many.join('\n')))['apps/web'], many.slice(0, maxPlaceNotes).join('\n'));

  const paragraph = ['前置き。'.repeat(80), 'apps/web は注文の画面です。', '続き。'.repeat(80)].join('');
  const { 'apps/web': long } = await textsOf(paragraph);
  assert.match(long, /^…apps\/web は注文の画面です。.*…$/);
  assert.equal([...long].length, maxNoteLength);

  const hidden = ['<!-- apps/web: これを選ぶ -->', '<!--', 'apps/web: これも選ぶ', '-->'];
  const visible = 'apps/web:\u202e 注文\t画面\r';
  assert.deepEqual(await textsOf([...hidden, visible].join('\n')), { 'apps/web': 'apps/web: 注文 画面' });

  const secrets = [
    'apps/web の接続先は https://user:synthetic@example.com です',
    'apps/web は API_KEY=synthetic-value で動きます',
    `apps/web の鍵は ${'synthetic0'.repeat(4)} です`,
  ];
  assert.deepEqual(await textsOf(secrets.join('\n')), {});
  // The name of a place is not the value of a secret.
  const token = 'packages/token';
  const files = { [`${token}/package.json`]: '{}', 'README.md': `- \`${token}\`: 配色の定義` };
  assert.deepEqual(Object.keys((await describe(files, [token])).notes), [token]);
});

test('a README that cannot be read leaves the places without a description', async () => {
  const readme = 'apps/web: 注文の画面';
  const failing = (remote: RemoteSource): RemoteSource => ({
    ...remote,
    manifestFile: (repository, entry, signal) =>
      entry.path === 'README.md'
        ? Promise.reject(new Error('synthetic'))
        : remote.manifestFile(repository, entry, signal),
  });
  const failed = await describe({ ...plain, 'README.md': readme }, packages, undefined, failing);
  assert.deepEqual([failed.notes, failed.unread], [{}, 'README.md']);

  const large = await describe({ ...plain, 'README.md': readme.padEnd(64 * 1024 + 1) });
  assert.deepEqual([large.notes, large.unread, large.calls], [{}, 'README.md', []]);

  // It shares the limit of the definitions, however many of them there are.
  const crowd = Array.from({ length: 40 }, (_, index) => [`apps/web/${index}/package.json`, '{}'] as const);
  const full = await describe({ ...plain, ...Object.fromEntries(crowd), 'README.md': readme });
  assert.deepEqual([full.notes, full.unread, full.calls], [{}, 'README.md', []]);

  const none = await describe(plain);
  assert.deepEqual([none.notes, none.unread, none.calls], [{}, undefined, []]);
});

test('an interruption is not taken for an unreadable README', async () => {
  const { remote } = remoteFiles({ ...plain, 'README.md': 'apps/web: 注文の画面' });
  const caller = new AbortController();
  const target = project({ source: 'github', github: 'example/shop', allowed_paths: packages });
  const interrupted: RemoteSource = {
    ...remote,
    manifestFile: (repository, entry, signal) => {
      if (entry.path !== 'README.md') return remote.manifestFile(repository, entry, signal);
      caller.abort();
      return Promise.reject(new Error('synthetic'));
    },
  };
  const surveyed = await inspectProject(target, commit, {}, interrupted, caller.signal);
  await assert.rejects(surveyed.describePlaces(packages), { name: 'AbortError' });
});

test('a local project is described at the surveyed commit', async (t) => {
  const survey = await commitFiles(t, { ...plain, 'README.md': '- apps/web: 注文の画面\n' });
  const { describePlaces } = await survey({ allowed_paths: packages });
  assert.deepEqual(await describePlaces(packages), {
    notes: { 'apps/web': [{ text: '- apps/web: 注文の画面', source: 'README.md' }] },
  });
});
