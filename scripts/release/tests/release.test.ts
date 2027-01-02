import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { root } from '../../node/bundle.js';
import { linksOf } from '../../node/tests/documents.js';
import { archive, type Entry } from '../archive.js';
import {
  archiveName,
  createManifest,
  findForbidden,
  findMissing,
  folderName,
  isReadyFile,
  type Kind,
  kinds,
  listFiles,
  manifestName,
  type Origin,
  parseManifest,
  programType,
  readEntries,
  sha256,
  sumsName,
} from '../contents.js';
import { readSource } from '../origin.js';
import { checkPaths, checkPrograms, verifyArchives } from '../verify.js';

const origin: Origin = { version: '0.0.0-test.1', commit: 'a'.repeat(40), committed: 1_700_000_000 };

async function temporary(t: TestContext): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-release-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const entry = (file: string, text = file): Entry => ({
  path: file,
  data: Buffer.from(text),
  executable: false,
});

/** 必要なファイルだけを、名前を内容にして並べる。 */
const contents = (kind: Kind): Entry[] => findMissing([], kind).map((file) => entry(file));

async function save(root: string, entries: readonly Entry[]): Promise<void> {
  for (const { path: file, data } of entries) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), data);
  }
}

interface Changes {
  origin?: Partial<Origin>;
  entries?: Entry[];
  /** 記録を作った後に加える、記録にないファイル。 */
  extra?: Entry[];
}

/** 小さな配布物の一式を作る。 */
async function distribute(dist: string, changes: Partial<Record<Kind, Changes>> = {}): Promise<void> {
  const sums: string[] = [];
  for (const kind of kinds) {
    const change = changes[kind] ?? {};
    const from = { ...origin, ...change.origin };
    const entries = change.entries ?? contents(kind);
    const record = entry(manifestName, JSON.stringify(createManifest(kind, from, entries)));
    const folder = folderName(from.version, kind);
    const all = [record, ...entries, ...(change.extra ?? [])];
    const data = archive(
      all.map((item) => ({ ...item, path: `${folder}/${item.path}` })),
      from.committed,
    );
    const name = archiveName(from.version, kind);
    await writeFile(path.join(dist, name), data);
    sums.push(`${sha256(data)}  ${name}\n`);
  }
  await writeFile(path.join(dist, sumsName), sums.join(''));
}

test('OS の tar で展開でき、作った人の名前を含まない', async (t) => {
  const directory = await temporary(t);
  const long = `${'directory/'.repeat(12)}file.txt`;
  const entries: Entry[] = [
    { path: 'bin/program', data: Buffer.from('x'.repeat(513)), executable: true },
    entry('empty', ''),
    entry(long, '長い名前'),
  ];
  const file = path.join(directory, 'a.tar.gz');
  const place = path.join(directory, 'out');
  await mkdir(place);
  await writeFile(file, archive(entries, origin.committed));
  execFileSync('tar', ['-xzf', file, '-C', place]);

  assert.deepEqual(await listFiles(place), ['bin/program', long, 'empty']);
  assert.deepEqual(await readEntries(place, ['bin/program', 'empty', long]), entries);
  const listed = execFileSync('tar', ['-tvzf', file], { encoding: 'utf8' });
  for (const line of listed.trimEnd().split('\n')) assert.match(line, /^-rw(x|-)r-(x|-)r-(x|-)\s+0[ /]/);
});

test('配布物の名前に収まらないファイルは、壊れた名前にせず断る', () => {
  assert.throws(() => archive([entry('x'.repeat(101))], 0), /長すぎます/);
  assert.throws(() => archive([entry('改行\n')], 0), /使えない文字/);
});

test('すぐ使える配布物には、起動とデモに使うファイルだけを選ぶ', () => {
  for (const file of [
    'README.en.md',
    'demo.sh',
    'docker/images/Dockerfile',
    'packages/system/src/outbound.ts',
    'LICENSE.Kouba',
    'scripts/oidc/render.sh',
  ]) {
    assert.ok(isReadyFile(file), file);
  }
  for (const file of [
    'Makefile',
    'apps/cli/src/main.ts',
    'packages/system/src/process.ts',
    'docker/Dockerfile.test',
    'docker/test-skill.mjs',
    'scripts/oidc/check.sh',
  ]) {
    assert.ok(!isReadyFile(file), file);
  }
});

