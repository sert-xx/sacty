import type { Result, Usage } from '@sacty/contracts/job';
import type { UsageDetails } from '@sacty/contracts/usage';
import { fail, validUsage } from '@sacty/domain/job';

import { isRecord } from '../sources/query.js';

/** The limit of one answer in bytes. */
export const maxAnswer = 64 * 1024;

/** The totals never contain the details. Whether they are returned is up to the request. */
export interface Consumption {
  usage: Usage;
  details: UsageDetails;
}

/** What a CLI reports about its turn. The answer is JSON text that nobody has checked yet. */
export type Turn = Consumption & ({ answer: string } | { failure: Result });

export const noUsage: Readonly<Usage> = Object.freeze({ input_tokens: 0, output_tokens: 0 });

export function malformed(): Result {
  return fail('invalid_output', 'CLI の出力が工程の形式に一致しません。この工程だけを再試行できます。');
}

/** Counters that cannot be right are left out. They do not affect the answer. */
export function readUsage(tokens: unknown, cost: unknown): Usage {
  const { input_tokens: input = 0, output_tokens: output = 0 } = isRecord(tokens) ? tokens : {};
  const usd = cost ?? 0;
  if (typeof input !== 'number' || typeof output !== 'number' || typeof usd !== 'number') return noUsage;
  const usage = { input_tokens: input, output_tokens: output, ...(usd !== 0 && { reported_usd: usd }) };
  return validUsage(usage) ? usage : noUsage;
}

/** Reads what a CLI wrote about itself. An answer needs the strict parser instead. */
export function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
