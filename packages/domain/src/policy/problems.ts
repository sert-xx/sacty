import type { Correction, DecisionRecord } from '@sacty/contracts/policy';
import { ControllerReport, maxEarlier } from '@sacty/contracts/policy';

import { lookup } from './shape.js';

/**
 * What became of a problem that a task once chose to fix. It is derived from
 * the stored decisions alone. The decision and the correction that adopted it
 * are its identity, so no second list can drift from the authorized wording.
 * Decisions and corrections are numbered from one. Zero means none.
 */
export interface AdoptedProblem {
  decision: number;
  number: number;
  /** The version in which it was found. */
  digest: string;
  fix: Correction;
  /** The latest decision with a correction that cites this problem. */
  rewrite_in: number;
  /** The number of that correction. */
  rewrite: number;
  /** The latest decision that adopted or answered it. */
  judged: number;
  /** The conditions of that decision. */
  judged_revision: number;
  /** The conditions of the last answer that settled anything. */
  revision: number;
  /** The decision whose withdrawal has not been answered since. */
  withdrawn: number;
  /** Why that decision withdrew it. */
  reason: string;
  /** The rejected pass that relied on a withdrawal. */
  rejected: number;
  /** The last answer, if it was "ask" or a "dismiss" without a conclusion. */
  waiting: '' | 'ask' | 'dismiss';
}

/** The name by which signals and assessments cite a decision. */
export function decisionRef(decision: number): string {
  return `decision-${decision}`;
}

/**
 * Lists every problem in the order it was adopted. `rejected` is the number of
 * the latest pass that a person rejected, or zero. An approval presents all
 * withdrawals made so far, so the rejection voids every one up to that pass.
 *
 * Rejecting one way to fix a problem says nothing about the problem itself.
 * Only an explicit answer changes its state. A correction that cites it is a
 * proposal of its own and never replaces the original evidence.
 */
export function adoptedProblems(records: readonly DecisionRecord[], rejected: number): AdoptedProblem[] {
  const all: AdoptedProblem[] = [];
  for (const [i, record] of records.entries()) {
    const decision = i + 1;
    const conditions = record.conditions_revision ?? 0;
    const { verdict, responses, corrections = [] } = record.judgment;
    const signals = lookup(record.reports, ControllerReport.earlier)?.signals ?? {};
    const cited = new Map<string, AdoptedProblem>();
    for (const { ref, use, reason } of responses) {
      const signal = lookup(signals, ref);
      const problem = all.find((p) => signal?.file === decisionRef(p.decision) && signal.line === p.number);
      if (problem === undefined) continue;
      cited.set(ref, problem);
      problem.judged = decision;
      problem.judged_revision = conditions;
      problem.waiting = '';
      if (use === 'ask' || (use === 'dismiss' && verdict !== 'pass' && verdict !== 'change')) {
        problem.waiting = use;
      } else if (use !== 'dismiss') {
        problem.withdrawn = 0;
        problem.rejected = 0;
        problem.revision = conditions;
      } else if (decision <= rejected) {
        // The problem stands as it did before this answer.
        problem.rejected = rejected;
      } else {
        problem.withdrawn = decision;
        problem.reason = reason;
        problem.rejected = 0;
        problem.revision = conditions;
      }
    }
    if (verdict !== 'change') continue;
    for (const [n, fix] of corrections.entries()) {
      for (const ref of fix.refs) {
        const problem = cited.get(ref);
        if (problem === undefined) continue;
        problem.rewrite_in = decision;
        problem.rewrite = n + 1;
      }
      all.push({
        decision,
        number: n + 1,
        digest: record.digest,
        fix,
        rewrite_in: 0,
        rewrite: 0,
        judged: decision,
        judged_revision: conditions,
        revision: conditions,
        withdrawn: 0,
        reason: '',
        rejected: 0,
        waiting: '',
      });
    }
  }
  return all;
}

/**
 * Reports a withdrawal that still holds. It speaks only for the conditions it
 * was judged under, so its reason cannot decide the question after an amendment.
 */
export function settledProblem(problem: AdoptedProblem, revision: number): boolean {
  return problem.withdrawn > 0 && problem.revision === revision;
}

/** Leaves out the problems settled under the current conditions. */
export function openProblems(problems: readonly AdoptedProblem[], revision: number): AdoptedProblem[] {
  return problems.filter((problem) => !settledProblem(problem, revision));
}

/**
 * Picks the open problems for the next decision. Those left open by the last
 * answer, or whose withdrawal a person rejected, come first, then the least
 * recently judged. The others, counted in `left`, come up in a later decision.
 */
export function problemsToAsk(open: readonly AdoptedProblem[]): { asked: AdoptedProblem[]; left: number } {
  const order = (problem: AdoptedProblem): number => (problem.waiting !== '' || problem.rejected > 0 ? 0 : 1);
  const asked = [...open].sort((a, b) => order(a) - order(b) || a.judged - b.judged).slice(0, maxEarlier);
  return { asked, left: open.length - asked.length };
}

/**
 * Picks the open problems that an author must keep fixed. Those not yet judged
 * under the current conditions, or dismissed without a conclusion, stay with
 * the decision maker. `included` is the decision whose own corrections the
 * author already receives, or zero.
 */
export function problemsToHandOver(
  open: readonly AdoptedProblem[],
  revision: number,
  included: number,
): AdoptedProblem[] {
  return open.filter(
    (problem) =>
      problem.waiting !== 'dismiss' && problem.judged_revision === revision && problem.decision !== included,
  );
}

/** The withdrawals that nobody has answered since, newest first. */
export function withdrawnProblems(problems: readonly AdoptedProblem[]): AdoptedProblem[] {
  return problems
    .filter((problem) => problem.withdrawn > 0)
    .reverse()
    .sort((a, b) => b.withdrawn - a.withdrawn);
}

/**
 * Reports a version with problems, all of them settled. A rewritten problem is
 * asked about separately, so each needs its own answer.
 */
export function retractedVersion(
  problems: readonly AdoptedProblem[],
  digest: string,
  revision: number,
): boolean {
  const found = problems.filter((problem) => problem.digest === digest);
  return found.length > 0 && found.every((problem) => settledProblem(problem, revision));
}