test('作業イメージが読む観点の資料を、ソースと配布版の両方で検査する', () => {
  const references = globSync('assets/review/review-*/**/*.md', { cwd: root }).sort();
  assert.ok(references.length > 0);
  for (const kind of kinds) {
    const required = findMissing([], kind)
      .filter((path) => path.startsWith('assets/review/'))
      .sort();
    assert.deepEqual(required, references);
    assert.ok(required.every(isReadyFile));
  }
});

test('画面のビルドが読む利用条件の原文は、すべてソースの配布物に必須とする', () => {
  const originals = globSync('licenses/*.txt', { cwd: root }).sort();
  assert.ok(originals.length > 0);
  assert.deepEqual(
    findMissing([], 'source').filter((file) => file.startsWith('licenses/')),
    originals,
  );
});

const read = (name: string): string => readFileSync(path.join(root, name), 'utf8');
/** すぐ使える配布物に入る資料。 */
const documents = globSync(['*.md', 'docs/*.md', 'docs/{spec,user}/*.md', 'docker/images/*.md'], {
  cwd: root,
}).filter(isReadyFile);

// ソースの配布物には、配布できないもの以外をすべて入れる。
test('日英の入口と図版は、すぐ使える配布物とソースの配布物の両方に入る', () => {
  const entries = [
    'README.md',
    'README.en.md',
    'docs/README.md',
    'docs/spec/README.md',
    'docs/spec/README.en.md',
    'docs/user/README.md',
    'docs/user/README.en.md',
    ...['pr-review', 'automation', 'bundles', 'operations', 'audit'].flatMap((topic) => [
      `docs/${topic}.md`,
      `docs/${topic}.en.md`,
    ]),
  ];
  for (const name of entries) assert.ok(documents.includes(name), name);
  for (const file of [...entries, 'docs/images/list.en.png', 'docs/user/list.webp']) {
    assert.ok(isReadyFile(file), file);
    assert.deepEqual(findForbidden([file]), []);
  }
});

