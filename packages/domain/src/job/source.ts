import { digest } from '@sacty/contracts/digest';
import type { Entry, Manifest, Source } from '@sacty/contracts/job';
import type { File, Snapshot } from '@sacty/contracts/worktree';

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

/** `remote` means that the runtime fetches the files itself. It never receives them from here. */
export function validateSource(value: unknown, remote: boolean): asserts value is Source {
  const invalid = new Error('基準版の取得元が不正です');
  if (!isSource(value)) throw invalid;
  const { commit, github = '', files } = value;
  validateSourcePaths(value.paths);
  if (remote) {
    const repository = repositoryPattern.test(github) && !github.includes('..') && !github.endsWith('/.');
    if (files !== null || !validCommit(commit) || !repository) throw invalid;
    return;
  }
  if (files === null || github !== '' || !(validCommit(commit) || validDigest(commit))) throw invalid;
  checkFiles(files);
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

export function index(snapshot: Snapshot): Manifest {
  const entries = Object.entries(snapshot.files).map(([name, file]) => [name, describe(file)] as const);
  return compact({
    commit: snapshot.commit,
    entries: Object.fromEntries(entries),
    reserved_dirs: snapshot.reserved_dirs,
    excluded: snapshot.excluded,
  });
}

/** Leaves out what an omitted field already says, so that equal manifests have one digest. */
function compact({ commit, entries, reserved_dirs: reserved = {}, excluded = 0 }: Manifest): Manifest {
  return {
    commit,
    entries,
    ...(Object.keys(reserved).length > 0 && { reserved_dirs: reserved }),
    ...(excluded > 0 && { excluded }),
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
 * to match the files that were sent, or the paths that were requested.
 */
export function validateManifest(value: unknown, source: Source): asserts value is Manifest {
  const invalid = new Error('基準版のファイル一覧が一致しません');
  if (!isManifest(value)) throw invalid;
  const entries = Object.entries(value.entries);
  if (value.commit !== source.commit || entries.length > maxFiles || (value.excluded ?? 0) < 0) throw invalid;
  if (source.files !== null) {
    const expected = index({ commit: source.commit, files: source.files, excluded: 0 });
    if (digest(compact(value)) !== digest(expected)) throw invalid;
  }
  const { paths = [] } = source;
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
