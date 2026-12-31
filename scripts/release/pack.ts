import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectNotices, noticesFile } from '../node/notices.js';
import { archive, type Entry } from './archive.js';
import {
  archiveName,
  createManifest,
  folderName,
  isReadyFile,
  type Kind,
  kinds,
  listFiles,
  manifestName,
  programType,
  readEntries,
  sha256,
  sumsName,
} from './contents.js';
import { readSource } from './origin.js';
import { checkPaths, checkPrograms, verifyArchives } from './verify.js';

const root = path.resolve(import.meta.dirname, '../..');
const dist = path.join(root, 'dist');

/** ソースの配布物に入るファイルだけで組み立てる。手元の生成物や node_modules は使わない。 */
async function build(directory: string, source: readonly Entry[]): Promise<Entry[]> {
  for (const { path: file, data, executable } of source) {
    const place = path.join(directory, file);
    await mkdir(path.dirname(place), { recursive: true });
    await writeFile(place, data, { mode: executable ? 0o755 : 0o644 });
  }
  const npm = (...args: string[]): void => {
    execFileSync('npm', args, { cwd: directory, stdio: 'inherit' });
  };
  npm('ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline');
  npm('run', 'build');
  npm('run', 'verify:bundle');
  await writeFile(path.join(directory, noticesFile), await collectNotices(directory));
  const built = [noticesFile];
  for (const place of ['bin', 'apps/web/out']) {
    built.push(...(await listFiles(path.join(directory, place))).map((file) => `${place}/${file}`));
  }
  return [...(await readEntries(directory, built)), programType];
}

const work = await realpath(await mkdtemp(path.join(tmpdir(), 'sacty-release-')));
try {
  const { origin, entries } = await readSource(root);
  const staging = path.join(work, 'build');
  const built = await build(staging, entries);
  checkPaths(built, staging);

  const contents: Record<Kind, Entry[]> = {
    source: entries,
    ready: [...entries.filter((entry) => isReadyFile(entry.path)), ...built],
  };
  const candidate = path.join(work, 'dist');
  await mkdir(candidate);
  const sums: string[] = [];
  for (const kind of kinds) {
    const manifest = createManifest(kind, origin, contents[kind]);
    const record: Entry = {
      path: manifestName,
      data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
      executable: false,
    };
    const folder = folderName(origin.version, kind);
    const data = archive(
      [record, ...contents[kind]].map((entry) => ({ ...entry, path: `${folder}/${entry.path}` })),
      origin.committed,
    );
    const name = archiveName(origin.version, kind);
    await writeFile(path.join(candidate, name), data);
    sums.push(`${sha256(data)}  ${name}\n`);
  }
  await writeFile(path.join(candidate, sumsName), sums.join(''));

  const unpacked = path.join(work, 'unpacked');
  const home = path.join(work, 'home');
  await mkdir(unpacked);
  await mkdir(home);
  checkPrograms(await verifyArchives(candidate, unpacked), home);

  // 一覧は最後に置く。途中で止まっても、古い一覧と新しい配布物が並ばない。
  await mkdir(dist, { recursive: true });
  await rm(path.join(dist, sumsName), { force: true });
  for (const name of [...kinds.map((kind) => archiveName(origin.version, kind)), sumsName]) {
    await copyFile(path.join(candidate, name), path.join(dist, name));
    console.log(path.join('dist', name));
  }
  console.log(`版 ${origin.version} / コミット ${origin.commit}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
