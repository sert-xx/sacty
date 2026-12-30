import type { Instructions } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { comparisonText, repairBases, unresolvedOperation } from '@sacty/domain/behavior';
import { decisionRef } from '@sacty/domain/policy';
import { currentHistory, judgmentBasis, withdrawn } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { agreement } from './input.js';

/**
 * What the next decision answers. Sending the request and accepting the ruling
 * must both use this, so that a ruling only quotes and chooses what it was
 * offered. Confirm the originals of the task first.
 */
export function decisionInput(task: Task): Instructions {
  const { candidate, decisions = [] } = task;
  if (candidate === undefined) throw new ApplicationError('snapshot');
  const input: Instructions = {
    ...agreement(task),
    candidate_digest: candidate.digest,
    size_notice: candidate.size_notice,
    // After a reply without an edit, the summary no longer answers the last request.
    author_note: candidate.kept === undefined ? candidate.summary : undefined,
    // The same reports become part of the record of the decision.
    reports: judgmentBasis(task).reports,
    prior_decisions: decisions.filter((_, i) => !withdrawn(task, decisionRef(i + 1))),
  };
  const history = currentHistory(task);
  if (history === undefined) return input;
  return {
    ...input,
    comparison: comparisonText(history),
    repair_bases: repairBases(task, history),
    repeated_sample: unresolvedOperation(history) !== undefined,
  };
}
