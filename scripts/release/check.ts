import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkPrograms, verifyArchives } from './verify.js';

// 既にある配布物を、作り直さずに確かめる。
const dist = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../../dist'));
const work = await realpath(await mkdtemp(path.join(tmpdir(), 'sacty-release-check-')));
try {
  const home = path.join(work, 'home');
  await mkdir(home);
  const ready = await verifyArchives(dist, work);
  checkPrograms(ready, home);
  const { commit, version } = ready.manifest;
  console.log(`OK: 版 ${version} / コミット ${commit}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
