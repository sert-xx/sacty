import { isUtf8 } from 'node:buffer';

import type { RunResult } from '@sacty/system/process';

import { classify } from './classify.js';
import { malformed, noUsage, parseObject, readUsage, type Turn } from './turn.js';

/** Claude Code prints a single envelope with the answer and the counters. */
export async function claudeTurn(out: RunResult): Promise<Turn> {
  const envelope = parseObject(out.stdout.toString());
  if (envelope === undefined || envelope.type !== 'result') return { usage: noUsage, failure: malformed() };
  const usage = readUsage(envelope.usage, envelope.total_cost_usd);
  // Anything but an explicit success is a failure, even next to an answer.
  if (envelope.subtype !== 'success' || (envelope.is_error ?? false) !== false) {
    return { usage, failure: classify(out) };
  }
  // The CLI has already parsed the structured answer, so no field can be
  // repeated in it. Without one, the text itself has to be the answer.
  const structured = envelope.structured_output ?? undefined;
  const answer = structured === undefined ? envelope.result : JSON.stringify(structured);
  if (typeof answer !== 'string' || !isUtf8(out.stdout)) return { usage, failure: malformed() };
  return { usage, answer };
}