// ソースコードを指すリンクだけは、ソースの配布物で開くと START.md で案内している。
test('すぐ使える配布物の資料は、同梱したファイルかソースコードだけを指す', () => {
  assert.ok(documents.includes('START.md'));
  for (const name of documents) {
    for (const link of linksOf(read(name))) {
      const [file] = link.split('#');
      if (!file || /^[a-z]+:/.test(link)) continue;
      const target = path.posix.join(path.posix.dirname(name), file);
      assert.ok(isReadyFile(target) || /^(apps|packages|scripts)\//.test(target), `${name}: ${link}`);
      assert.deepEqual(findForbidden([target]), [], `${name}: ${link}`);
    }
  }
});

// 検査だけに使い、ソースの配布物にしか入れないもの。利用に必要なスクリプトは、ここに加えずに同梱する。
const testScripts =
  /^scripts\/(?:(?:test-[\w-]+|selected-tests|oidc\/(?:test|check|login\/test))\.sh|contract\/manager\.ts)$/;

test('資料が案内するスクリプトは、同梱したものか、ソースだけで使う検査にする', () => {
  let checked = 0;
  for (const name of documents) {
    // ../scripts のリンクは、上の試験で調べる。
    for (const [script] of read(name).matchAll(/(?<![\w./-])scripts\/[\w./-]+\.(?:sh|ts)\b/g)) {
      assert.ok(existsSync(path.join(root, script)), `${name}: ${script}`);
      assert.ok(isReadyFile(script) || testScripts.test(script), `${name}: ${script}`);
      checked++;
    }
  }
  assert.ok(checked > 0);
  const start = read('START.md');
  const shipped = globSync('scripts/**/*', { cwd: root }).filter(isReadyFile);
  assert.ok(shipped.length > 0);
  for (const script of shipped) assert.ok(start.includes(`\`${script}\``), `START.md: ${script}`);
});

// すぐ使える配布物に Makefile はない。準備の代わりがないと、資料の最初の行で止まる。
test('資料が準備に使う make の対象には、START.md に読み替えがある', () => {
  const start = read('START.md');
  const makefile = read('Makefile');
  let checked = 0;
  for (const name of documents) {
    for (const [, words] of read(name).matchAll(/(?:^ *|`)make ([^`#\n]+)/gm)) {
      for (const target of words.split(' ').filter((word) => /^[a-z][a-z-]*$/.test(word))) {
        assert.ok(makefile.includes(`\n${target}:`), `${name}: make ${target}`);
        if (/test|check|contract|integration|^dist$/.test(target)) continue;
        assert.ok(start.includes(`| \`make ${target}\` |`), `${name}: make ${target}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 0);
});

test('CommonJS を指定した package.json の下に展開しても、プログラムを起動できる', async (t) => {
  const [work, home] = [await temporary(t), await temporary(t)];
  const directory = path.join(work, 'sacty-v2');
  const program = [
    '#!/usr/bin/env node',
    "import process from 'node:process';",
    `if (process.argv[2] === 'version') console.log('sacty-v2 ${origin.version}');`,
    'process.exitCode = process.argv.length > 2 ? 0 : 2;',
  ].join('\n');
  const names = ['bin/sacty', 'bin/sacty-v2', 'bin/sacty-runtime'];
  const review = globSync(['docker/review/*.mjs', 'packages/system/package.json', 'packages/system/src/*'], {
    cwd: root,
  }).filter(isReadyFile);
  await save(directory, [
    programType,
    ...names.map((name) => entry(name, program)),
    ...(await readEntries(root, review)),
  ]);
  for (const name of names) await chmod(path.join(directory, name), 0o755);

  checkPrograms({ directory, manifest: createManifest('ready', origin, []) }, home);
  const parent: unknown = JSON.parse(readFileSync(path.join(work, 'package.json'), 'utf8'));
  assert.deepEqual(parent, { type: 'commonjs' });
});

test('非公開の資料、作業データ、秘密を置くファイルを見つける', () => {
  const unwanted = [
    'docs/pbi/a.md',
    'docs/pbi/language/screen.png',
    '.local/a',
    'a/node_modules/b',
    '.env',
    'a/.env.local',
    'a.pem',
    'examples/a.local.yaml',
  ];
  assert.deepEqual(findForbidden([...unwanted, 'examples/a.yaml', 'src/environment.ts']), unwanted);
});

test('記録の位置は、展開先の中だけを指せる', () => {
  const manifest = createManifest('source', origin, [entry('a/b')]);
  assert.deepEqual(parseManifest(JSON.stringify(manifest)), manifest);
  for (const file of ['../a', '/a', 'a/../b', 'a\\b', '']) {
    assert.throws(() => parseManifest(JSON.stringify({ ...manifest, files: { [file]: '' } })), /形式/);
  }
});

test('そろった配布物を展開して、すぐ使える方の場所を返す', async (t) => {
  const [dist, work] = [await temporary(t), await temporary(t)];
  await distribute(dist);
  const { directory, manifest } = await verifyArchives(dist, work);
  assert.equal(path.basename(directory), `sacty-v2-${origin.version}`);
  assert.equal(manifest.commit, origin.commit);
});

const without = (kind: Kind, file: string): Entry[] => contents(kind).filter((item) => item.path !== file);

const broken: { name: string; kind: Kind; change: Changes; reason: RegExp }[] = [
  {
    name: '別のコミットから作った組',
    kind: 'ready',
    change: { origin: { commit: 'b'.repeat(40) } },
    reason: /コミットが違います/,
  },
  {
    name: '内容が違う共通のファイル',
    kind: 'ready',
    change: { entries: [entry('LICENSE', 'old'), ...without('ready', 'LICENSE')] },
    reason: /内容が違います:\nLICENSE/,
  },
  {
    name: 'ローカル起動の入口がない',
    kind: 'ready',
    change: { entries: without('ready', 'bin/sacty') },
    reason: /必要なファイルがありません: bin\/sacty$/,
  },
  {
    name: '足りないプログラム',
    kind: 'ready',
    change: { entries: without('ready', 'bin/sacty-manager') },
    reason: /必要なファイルがありません: bin\/sacty-manager/,
  },
  {
    name: '記録にない古い画面のファイル',
    kind: 'ready',
    change: { extra: [entry('apps/web/out/old.js')] },
    reason: /記録にありません: apps\/web\/out\/old\.js/,
  },
  {
    name: '非公開の資料',
    kind: 'source',
    change: { entries: [...contents('source'), entry('docs/pbi/a.md')] },
    reason: /配布できないファイルです: docs\/pbi\/a\.md/,
  },
];
for (const { name, kind, change, reason } of broken) {
  test(`配布の前に見つける: ${name}`, async (t) => {
    const [dist, work] = [await temporary(t), await temporary(t)];
    await distribute(dist, kind === 'source' ? { source: change } : { ready: change });
    await assert.rejects(verifyArchives(dist, work), reason);
  });
}

test('SHA-256 が違う配布物は展開しない', async (t) => {
  const [dist, work] = [await temporary(t), await temporary(t)];
  await distribute(dist);
  await writeFile(path.join(dist, archiveName(origin.version, 'source')), 'changed');
  await assert.rejects(verifyArchives(dist, work), /SHA-256 が一致しません/);
  assert.deepEqual(await listFiles(work), []);
});

test('組み立てた場所の絶対パスが残っていれば止める', () => {
  assert.throws(() => checkPaths([entry('a', 'x /build/place/src y')], '/build/place'), /絶対パス/);
  assert.doesNotThrow(() => checkPaths([entry('a', './src')], '/build/place'));
});

test('受け取ったソースは、記録と一致するときだけ同じ出典で配布できる', async (t) => {
  const root = await temporary(t);
  const entries = [entry('a.txt'), entry('src/b.ts')];
  const record = entry(manifestName, JSON.stringify(createManifest('source', origin, entries)));
  // bin は、組み立てると増えるファイル。ソースに含めない。
  await save(root, [...entries, record, entry('bin/program')]);

  const source = await readSource(root);
  assert.deepEqual(source.origin, origin);
  assert.deepEqual(source.entries.map((item) => item.path).sort(), ['a.txt', 'src/b.ts']);

  await save(root, [entry('a.txt', 'changed')]);
  await assert.rejects(readSource(root), /変わっています[^]*内容が違います: a\.txt/);
  await rm(path.join(root, 'a.txt'));
  await assert.rejects(readSource(root), /足りません: a\.txt/);
});

test('Git では、コミット済みのファイルだけを出典と一緒に読む', async (t) => {
  const root = await temporary(t);
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', root, ...identity, ...args], { encoding: 'utf8' });
  git('init', '-q', '--template=');
  const manifest = entry('package.json', JSON.stringify({ version: origin.version }));
  await save(root, [manifest, entry('.gitignore', '/bin/\n'), entry('bin/old')]);
  git('add', '.');
  git('-c', 'commit.gpgSign=false', 'commit', '-qm', 'test');

  const source = await readSource(root);
  assert.equal(source.origin.version, origin.version);
  assert.equal(source.origin.commit, git('rev-parse', 'HEAD').trim());
  assert.deepEqual(
    source.entries.map((item) => item.path),
    ['.gitignore', 'package.json'],
  );

  await save(root, [entry('new.txt')]);
  await assert.rejects(readSource(root), /コミットしていない変更/);
});

test('リンクは配布しない', async (t) => {
  const root = await temporary(t);
  await symlink(root, path.join(root, 'link'));
  await assert.rejects(listFiles(root), /通常のファイルではない/);
  await assert.rejects(readEntries(root, ['link']), /通常のファイルではない/);
});
