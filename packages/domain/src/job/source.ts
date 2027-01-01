import { validGithubId, githubSite } from '@sacty/contracts/github';
import { namePattern } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Entry, Manifest, Source } from '@sacty/contracts/job';
import type { File, Files, Snapshot } from '@sacty/contracts/worktree';

import {
  checkFiles,
  checkNames,
  fileData,
  maxFile,
  maxFiles,
  maxTotal,
  safePath,
  validateSourcePaths,
  within,
} from './files.js';
import { safeSource } from './paths.js';
import { isManifest, isSource } from './wire.js';

const commitPattern = /^[0-9a-f]{40}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9_.-]+$/;

export function validCommit(commit: string): boolean {
  return commitPattern.test(commit);
}

export function validDigest(value: string): boolean {
  return digestPattern.test(value);
}

/**
 * `remote` means that the runtime fetches the base itself. It never receives its
 * files from here. The packed skills arrive with either kind of source.
 */
export function validateSource(value: unknown, remote: boolean): asserts value is Source {
  const invalid = new Error('基準版の取得元が不正です');
  if (!isSource(value)) throw invalid;
  const { commit, github = '', files, pack } = value;
  validateSourcePaths(value.paths);
  if (pack !== undefined) checkPack(pack);
  if (remote) {
    const repository = validGithubId(github) && repositoryPattern.test(githubSite(github).name);
    if (files !== null || !validCommit(commit) || !repository) throw invalid;
    if (value.together) {
      const { root, others } = value.together;
      if (pack || !others.length) throw invalid;
      const folders = new Set<string>();
      for (const item of [{ folder: root, github, commit, paths: value.paths }, ...others]) {
        if (
          !namePattern.test(item.folder) ||
          !safeSource(item.folder + '/file') ||
          folders.has(item.folder.toLowerCase()) ||
          !validGithubId(item.github) ||
          githubSite(item.github).host !== githubSite(github).host ||
          !validCommit(item.commit)
        )
          throw invalid;
        validateSourcePaths(item.paths);
        folders.add(item.folder.toLowerCase());
      }
    }
    return;
  }
  if (value.together) throw invalid;
  if (files === null || github !== '' || !(validCommit(commit) || validDigest(commit))) throw invalid;
  checkFiles(files);
}

/**
 * Every file belongs to a skill, and every skill still has its instructions.
 * Files of the project in place of the pack are therefore never accepted.
 */
function checkPack(pack: Files): void {
  checkFiles(pack);
  const names = Object.keys(pack);
  const belongs = (name: string): boolean => {
    const [root, skill = '', ...rest] = name.split('/');
    const guide = `skills/${skill}/SKILL.md`;
    return root === 'skills' && rest.length > 0 && namePattern.test(skill) && Object.hasOwn(pack, guide);
  };
  if (names.length === 0 || !names.every(belongs)) throw new Error('スキルのファイルの構成が不正です');
}

/** Describes a file so that it can be recognized later without its content. */
export function describe(file: File): Entry {
  const data = fileData(file);
  let lines = data.length > 0 && data.at(-1) !== 0x0a ? 1 : 0;
  for (let at = data.indexOf(0x0a); at >= 0; at = data.indexOf(0x0a, at + 1)) lines++;
  // An omitted flag and a false one describe the same file. The runtime and the
  // controller both compute this digest, so its form is part of the contract.
  const identity = { data: file.data, executable: file.executable ?? false };
  return { digest: digest(identity), lines, bytes: data.length };
}

/** Whoever composes, loads or confirms a pack has to describe it with this function. */
export function describeFiles(files: Files): Record<string, Entry> {
  return Object.fromEntries(Object.entries(files).map(([name, file]) => [name, describe(file)]));
}

/**
 * The name of a pack in the material. Without a pack there is none, so a pack
 * that was lost on the way never matches the material that needs it.
 */
export function packDigest(pack: Manifest['pack']): string | undefined {
  return pack === undefined ? undefined : digest(pack);
}

/** The pack is described apart from the base, because it is no part of the project. */
export function index(snapshot: Snapshot, pack?: Files): Manifest {
  return compact({
    commit: snapshot.commit,
    entries: describeFiles(snapshot.files),
    reserved_dirs: snapshot.reserved_dirs,
    excluded: snapshot.excluded,
    pack: pack && describeFiles(pack),
  });
}

/** Leaves out what an omitted field already says, so that equal manifests have one digest. */
function compact({ commit, entries, reserved_dirs: reserved = {}, excluded = 0, pack }: Manifest): Manifest {
  return {
    commit,
    entries,
    ...(Object.keys(reserved).length > 0 && { reserved_dirs: reserved }),
    ...(excluded > 0 && { excluded }),
    ...(pack !== undefined && { pack }),
  };
}

function validEntry({ digest: identity, lines, bytes }: Entry): boolean {
  return (
    bytes >= 0 &&
    bytes <= maxFile &&
    lines >= 0 &&
    lines <= bytes &&
    (bytes === 0 || lines > 0) &&
    validDigest(identity)
  );
}

/**
 * The manifest later decides which originals and citations are accepted. It has
 * to match the files that were sent, or the paths that were requested. The pack
 * is always sent, so it has to match even if the base was fetched.
 */
export function validateManifest(value: unknown, source: Source): asserts value is Manifest {
  const invalid = new Error('基準版のファイル一覧が一致しません');
  if (!isManifest(value)) throw invalid;
  const entries = Object.entries(value.entries);
  if (value.commit !== source.commit || entries.length > maxFiles || (value.excluded ?? 0) < 0) throw invalid;
  const { commit, files, pack } = source;
  const paths = source.together
    ? [{ folder: source.together.root, paths: source.paths }, ...source.together.others].flatMap((item) =>
        item.paths?.length ? item.paths.map((p) => item.folder + '/' + p) : [item.folder],
      )
    : (source.paths ?? []);
  const expected = index({ commit, files: files ?? {}, excluded: 0 }, pack);
  if (packDigest(value.pack) !== packDigest(expected.pack)) {
    throw new Error('スキルのファイル一覧が一致しません');
  }
  if (files !== null && digest(compact(value)) !== digest(expected)) throw invalid;
  const found = new Set<string>();
  let total = 0;
  for (const [name, entry] of entries) {
    if (!validEntry(entry)) throw invalid;
    total += entry.bytes;
    const roots = paths.filter((root) => within(name, root));
    if (total > maxTotal || (paths.length > 0 && roots.length === 0)) throw invalid;
    for (const root of roots) found.add(root);
  }
  if (found.size !== paths.length) throw invalid;
  if (!Object.keys(value.reserved_dirs ?? {}).every(safePath)) throw invalid;
  checkNames(entries.map(([name]) => name));
}
