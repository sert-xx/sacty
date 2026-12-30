import type { Result } from '@sacty/contracts/job';
import type { DecisionRecord } from '@sacty/contracts/policy';
import { canWatch } from '@sacty/domain/behavior';
import { validateHandoff } from '@sacty/domain/job';
import { amendmentRevision, repairText, validateJudgment } from '@sacty/domain/policy';
import {
  checked,
  currentBehavior,
  judgmentBasis,
  notesWithUnasked,
  readyToJudge,
  target,
} from '@sacty/domain/task';
import { repeatedFix } from '@sacty/domain/verification';

import { confirmDecisions, confirmRuns } from '../content.js';
import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { finish, type Transition } from '../transitions.js';
import { currentVersion } from '../versions.js';
import { concludeTrial, repair } from './conclude.js';
import { decisionInput } from './decision-input.js';
import { activeAttempt, type Turn } from './turn.js';

/**
 * Adopts the ruling of the orchestrator on the current version. It is recorded
 * together with everything that it answers, so that it never applies to another
 * version, to other criteria or after a new answer of a person.
 */
export async function acceptJudgment(
  deps: Pick<Dependencies, 'tasks'>,
  { task, pinned }: Turn,
  { judgment }: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { spec } = activeAttempt(task);
  const { candidate } = task;
  if (candidate === undefined || !readyToJudge(task, pinned)) {
    throw new ApplicationError('invalid', '検証と全観点の報告が同じ版にそろっていません');
  }
  await currentVersion(deps, task);
  await confirmRuns(deps, task, pinned);
  await confirmDecisions(deps, task);

  const basis = judgmentBasis(task);
  const adopted = checkInput(() => {
    validateJudgment(judgment, basis.reports, target(task));
    const { watch = [] } = judgment;
    if (watch.length > 0 && !canWatch(currentBehavior(task), watch)) {
      throw new Error(
        'watch は重複なく原版か候補の出力に実在する末端の値を JSON Pointer で指定します。特定できなければ空配列です',
      );
    }
    validateHandoff(decisionInput(task), judgment, pinned.context.decide?.rules);
    return judgment;
  });

  const entry: DecisionRecord = {
    id: spec.id,
    candidate_id: candidate.id,
    digest: candidate.digest,
    ...basis,
    judgment: adopted,
  };
  const conditions = amendmentRevision(task.amendments);
  if (conditions > 0) entry.conditions_revision = conditions;
  if (task.carry_corrections === true) entry.revision = task.revision + 1;
  const record = evidence(`decision/${entry.id}`, entry);

  const next = structuredClone(task);
  // Both notes compare this decision with the earlier ones only.
  const recurrence = repeatedFix(task, entry);
  next.check_notes = notesWithUnasked(task);
  next.decisions = [...(task.decisions ?? []), entry];
  next.retries = 0;

  const { verdict, action } = adopted;
  switch (verdict) {
    case 'pass':
      delete next.amend_request;
      if (!checked(next)) throw new ApplicationError('invalid', '総合判断の根拠を検証できません');
      return concludeTrial(deps, next, pinned, 'ready', { kind: 'ready', detail: action }, record, signal);
    case 'needs_check':
      next.problem = {
        code: verdict,
        message:
          '必須の検証記録が足りません。管理者が確認済みの検証を設定の checks 末尾に追加し、同じ差分を再検証してください。',
      };
      return finish(next, 'blocked', { kind: verdict, detail: action }, [record]);
    case 'unsure':
      next.problem = {
        code: verdict,
        message: '人の判断が必要です。回答後はこの版の総合判断だけをやり直します。',
      };
      return finish(next, 'blocked', { kind: verdict, detail: action }, [record]);
    default: {
      // The author only receives what was adopted, never a dismissed proposal.
      const instructions = [repairText(entry)];
      if (recurrence !== undefined) {
        instructions.unshift(recurrence);
        next.check_notes.push(recurrence);
      }
      return repair(deps, next, pinned, instructions.join('\n'), record, signal);
    }
  }
}
