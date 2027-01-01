import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Entry } from './archive.js';
import {
  archiveName,
  compareFiles,
  findForbidden,
  findMissing,
  folderName,
  type Kind,
  listFiles,
  type Manifest,
  manifestName,
  parseManifest,
  readEntries,
  sha256,
  sumsName,
} from './contents.js';

interface Unpacked {
  /** 展開した配布物の場所。 */
  directory: string;
  manifest: Manifest;
}

/**
 * 受け取る人と同じく、アーカイブと SHA-256 だけから確かめる。work の下に
 * 展開した内容を残し、すぐ使える配布物の場所を返す。
 */
export async function verifyArchives(dist: string, work: string): Promise<Unpacked> {
  const sums = parseSums(await readFile(path.join(dist, sumsName), 'utf8'));
  const source = await unpack(dist, sums, 'source', work);
  const ready = await unpack(dist, sums, 'ready', work);
  if (sums.size !== 2) throw new Error(`${sumsName} に余分なファイルがあります`);

  const [a, b] = [source.manifest, ready.manifest];
  if (a.version !== b.version || a.commit !== b.commit) {
    throw new Error('ソースとすぐ使える配布物の、版か元のコミットが違います');
  }
  const mixed = Object.keys(b.files).filter(
    (file) => Object.hasOwn(a.files, file) && a.files[file] !== b.files[file],
  );
  if (mixed.length > 0) throw new Error(`2 つの配布物で内容が違います:\n${mixed.join('\n')}`);
  return ready;
}

function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.trimEnd().split('\n')) {
    const match = /^([0-9a-f]{64}) {2}([\w.-]+)$/.exec(line);
    if (match === null) throw new Error(`${sumsName} の形式が正しくありません`);
    sums.set(match[2], match[1]);
  }
  return sums;
}

async function unpack(
  dist: string,
  sums: ReadonlyMap<string, string>,
  kind: Kind,
  work: string,
): Promise<Unpacked> {
  const isSource = (name: string): boolean => name.endsWith('-source.tar.gz');
  const name = [...sums.keys()].find((item) => isSource(item) === (kind === 'source'));
  if (name === undefined) throw new Error(`${sumsName} に配布物が 2 つそろっていません`);
  const file = path.join(dist, name);
  if (sha256(await readFile(file)) !== sums.get(name)) throw new Error(`SHA-256 が一致しません: ${name}`);

  const place = path.join(work, kind);
  await mkdir(place);
  execFileSync('tar', ['-xzf', path.resolve(file), '-C', place]);
  const [folder = '', ...others] = await readdir(place);
  const directory = path.join(place, folder);
  const manifest = parseManifest(await readFile(path.join(directory, manifestName), 'utf8'));
  const { version } = manifest;
  if (
    others.length > 0 ||
    manifest.kind !== kind ||
    name !== archiveName(version, kind) ||
    folder !== folderName(version, kind)
  ) {
    throw new Error(`名前と中身の版か種類が違います: ${name}`);
  }

  const files = (await listFiles(directory)).filter((item) => item !== manifestName);
  const problems = [
    ...compareFiles(manifest.files, await readEntries(directory, files)),
    ...findMissing(files, kind).map((item) => `必要なファイルがありません: ${item}`),
    ...findForbidden(files).map((item) => `配布できないファイルです: ${item}`),
  ];
  if (problems.length > 0) throw new Error(`${name}\n${problems.join('\n')}`);
  return { directory, manifest };
}

/** 組み立てに使った場所は、利用者名を含むことがある。 */
export function checkPaths(entries: readonly Entry[], place: string): void {
  const found = entries.filter(({ data }) => Buffer.from(data).includes(place)).map((entry) => entry.path);
  if (found.length > 0) throw new Error(`組み立てた場所の絶対パスが残っています:\n${found.join('\n')}`);
}

/**
 * 展開した場所でプログラムと単独レビュー CLI を起動する。home は空のディレクトリ。設定、
 * DB、Docker には触れない引数だけを使う。
 */
export function checkPrograms({ directory, manifest }: Unpacked, home: string): void {
  // 受け取る人は、CommonJS を指定したプロジェクトの中に展開することもある。
  writeFileSync(path.join(path.dirname(directory), 'package.json'), '{ "type": "commonjs" }\n');
  const PATH = [path.dirname(process.execPath), process.env.PATH].join(path.delimiter);
  const run = (program: string, args: readonly string[], expected: number): string => {
    const { status, stdout, stderr } = spawnSync(path.resolve(directory, 'bin', program), args, {
      cwd: home,
      env: { PATH, HOME: home },
      encoding: 'utf8',
    });
    if (status === expected) return stdout;
    const command = [program, ...args].join(' ');
    throw new Error(`${command} が正しく動きません（終了コード ${status}）\n${stderr ?? ''}`);
  };

  const shown = run('sacty-v2', ['version'], 0).trimEnd();
  const expected = `sacty-v2 ${manifest.version}`;
  if (shown !== expected) throw new Error(`CLI の版が配布物と違います: ${shown}（配布物は ${expected}）`);
  if (run('sacty', ['version'], 0).trimEnd() !== expected) throw new Error('sacty の版が一致しません');
  run('sacty', ['up', '--help'], 0);
  // どちらも sacty-v2 から、隣のプログラムに引き継がれる。
  run('sacty-v2', ['serve', '-help'], 0);
  run('sacty-v2', ['manager', '-help'], 0);
  // 引数がなければ、使い方を示して 2 で終わる。
  run('sacty-runtime', [], 2);
  run(process.execPath, [path.join(directory, 'docker/review/cli.mjs'), '--help'], 0);
}
