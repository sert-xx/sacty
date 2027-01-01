import { isUtf8 } from 'node:buffer';
import { basename, dirname } from 'node:path';

import { fail } from '@sacty/domain/job';
import type { RunResult } from '@sacty/system/process';
import { openRoot, readRegular } from '@sacty/system/worktree';

import { isRecord } from '../sources/query.js';
import { codexDetails, unreported } from '../usage.js';
import { classify } from './classify.js';
import { codexModels } from './model.js';
import { type Consumption, malformed, maxAnswer, noUsage, parseObject, readUsage, type Turn } from './turn.js';

/** Codex prints one event per line and writes the answer to the file `last`. */
export async function codexTurn(out: RunResult, last: string, requested?: string): Promise<Turn> {
  const stdout = out.stdout.toString();
  const models = codexModels(stdout, requested);
  // The counters add up over the session, so the last report is the whole one.
  let completed: Consumption | undefined;
  for (const line of stdout.split('\n')) {
    const event = parseObject(line);
    // A file from a failed turn is not an answer. An event of the type "error"
    // can be a connection that recovered, so it does not decide anything.
    if (event?.type === 'turn.failed') {
      const failure = classify(out);
      if (isRecord(event.usage)) return { ...consumption(event.usage, models), failure };
      // What an earlier turn has reported stays in the totals. As details, it
      // would pass for all that was used.
      return { usage: completed?.usage ?? noUsage, details: unreported, failure };
    }
    if (event?.type === 'turn.completed') completed = consumption(event.usage, models);
  }
  if (completed === undefined) {
    const failure = fail('invalid_output', 'Codex のターン完了が確認できません。');
    return { usage: noUsage, details: unreported, failure };
  }
  const answer = await readAnswer(last);
  return answer === undefined ? { ...completed, failure: malformed() } : { ...completed, answer };
}

function consumption(usage: unknown, models: readonly string[]): Consumption {
  return { usage: readUsage(usage, 0), details: codexDetails(usage, models) };
}

/** The commands of the model can also reach this file, so it is not trusted. */
async function readAnswer(last: string): Promise<string | undefined> {
  try {
    const root = await openRoot(dirname(last));
    try {
      const { data } = await readRegular(root, basename(last), maxAnswer);
      return isUtf8(data) ? data.toString() : undefined;
    } finally {
      await root.close();
    }
  } catch {
    return undefined;
  }
}
