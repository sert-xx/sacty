import type { Instructions } from '@sacty/contracts/job';
import type { Candidate, Task } from '@sacty/contracts/task';
import { comparisonText, repairBases, unresolvedOperation } from '@sacty/domain/behavior';
import { currentHistory, judgmentBasis, overruled } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { agreement } from './input.js';

/**
 * What the next decision answers. Sending the request and accepting the ruling
 * must both use this, so that a ruling only quotes and chooses what it was
 * offered. Confirm the originals of the task first.
 */
export function decisionInput(task: Task): Instructions {
  // The same reports become part of the record of the decision.
  const input: Instructions = { ...versionInput(task), reports: judgmentBasis(task).reports };
  const history = currentHistory(task);
  if (history === undefined) return input;
  return {
    ...input,
    comparison: comparisonText(history),
    repair_bases: repairBases(task, history),
    repeated_sample: unresolvedOperation(history) !== undefined,
  };
}

/** The agreement and the current version, with the earlier decisions that still stand. */
export function versionInput(task: Task): Instructions {
  const { candidate, decisions = [] } = task;
  if (candidate === undefined) throw new ApplicationError('snapshot');
  return {
    ...agreement(task),
    candidate_digest: candidate.digest,
    size_notice: candidate.size_notice,
    author_note: authorNote(candidate),
    prior_decisions: decisions.filter((record) => !overruled(task, record)),
  };
}

/** After a reply without an edit, only its reason answers the last request, not the summary. */
function authorNote({ kept, reply = '', summary }: Candidate): string | undefined {
  if (kept === undefined) return summary;
  return reply === '' ? undefined : `差分を変更しなかった理由「${reply}」`;
}
