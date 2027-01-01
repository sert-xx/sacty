import type { Result, Spec, Unmet } from '@sacty/contracts/job';
import type { UnmetRecord } from '@sacty/contracts/task';
import { earlyObserver, unmetProblem } from '@sacty/domain/task';

import { evidence } from '../evidence.js';
import { finish, type Transition } from '../transitions.js';
import type { CandidateDependencies } from './candidate.js';
import { keepUnfinished } from './implementation.js';
import { activeAttempt, type Turn } from './turn.js';

/**
 * Stops the task for work that the request requires and that could not be done.
 * This is no failure, so it uses up neither a retry nor a repair. What came with
 * the report is kept as a record, but it is never adopted as the outcome of the
 * stage. Only the edits of an author continue as a draft.
 */
export async function acceptUnmet(
  deps: CandidateDependencies,
  turn: Turn,
  result: Result,
  items: readonly Unmet[],
  signal?: AbortSignal,
): Promise<Transition> {
  const { spec } = activeAttempt(turn.task);
  const task = structuredClone(turn.task);
  task.unmet = joined(task.unmet, spec, items);
  // The verification beside an early observer would otherwise request the same observation again.
  if (earlyObserver(task)) task.deferred_problem ??= unmetProblem(task.unmet);

  const report = { ...result };
  delete report.changes;
  delete report.originals;
  const record = evidence(`unmet/${spec.id}`, report);
  const { id, stage } = spec;
  const { message } = unmetProblem({ id, stage, items: [...items] });
  if (stage !== 'implement') return finish(task, 'queued', { kind: 'unmet', detail: message }, [record]);

  const transition = await keepUnfinished(deps, { ...turn, task }, result, signal);
  const { objects = [] } = transition.change;
  const detail = [message, draftNote(result, transition)].filter(Boolean).join(' ');
  const event = { kind: 'unmet', detail };
  return { ...transition, change: { event, objects: [...objects, record] } };
}

/** Attempts that run at the same time can each report something. The person decides about all of it at once. */
function joined(earlier: UnmetRecord | undefined, { id, stage }: Spec, items: readonly Unmet[]): UnmetRecord {
  if (earlier === undefined) return { id, stage, items: [...items] };
  const added = items.filter(
    ({ feature, remaining }) =>
      !earlier.items.some((known) => known.feature === feature && known.remaining === remaining),
  );
  return { ...earlier, items: [...earlier.items, ...added] };
}

/** Says what has become of the edits, because the person decides how to go on. */
function draftNote({ changes = {} }: Result, { next, change }: Transition): string {
  if (Object.keys(changes).length === 0) return '';
  if (change.event.kind === 'scope') {
    return '途中の変更は、変更できる範囲を外れるか元の版に適用できないため、引き継ぎません。';
  }
  return next.merge === undefined && (next.parts ?? []).length === 0
    ? '途中の変更は未検証の記録として残しました。再開後は直前の版から作業します。'
    : '途中の変更は未検証の下書きとして残し、再開後の担当に引き継ぎます。';
}
