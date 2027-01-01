/**
 * The rules for files and the changes between two versions. They only compare
 * the given values. Reading a repository or a disk is left to the caller.
 */
import type { Delta, File, Files } from '@sacty/contracts/worktree';

import { checkChanges, checkFiles, nameKey } from './job/files.js';
import { inSources } from './job/paths.js';
import { lookup } from './policy/shape.js';

export { checkFiles, fileData } from './job/files.js';
export { limitMessage } from './job/limits.js';
export { inSources } from './job/paths.js';

export function createFile(data: Uint8Array, executable = false): File {
  const encoded = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
  return executable ? { data: encoded, executable: true } : { data: encoded };
}

export function sameFile(a: File, b: File): boolean {
  return a.data === b.data && (a.executable ?? false) === (b.executable ?? false);
}

/** Neither input is modified, so a failed change leaves the base usable. */
export function apply(base: Files, delta: Delta): Files {
  checkChanges(Object.keys(delta));
  const result = new Map(Object.entries(base));
  for (const [name, file] of Object.entries(delta)) {
    if (file !== null) {
      result.set(name, file);
    } else if (!result.delete(name)) {
      throw new Error('削除対象がありません');
    }
  }
  const files: Files = Object.fromEntries(result);
  checkFiles(files);
  return files;
}

/** The smallest delta that turns `before` into `after`; null is a deletion. */
export function compare(before: Files, after: Files): Delta {
  const changes: [string, File | null][] = [];
  for (const [name, file] of Object.entries(after)) {
    const old = lookup(before, name);
    if (old === undefined || !sameFile(old, file)) changes.push([name, file]);
  }
  for (const name of Object.keys(before)) {
    if (!Object.hasOwn(after, name)) changes.push([name, null]);
  }
  return Object.fromEntries(changes);
}

export function deltaPaths(delta: Delta): string[] {
  return Object.keys(delta).sort();
}

/** Editing is narrower than inspection, which includes read-only CI definitions. */
export function inScope(name: string, scope: readonly string[] = []): boolean {
  const lower = name.toLowerCase();
  if (
    lower === '.gitmodules' ||
    lower.startsWith('.github/workflows/') ||
    lower.startsWith('.github/actions/')
  ) {
    return false;
  }
  return inSources(name, scope);
}

/**
 * Whether a change takes the path of a directory with protected files. Those
 * files are absent from the snapshot, so `apply` cannot notice the collision.
 */
export function touchesReserved(delta: Delta, reserved: Readonly<Record<string, true>> = {}): boolean {
  const taken = new Set(Object.keys(reserved).map(nameKey));
  return taken.size > 0 && Object.keys(delta).some((name) => taken.has(nameKey(name)));
}
