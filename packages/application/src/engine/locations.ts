import type { Task } from '@sacty/contracts/task';
import { describe } from '@sacty/domain/job';
import { lookup } from '@sacty/domain/policy/shape';
import { shorten } from '@sacty/domain/task';

import { readBase, readManifest } from '../content.js';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import { currentVersion } from '../versions.js';

type LocationDependencies = Pick<Dependencies, 'tasks'>;

/** Finds the number of lines of a file. Undefined if there is no such file. */
type LineCount = (file: string) => number | undefined;

interface Location {
  file: string;
  line: number;
}

/**
 * Confirms the original of the current version, and that every cited line
 * exists. A reviewer can only cite the change. An observer can also cite the
 * fixed base, because an unchanged caller can be what a change has missed. That
 * never permits an edit of the cited file.
 */
export async function confirmLocations(
  deps: LocationDependencies,
  task: Task,
  locations: readonly Location[],
  citable: 'change' | 'source',
): Promise<void> {
  const { delta } = await currentVersion(deps, task);
  if (locations.length === 0) return;
  const linesInBase = await baseLines(deps, task);
  for (const { file, line } of locations) {
    const changed = lookup(delta, file);
    const original = linesInBase(file);
    const known = changed !== undefined || (citable === 'source' && original !== undefined);
    // A finding can concern removed lines. An empty file still has a first line.
    const lines = Math.max(original ?? 0, changed ? describe(changed).lines : 0, 1);
    if (known && line >= 1 && line <= lines) continue;
    const subject = citable === 'source' ? '対象コード' : '変更ファイル';
    throw new ApplicationError(
      'invalid',
      `指摘位置が${subject}と一致しません（${shorten(file, 90)} の ${line} 行目）`,
    );
  }
}

/** Only the manifest knows every file that the runtime has fetched. */
async function baseLines(deps: LocationDependencies, task: Task): Promise<LineCount> {
  if (task.remote_source === true) {
    const { entries } = await readManifest(deps, task);
    return (file) => lookup(entries, file)?.lines;
  }
  const files = await readBase(deps, task);
  return (name) => {
    const file = lookup(files, name);
    return file === undefined ? undefined : describe(file).lines;
  };
}
