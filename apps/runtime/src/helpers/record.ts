import { join } from 'node:path';

import { openRoot, readRegular } from '@sacty/system/worktree';

import { writeFrozen } from '../sources/frozen.js';
import { isRecord } from '../sources/query.js';
import type { HelperRun } from './run.js';

/** Far more than the limits of one call and its output need. */
const maxRecord = 1024 * 1024;

const recordName = (number: number): string => `helper-run-${number}.json`;

/** Returns the number of the run, which counts from one within an attempt. */
export async function recordRun(home: string, run: HelperRun): Promise<number> {
  // A client can start the server again, so the number is not kept in memory.
  for (let number = 1; ; number++) {
    try {
      await writeFrozen(join(home, recordName(number)), run);
      return number;
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
    }
  }
}

/**
 * The recorded runs of an attempt. The first one has the number one. They show
 * what the agent has seen, but the agent runs as the same user and could have
 * changed them. So they support a quote and never an approval.
 */
export async function helperRuns(home: string): Promise<HelperRun[]> {
  const runs: HelperRun[] = [];
  const root = await openRoot(home);
  try {
    for (;;) {
      const { data } = await readRegular(root, recordName(runs.length + 1), maxRecord);
      const run: unknown = JSON.parse(data.toString());
      if (!isRun(run)) throw new Error('補助の実行記録の形式が不正です');
      runs.push(run);
    }
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return runs;
    throw error;
  } finally {
    await root.close();
  }
}

function isRun(value: unknown): value is HelperRun {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    Array.isArray(value.args) &&
    value.args.every((arg) => typeof arg === 'string') &&
    Number.isSafeInteger(value.exit) &&
    typeof value.output === 'string' &&
    typeof value.truncated === 'boolean'
  );
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
