import { digest } from '@sacty/contracts/digest';
import type { Decision, DecisionRecord, Judgment, Reports } from '@sacty/contracts/policy';
import { counterexample } from '@sacty/contracts/policy';
import type { Pinned, Task } from '@sacty/contracts/task';

import { comparisonReport } from '../behavior.js';
import {
  aggregate,
  amendmentRevision,
  amendmentTarget,
  completeReports,
  missingReports,
  validateJudgment,
} from '../policy.js';
import { testChanges, verificationReport } from '../verification.js';
import { currentBehavior, exploring } from './behavior.js';
import { earlierReport } from './earlier.js';
import { asOf } from './feedback.js';
import { criteria, currentDigest, orchestrated, target, verified } from './version.js';

/** Adds the reports of the controller, once the observers have finished on a verified version. */
function reportsFor(task: Task, prior: readonly DecisionRecord[]): Reports {
  const { reports = {} } = task;
  const version = target(task);
  if (!completeReports(reports, version) || !verified(task)) return reports;
  const measured = currentBehavior(task);
  const supplied = [
    verificationReport(task),
    measured === undefined ? undefined : comparisonReport(measured, version),
    earlierReport(task, prior)?.report,
  ].filter((report) => report !== undefined);
  return { ...reports, ...Object.fromEntries(supplied.map((report) => [report.lens, report])) };
}

/**
 * What the next decision answers, and the digest of everything that it is based
 * on. Both become part of its record. Identifiers alone are not enough, because
 * an answer of a person can change the right outcome for the same code.
 */
export function judgmentBasis(
  task: Task,
  prior: readonly DecisionRecord[] = task.decisions ?? [],
): Pick<DecisionRecord, 'inputs' | 'reports'> {
  const { id, base, input, brief, candidate, pin_digest } = task;
  const reports = reportsFor(task, prior);
  const inputs = digest({
    id,
    base,
    pin_digest,
    input,
    brief,
    candidate,
    check_seal: task.check_seal ?? '',
    guidance: task.guidance ?? '',
    answers: task.answers ?? {},
    behavior: task.behavior ?? [],
    reports,
    prior,
    // The report shows only the beginning of a long list of tests.
    test_changes: testChanges(task, task.checks ?? []).detail,
  });
  return { reports, inputs: amendmentTarget(task.amendments, inputs) };
}

/**
 * The last ruling, if it still answers exactly the current evidence. An older
 * conclusion is never used for a new version, other criteria or new answers.
 */
export function currentJudgment(task: Task): Judgment | undefined {
  const { decisions = [], candidate, measuring, amendments } = task;
  const last = decisions.at(-1);
  if (last === undefined || measuring !== undefined || !orchestrated(task) || !verified(task)) return undefined;
  if (last.candidate_id !== candidate?.id || last.digest !== candidate.digest) return undefined;
  if ((last.conditions_revision ?? 0) !== amendmentRevision(amendments)) return undefined;
  const { inputs, reports } = judgmentBasis(asOf(task, last), decisions.slice(0, -1));
  if (last.inputs !== inputs || digest(last.reports) !== digest(reports)) return undefined;
  try {
    validateJudgment(last.judgment, reports, target(task));
    return last.judgment;
  } catch {
    return undefined;
  }
}

/** The reports that the current judgment answered. Without one, those for the next decision. */
export function decisionReports(task: Task): Reports {
  const { decisions = [] } = task;
  const last = decisions.at(-1);
  // Its own corrections are a question to the next decision, not to itself.
  if (last !== undefined && currentJudgment(task) !== undefined) return last.reports;
  return reportsFor(task, decisions);
}

/** Whether every report on the current version is available, including a configured comparison. */
export function readyToJudge(task: Task, { project }: Pick<Pinned, 'project'>): boolean {
  return (
    orchestrated(task) &&
    verified(task) &&
    task.measuring === undefined &&
    completeReports(task.reports, target(task)) &&
    (project.comparison === undefined || currentBehavior(task) !== undefined)
  );
}

/** The conclusion about the current version, from the orchestrator or from all reviewers. */
export function decision(task: Task): Decision {
  if (task.candidate === undefined) return { verdict: 'pending' };
  if (!orchestrated(task)) {
    return aggregate(task.input.lenses, currentDigest(task), criteria(task).length, task.reviews ?? {});
  }
  return {
    verdict: currentJudgment(task)?.verdict ?? 'pending',
    missing: exploring(task) ? [counterexample] : missingReports(task.reports, target(task)),
  };
}

/**
 * Whether the current version passed its checks and its review. The task is only
 * a summary, so compare the evidence with its originals before a release.
 */
export function checked(task: Task): boolean {
  return verified(task) && decision(task).verdict === 'pass';
}
