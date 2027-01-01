import type { Entry, File, Files } from '@sacty/contracts/worktree';

import { createFile } from './files.js';
import { checkSize, LimitError, maxFiles, maxPath } from './limits.js';
import { excludedSource, inSources, safePath, safeSource, within } from './paths.js';

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const newline = 0x0a;

export interface TreeRow {
  mode: string;
  type: string;
  oid: string;
  /** Absent when the listing has no size, or the object is not a file. */
  size: number | undefined;
  path: string;
  /** False when the stored name is not valid UTF-8 and `path` is lossy. */
  exact: boolean;
}

export interface SourceBlob {
  path: string;
  oid: string;
  size: number | undefined;
  executable: boolean;
}

export interface Selection {
  blobs: SourceBlob[];
  excluded: number;
  reserved: Record<string, true>;
}

export function isObjectId(value: string): boolean {
  return objectId.test(value);
}

/** Parses the NUL-separated output of `git ls-tree`, with or without sizes. */
export function parseTree(listing: Buffer): TreeRow[] {
  const rows: TreeRow[] = [];
  let start = 0;
  while (start < listing.length) {
    const end = listing.indexOf(0, start);
    const tab = listing.indexOf(0x09, start);
    if (end < 0 || tab < 0 || tab > end) throw new Error('対象の Git ツリーを解釈できません');
    const fields = listing.toString('latin1', start, tab).split(/ +/);
    const [mode, type, oid, size] = fields;
    if (
      fields.length > 4 ||
      mode === undefined ||
      type === undefined ||
      oid === undefined ||
      !isObjectId(oid)
    ) {
      throw new Error('対象の Git ツリーを解釈できません');
    }
    const raw = listing.subarray(tab + 1, end);
    const path = raw.toString();
    rows.push({
      mode,
      type,
      oid,
      size: size === undefined || size === '-' ? undefined : parseCount(size),
      path,
      exact: Buffer.from(path).equals(raw),
    });
    start = end + 1;
  }
  return rows;
}

/** Lists what may be inspected and silently leaves out everything else. */
export function selectEntries(rows: readonly TreeRow[], sources?: readonly string[]): Entry[] {
  const entries: Entry[] = [];
  for (const { mode, type, oid, size, path, exact } of rows) {
    if (!isRegular(mode) || type !== 'blob' || !exact || !inSources(path, sources)) continue;
    if (size === undefined) throw new Error('対象の Git のファイルサイズが不正です');
    entries.push({ path, oid, size });
  }
  return entries;
}

/**
 * Chooses the files of a snapshot from names alone, before any content is read.
 * Only protected files are left out. Anything else that cannot be represented
 * is an error, because the snapshot would silently differ from the commit.
 */
export function selectBlobs(rows: readonly TreeRow[], sources: readonly string[] = []): Selection {
  const blobs: SourceBlob[] = [];
  const reserved = new Set<string>();
  const found = new Set<string>();
  let excluded = 0;
  let total = 0;
  for (const { mode, type, oid, size, path, exact } of rows) {
    if (Buffer.byteLength(path) > maxPath) throw new Error('対象のファイル名が長すぎます');
    if (excludedSource(path)) {
      excluded++;
      for (const parent of parentsOf(path)) {
        if (safeSource(parent)) reserved.add(parent.toLowerCase());
      }
      continue;
    }
    if (!exact || !safePath(path)) {
      throw new Error('対象にできないファイル名が含まれています');
    }
    const roots = sources.filter((root) => within(path, root));
    if (sources.length > 0 && roots.length === 0) {
      throw new Error('指定外のファイルが Git の一覧に含まれています');
    }
    for (const root of roots) found.add(root);
    if (!isRegular(mode) || type !== 'blob') {
      throw new Error(`リンクやサブモジュールは未対応です (${path})`);
    }
    if (blobs.length >= maxFiles) throw new LimitError('count');
    checkSize(size ?? 0, total);
    total += size ?? 0;
    blobs.push({ path, oid, size, executable: mode === '100755' });
  }
  const missing = sources.find((root) => !found.has(root));
  if (missing !== undefined) {
    throw new Error(`source_paths の ${missing} に送信可能なファイルがありません`);
  }
  return {
    blobs,
    excluded,
    reserved: Object.fromEntries([...reserved].map((name) => [name, true as const])),
  };
}

/** Fills in sizes from `git cat-file --batch-check`, in the requested order. */
export function applySizes(blobs: readonly SourceBlob[], output: Buffer): SourceBlob[] {
  const lines = output.toString('latin1').split('\n');
  if (lines.pop() !== '' || lines.length !== blobs.length) {
    throw new Error('取得した Git オブジェクト数が一致しません');
  }
  let total = 0;
  return blobs.map((blob, i) => {
    const [oid, type, size, ...rest] = (lines[i] ?? '').split(' ');
    if (oid !== blob.oid || type !== 'blob' || size === undefined || rest.length > 0) {
      throw new Error('取得した Git オブジェクトが不正です');
    }
    const bytes = parseCount(size);
    checkSize(bytes, total);
    total += bytes;
    return { ...blob, size: bytes };
  });
}

/** Splits the output of `git cat-file --batch`, in the requested order. */
export function readBlobs(blobs: readonly SourceBlob[], output: Buffer): Files {
  const files: [string, File][] = [];
  let at = 0;
  for (const { path, oid, size, executable } of blobs) {
    const header = Buffer.from(`${oid} blob ${size}\n`);
    const start = at + header.length;
    const end = start + (size ?? 0);
    if (!output.subarray(at, start).equals(header) || output[end] !== newline) {
      throw new Error('取得した Git オブジェクトが一致しません');
    }
    files.push([path, createFile(output.subarray(start, end), executable)]);
    at = end + 1;
  }
  if (at !== output.length) throw new Error('取得した Git オブジェクトの終端が不正です');
  return Object.fromEntries(files);
}

/** Adds up the NUL-separated output of `git diff-tree --numstat`. */
export function sumStat(output: Buffer): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const row of output.toString().split('\0')) {
    if (row === '') continue;
    const [plus, minus, path] = row.split('\t');
    if (plus === undefined || minus === undefined || path === undefined) {
      throw new Error('差分の行数を取得できません');
    }
    if (plus === '-' || minus === '-') throw new Error('バイナリの変更は未対応です');
    added += parseCount(plus);
    deleted += parseCount(minus);
  }
  return { added, deleted };
}

function isRegular(mode: string): boolean {
  return mode === '100644' || mode === '100755';
}

function parseCount(text: string): number {
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value)) throw new Error('Git の出力に不正な数値があります');
  return value;
}

function parentsOf(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
