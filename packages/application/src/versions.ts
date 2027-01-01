import { canonicalJson } from '@sacty/contracts/json';
import { isStoreError } from '@sacty/contracts/store';
import type { Task, Version } from '@sacty/contracts/task';

import { ApplicationError, isApplicationError } from './errors.js';
import type { Dependencies } from './service.js';

/** Reads the current change. Its list of paths has to match as well, because it selects the checks. */
export async function currentVersion({ tasks }: Pick<Dependencies, 'tasks'>, task: Task): Promise<Version> {
  const { candidate } = task;
  if (candidate === undefined) throw new ApplicationError('not_ready');
  const version = await tasks.read(task, `version/${candidate.id}`, candidate.digest);
  if (canonicalJson(Object.keys(version.delta).sort()) !== canonicalJson(candidate.paths.toSorted())) {
    throw new ApplicationError('snapshot');
  }
  return version;
}

/**
 * For a display that can do without one record. Undefined if the original is
 * missing or altered. A failed connection says nothing about it and is thrown.
 */
export async function ifIntact<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    const lost = isStoreError(error, 'not_found') || isStoreError(error, 'damaged');
    if (lost || isApplicationError(error, 'snapshot')) return undefined;
    throw error;
  }
}
