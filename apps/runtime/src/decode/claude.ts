import { isUtf8 } from 'node:buffer';

import type { Credential } from '@sacty/contracts/job';
import type { RunResult } from '@sacty/system/process';

import { claudeDetails, unreported } from '../usage.js';
import { classify } from './classify.js';
import { readRun } from './stream.js';
import { malformed, noUsage, readUsage, type Turn } from './turn.js';

/** Claude Code ends with an envelope that holds the answer and the counters of the whole run. */
export async function claudeTurn(out: RunResult, mode: Credential['mode'] | undefined): Promise<Turn> {
  const { envelope } = readRun(out.stdout, mode);
  if (envelope === undefined) return { usage: noUsage, details: unreported, failure: malformed() };
  const used = {
    usage: readUsage(envelope.usage, envelope.total_cost_usd),
    details: claudeDetails(envelope),
  };
  // Anything but an explicit success is a failure, even next to an answer.
  if (envelope.subtype !== 'success' || (envelope.is_error ?? false) !== false) {
    return { ...used, failure: classify(out) };
  }
  // The CLI has already parsed the structured answer, so no field can be
  // repeated in it. Without one, the text itself has to be the answer.
  const structured = envelope.structured_output ?? undefined;
  const answer = structured === undefined ? envelope.result : JSON.stringify(structured);
  if (typeof answer !== 'string' || !isUtf8(out.stdout)) return { ...used, failure: malformed() };
  return { ...used, answer };
}
