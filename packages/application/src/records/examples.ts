import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import type { Comparison, Example, Task } from '@sacty/contracts/task';
import { validCheck } from '@sacty/domain/job';
import { short } from '@sacty/domain/policy';
import { isImmutable } from '@sacty/domain/project';
import { verified } from '@sacty/domain/task';
import { describesChecks, orderKey } from '@sacty/domain/verification/runs';

import { recordedChecks } from '../history.js';
import type { Dependencies } from '../service.js';
import { ifIntact } from '../versions.js';

/** A check prints this before its examples, as a JSON array of pairs of an input and its result. */
const marker = 'KOUBA_EXAMPLES_V1 ';

/**
 * Compares the examples that a check printed on the base and on the current
 * version. A comparison without rows was announced, but cannot be confirmed.
 * It is for display only and changes no decision.
 */
export async function compareExamples(deps: Pick<Dependencies, 'tasks'>, task: Task): Promise<Comparison[]> {
  const baseline = task.environment?.baseline;
  if (baseline?.passed !== true || !verified(task)) return [];
  const announced = baseline.checks.flatMap(({ output }, i) => (output.startsWith(marker) ? [i] : []));
  if (announced.length === 0) return [];

  const run = task.verifications?.at(-1);
  const checks = await ifIntact(() => confirmedChecks(deps, task));
  return announced.map((index): Comparison => {
    // A conditional check can take the position of another command.
    const same = checks !== undefined && orderKey(run?.check_order, index) === index;
    const rows = same ? pairExamples(baseline.checks[index], checks.at(index)) : undefined;
    return rows === undefined ? { check: index + 1 } : { check: index + 1, rows };
  });
}

/** The current checks, if they and those of the base are original and ran in the same image. */
async function confirmedChecks(deps: Pick<Dependencies, 'tasks'>, task: Task): Promise<Check[] | undefined> {
  const { environment, base, input } = task;
  const run = task.verifications?.at(-1);
  const baseline = environment?.baseline;
  if (environment === undefined || baseline === undefined || run === undefined) return undefined;
  const { survey, initial, resolved, image } = environment;
  const sameImage =
    initial !== undefined && isImmutable(initial) && initial.id === resolved?.id && image === initial.id;
  if (survey.commit !== base || !sameImage) return undefined;
  if (run.failed !== undefined || run.image !== image || !describesChecks(run, task)) return undefined;

  const { task: owner } = await deps.tasks.get(baseline.owner);
  if (owner.input.project !== input.project || owner.base !== base) return undefined;
  await deps.tasks.confirm(owner, `baseline/${baseline.key}`, digest(baseline));
  return recordedChecks(deps, task, run);
}

/** Undefined unless both outputs are complete and give a result for exactly the same inputs. */
export function pairExamples(before: Check, after: Check | undefined): Example[] | undefined {
  if (after === undefined || canonicalJson(before.command) !== canonicalJson(after.command)) return undefined;
  const old = examples(before);
  const now = examples(after);
  if (old === undefined || now === undefined || old.size !== now.size) return undefined;
  const rows: Example[] = [];
  for (const [input, result] of [...old].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const changed = now.get(input);
    if (changed === undefined) return undefined;
    rows.push({ input, before: result, after: changed });
  }
  return rows;
}

function examples(check: Check): Map<string, string> | undefined {
  const { output, truncated, exit } = check;
  if (!output.startsWith(marker) || truncated || exit !== 0 || !validCheck(check)) return undefined;
  let pairs: unknown;
  try {
    pairs = parseJson(output.slice(marker.length));
  } catch {
    return undefined;
  }
  if (!Array.isArray(pairs) || pairs.length === 0) return undefined;
  const results = new Map<string, string>();
  for (const pair of pairs) {
    if (!isExample(pair) || results.has(pair[0])) return undefined;
    results.set(...pair);
  }
  return results;
}

/** An empty result was observed. A missing one or null was not. */
function isExample(pair: unknown): pair is [string, string] {
  if (!Array.isArray(pair) || pair.length !== 2) return false;
  const [input, result]: unknown[] = pair;
  if (typeof input !== 'string' || typeof result !== 'string') return false;
  // The replacement character stands for bytes that were lost.
  if (`${input}${result}`.includes('\uFFFD')) return false;
  return short(input, 240) && input === input.trim() && (result === '' || short(result, 500));
}
