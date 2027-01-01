import type { Task } from '@sacty/contracts/task';
import type { Delta, File, Files } from '@sacty/contracts/worktree';
import { shorten } from '@sacty/domain/task';
import { apply, compare, limitMessage, sameFile } from '@sacty/domain/worktree';

import { ApplicationError } from './errors.js';
import type { Dependencies } from './service.js';

/** The files that a group of parallel assignments starts from. */
export interface Start {
  base: Files;
  /** The base with the work that was already merged, or with the current version. */
  files: Files;
}

/** Unverified work. It is never a version that a person can accept. */
export interface MergedWork {
  /** The change from the base. */
  delta: Delta;
  /** What could not be merged. Empty if everything was. */
  problems: string[];
}

/** Reads the base. If the runtime fetches it, only the files that a change needed are known. */
export async function readBase({ tasks }: Pick<Dependencies, 'tasks'>, task: Task): Promise<Files> {
  const files = new Map(Object.entries(await tasks.read(task, 'base', task.source_digest)));
  if (task.remote_source === true) {
    for (const [id, expected] of Object.entries(task.originals ?? {})) {
      for (const [path, file] of Object.entries(await tasks.read(task, `original/${id}`, expected))) {
        // Two originals of one file would make the result depend on their order.
        if (files.has(path)) throw new ApplicationError('snapshot');
        files.set(path, file);
      }
    }
  }
  return Object.fromEntries(files);
}

/**
 * Merges the results of parallel assignments. Only equal or separate changes
 * are merged. A disputed file returns to its start, whoever changed it later.
 */
export function mergeWork({ base, files: start }: Start, results: readonly Delta[]): MergedWork {
  const { merged, disputed } = combine(results);
  const problems: string[] = [];
  if (disputed.length > 0) {
    problems.push(
      `同じファイルへの変更が競合しました。次の箇所は分担開始時の内容に戻し、他の変更を保持しました。${shorten(disputed.join('、'), 320)}`,
    );
  }
  let files = start;
  try {
    files = apply(start, merged);
  } catch (error) {
    refuseExcess(error);
    problems.push('ファイルとディレクトリの構成が衝突しました。分担開始時の内容から統合してください。');
  }
  const delta = compare(base, files);
  try {
    // Each result kept the limits on its own. All of them together may not.
    apply(base, delta);
  } catch (error) {
    refuseExcess(error);
    throw new ApplicationError('snapshot', undefined, { cause: error });
  }
  return { delta, problems };
}

function combine(results: readonly Delta[]): { merged: Delta; disputed: string[] } {
  const merged = new Map<string, File | null>();
  const disputed = new Set<string>();
  for (const [path, change] of results.flatMap((result) => Object.entries(result))) {
    if (disputed.has(path)) continue;
    const earlier = merged.get(path);
    if (earlier === undefined || equal(earlier, change)) {
      merged.set(path, change);
    } else {
      merged.delete(path);
      disputed.add(path);
    }
  }
  return { merged: Object.fromEntries(merged), disputed: [...disputed].sort() };
}

function equal(a: File | null, b: File | null): boolean {
  return a === null || b === null ? a === b : sameFile(a, b);
}

function refuseExcess(error: unknown): void {
  const message = limitMessage(error);
  if (message !== '') throw new ApplicationError('invalid', message, { cause: error });
}
