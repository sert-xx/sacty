import type { Exchange, HistoryEvent, Task } from '@sacty/contracts/task';

const replies: ReadonlySet<string> = new Set(['candidate', 'revise_unchanged']);

/**
 * What ends a revision: a version that a person could accept, or the approval
 * of another proposal. A later request begins another one, whatever it says.
 */
const endings: ReadonlySet<string> = new Set(['ready', 'approve']);

/**
 * What begins other work once a revision has ended. In the middle of one, the
 * request still stands, so the same operations only continue it.
 */
const beginnings: ReadonlySet<string> = new Set(['amend', 'replan']);

/**
 * Selects from the history what a person compares before accepting a version.
 * It only goes by the kind and the order of the events, never by their words.
 * For display only. Undefined if the last request has nothing to do with the
 * work since, because a later report would look like the reply to it.
 */
export function lastExchange(
  history: readonly HistoryEvent[],
  { candidate }: Pick<Task, 'candidate'>,
): Exchange | undefined {
  const made = history.findIndex(({ kind }) => kind === 'candidate');
  if (candidate === undefined || made === -1) return undefined;
  const asked = history.findLast(({ kind }, i) => kind === 'revise' && i > made);
  if (asked === undefined) return undefined;
  const since = history.slice(history.indexOf(asked) + 1);
  const finished = since.findIndex(({ kind }) => endings.has(kind));
  if (finished !== -1 && since.slice(finished).some(({ kind }) => beginnings.has(kind))) return undefined;

  const exchange: Exchange = { asked };
  const earlier = history.slice(made, history.indexOf(asked));
  const ended = earlier.findLastIndex(({ kind }) => endings.has(kind));
  const [origin, ...others] = earlier.slice(ended + 1).filter(({ kind }) => kind === 'revise');
  if (origin !== undefined) exchange.origin = origin;
  if (others.length > 0) exchange.between = others.length;

  // A request always goes to the author first. A missing check that is recorded
  // before any other reply is therefore the reply, and not a decision.
  const first = since.find(({ kind }) => kind === 'needs_check' || replies.has(kind));
  const latest = since.findLast(({ kind }) => replies.has(kind)) ?? first;
  if (first !== latest) exchange.first = first;
  if (latest !== undefined) exchange.latest = latest;
  return exchange;
}
