import type { Delta, File, Files } from '@sacty/contracts/worktree';

import { checkSize, LimitError, maxChanges, maxFile, maxFiles } from './limits.js';
import { safeSource } from './paths.js';

export * from './limits.js';
export * from './paths.js';

/** Equal for names that are one file on a disk that folds letter case or normalization. */
export function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** Rejects names that collide on a disk that folds letter case or normalization. */
export function checkNames(names: readonly string[]): void {
  if (names.length > maxFiles) throw new LimitError('count');
  const seen = new Set<string>();
  for (const name of names) {
    if (!safeSource(name)) throw new Error('対象にできないファイルパスです');
    const key = nameKey(name);
    if (seen.has(key)) throw new Error('大文字と小文字または文字の合成のみが異なる名前があります');
    seen.add(key);
  }
  for (const name of seen) {
    for (let end = name.lastIndexOf('/'); end > 0; end = name.lastIndexOf('/', end - 1)) {
      if (seen.has(name.slice(0, end))) throw new Error('ファイルとディレクトリが衝突しています');
    }
  }
}

/** Rejects any text that is not the one canonical encoding of its bytes. */
export function fileData(file: File): Buffer {
  if (typeof file.data !== 'string') throw new Error('ファイルの内容が指定されていません');
  // Bound the decoded copy before allocating it.
  if (file.data.length > Math.ceil(maxFile / 3) * 4) throw new LimitError('file');
  const data = Buffer.from(file.data, 'base64');
  if (data.toString('base64') !== file.data) throw new Error('ファイルの内容の形式が不正です');
  if (data.length > maxFile) throw new LimitError('file');
  return data;
}

function checkContents(files: Iterable<File>): void {
  let total = 0;
  for (const file of files) {
    const size = fileData(file).length;
    checkSize(size, total);
    total += size;
  }
}

export function checkFiles(files: Files): void {
  checkNames(Object.keys(files));
  checkContents(Object.values(files));
}

/** Whether these paths may be changed at all. Collisions depend on the base. */
export function checkChanges(names: readonly string[]): void {
  if (names.length > maxChanges) throw new LimitError('count');
  if (!names.every(safeSource)) throw new Error('変更できないファイルパスです');
}

/**
 * Checks what can be judged without the base. Whether a deletion has a target,
 * and whether names collide, is only known after the changes are applied.
 */
export function checkDelta(delta: Delta): void {
  checkChanges(Object.keys(delta));
  checkContents(Object.values(delta).filter((file) => file !== null));
}
