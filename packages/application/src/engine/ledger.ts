/**
 * The history of the agents of a task, and the prices behind its amounts. Only
 * this module adds a record. Each function returns another copy of an unsaved
 * task, so that a record is stored together with what the attempt has led to.
 *
 * A task that was accepted without these records never gets one. The same holds
 * for a verification, which has no agent.
 */
import { sha256 } from '@sacty/contracts/digest';
import type { Usage } from '@sacty/contracts/job';
import type { PriceBasis, Pricing } from '@sacty/contracts/pricing';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Assignment, Attempt, AttemptRecord, Task, UsageRecord, UsedAgent } from '@sacty/contracts/task';
import { compact } from '@sacty/domain/input/fields';
import { fixPrices, priceUsage } from '@sacty/domain/pricing';

import { isApplicationError } from '../errors.js';
import { evidence } from '../evidence.js';
import type { Tasks } from '../tasks.js';

/** For an attempt that provably has not reached its CLI, such as one without a credential. */
export const unstarted: Readonly<UsageRecord> = { status: 'unstarted', usd: 0 };

/** The code of an attempt that was cut off for a reason that is not its own. */
const unknownReason = 'unknown';

/**
 * Decides the agent and the prices of a new attempt. Save the objects in the
 * transition that reserves it. Later settings then have no effect on its amount.
 */
export function fixAgent(
  { attempts, input }: Pick<Task, 'attempts' | 'input'>,
  attempt: Attempt,
  assignment: Assignment | undefined,
  pricing: Pricing | undefined,
): { attempt: Attempt; objects: StoredObject[] } {
  if (attempts === undefined || assignment === undefined) return { attempt, objects: [] };
  const { provider, model } = assignment.agent;
  const agent = compact<UsedAgent>({ provider, model, auth: assignment.auth.mode });
  if (pricing === undefined) return { attempt: { ...attempt, agent }, objects: [] };
  const prices = evidence(`price/${attempt.spec.id}`, fixPrices(pricing, input.backend, provider));
  return { attempt: { ...attempt, agent, price_digest: sha256(prices.data) }, objects: [prices] };
}

/**
 * Prices what an attempt has reported, only with the prices that were fixed for
 * it. Undefined if the attempt gets no record. Missing or altered prices leave a
 * gap in the amount and never stop the work. A failed connection to the store is
 * thrown, because it says nothing about them.
 */
export async function usageOf(
  tasks: Pick<Tasks, 'read'>,
  task: Task,
  attempt: Attempt,
  usage: Usage,
): Promise<UsageRecord | undefined> {
  if (task.attempts === undefined || attempt.agent === undefined) return undefined;
  return priceUsage(usage, attempt.agent, await readPrices(tasks, task, attempt));
}

async function readPrices(
  tasks: Pick<Tasks, 'read'>,
  task: Task,
  { price_digest: expected, spec }: Attempt,
): Promise<PriceBasis | undefined> {
  if (expected === undefined) return undefined;
  try {
    return await tasks.read(task, `price/${spec.id}`, expected);
  } catch (error) {
    if (isApplicationError(error, 'snapshot')) return undefined;
    throw error;
  }
}

/** Adds the record of an attempt that has ended. The code tells why its result was not adopted. */
export function record(
  task: Task,
  attempt: Attempt,
  usage: Readonly<UsageRecord> | undefined,
  code?: string,
): Task {
  return usage === undefined ? task : append(task, describe(task, attempt, usage, code));
}

/**
 * Closes attempts whose result nobody will receive any more. What was sent may
 * have cost something, so its amount is unknown and not zero. An attempt that was
 * never sent leaves no record.
 */
export function closeAttempts(task: Task, ended: readonly Attempt[]): Task {
  const { active, after, problem } = task;
  // After a stop by a person, the problem is still that of an earlier attempt.
  const stopped = after === 'paused' || after === 'canceled';
  let next = task;
  for (const attempt of ended) {
    if (!attempt.dispatched) continue;
    const own = attempt === active && !stopped ? problem?.code : undefined;
    next = record(
      next,
      attempt,
      { status: 'unobserved' },
      attempt.replaced ? 'reassigned' : (own ?? unknownReason),
    );
  }
  return next;
}

/** Takes one record over from a state that the store has refused. Nothing else of that state is kept. */
export function keepRecord(
  task: Task,
  { attempts = [] }: Pick<Task, 'attempts'>,
  id: string | undefined,
  code: string,
): Task {
  const refused = attempts.find((item) => item.id === id);
  return append(task, refused && { ...refused, code });
}

function describe(
  { revision }: Task,
  { agent, digest, lens, part, price_digest, spec, started, assigned }: Attempt,
  usage: Readonly<UsageRecord>,
  code: string | undefined,
): AttemptRecord | undefined {
  if (agent === undefined) return undefined;
  const { id, stage } = spec;
  const stored = { id, revision: revision + 1, stage, lens, part, digest, agent, started, assigned };
  return compact<AttemptRecord>({ ...stored, code, usage: { ...usage }, price_digest });
}

/** The first record of an attempt is final, however often its end is reported. */
function append(task: Task, added: AttemptRecord | undefined): Task {
  const { attempts } = task;
  if (attempts === undefined || added === undefined) return task;
  if (attempts.some(({ id }) => id === added.id)) return task;
  return { ...task, attempts: [...attempts, added] };
}
