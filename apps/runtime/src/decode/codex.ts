import { isUtf8 } from 'node:buffer';
import { basename, dirname } from 'node:path';

import type { Usage } from '@sacty/contracts/job';
import { fail } from '@sacty/domain/job';
import type { RunResult } from '@sacty/system/process';
import { openRoot, readRegular } from '@sacty/system/worktree';

import { classify } from './classify.js';
import { malformed, maxAnswer, noUsage, parseObject, readUsage, type Turn } from './turn.js';

/** Codex prints one event per line and writes the answer to the file `last`. */
export async function codexTurn(out: RunResult, last: string): Promise<Turn> {
  let completed: Usage | undefined;
  for (const line of out.stdout.toString().split('\n')) {
    const event = parseObject(line);
    // A file from a failed turn is not an answer. An event of the type "error"
    // can be a connection that recovered, so it does not decide anything.
    if (event?.type === 'turn.failed') {
      return { usage: readUsage(event.usage, 0), failure: classify(out) };
    }
    if (event?.type === 'turn.completed') completed = readUsage(event.usage, 0);
  }
  if (completed === undefined) {
    return { usage: noUsage, failure: fail('invalid_output', 'Codex のターン完了が確認できません。') };
  }
  const answer = await readAnswer(last);
  return answer === undefined ? { usage: completed, failure: malformed() } : { usage: completed, answer };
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
