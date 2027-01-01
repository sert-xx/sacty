import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Entry } from './archive.js';
import {
  compareFiles,
  findForbidden,
  manifestName,
  type Origin,
  parseManifest,
  readEntries,
} from './contents.js';

export interface Source {
  origin: Origin;
  entries: Entry[];
}

/**
 * 配布するソースと、その出典を決める。受け取ったソースには Git の履歴がないので、
 * 同梱の記録を使う。どちらも、出典のコミットと内容が違えば作らない。
 */
export async function readSource(root: string): Promise<Source> {
  const source = existsSync(path.join(root, manifestName)) ? await fromRelease(root) : await fromGit(root);
  const unwanted = findForbidden(source.entries.map((entry) => entry.path));
  if (unwanted.length > 0) throw new Error(`配布できないファイルが含まれています:\n${unwanted.join('\n')}`);
  return source;
}

async function fromRelease(root: string): Promise<Source> {
  const { kind, version, commit, committed, files } = parseManifest(
    await readFile(path.join(root, manifestName), 'utf8'),
  );
  if (kind !== 'source') throw new Error('すぐ使える配布物からは作れません。ソースの配布物を使ってください');
  const present = Object.keys(files).filter((file) => existsSync(path.join(root, file)));
  const entries = await readEntries(root, present);
  const problems = compareFiles(files, entries);
  if (problems.length > 0) {
    throw new Error(
      `受け取ったソースから変わっています。変更して配布する場合は、${manifestName} を消し、自分の Git リポジトリにコミットしてください:\n${problems.join('\n')}`,
    );
  }
  return { origin: { version, commit, committed }, entries };
}

async function fromGit(root: string): Promise<Source> {
  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const changes = git('status', '--porcelain', '--untracked-files=all', '--', '.');
  if (changes !== '') {
    throw new Error(`コミットしていない変更があるため、出典を示せません:\n${changes.trimEnd()}`);
  }
  const files = git('ls-files', '-z').split('\0').filter(Boolean).sort();
  return {
    origin: {
      version: await readVersion(root),
      commit: git('rev-parse', 'HEAD').trim(),
      committed: Number(git('show', '-s', '--format=%ct', 'HEAD')),
    },
    entries: await readEntries(root, files),
  };
}

async function readVersion(root: string): Promise<string> {
  const value: unknown = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  if (typeof value === 'object' && value !== null && 'version' in value && typeof value.version === 'string') {
    return value.version;
  }
  throw new Error('package.json に version がありません');
}
