import type { Brief } from '@sacty/contracts/policy';
import type { Pinned, Task } from '@sacty/contracts/task';
import { validateBrief } from '@sacty/domain/policy';
import { orchestrated } from '@sacty/domain/task';

import { ApplicationError, checkInput } from '../errors.js';
import type { Settings } from '../ports.js';
import { confirmLinked } from '../bundles/fence.js';
import { confirmedVersion, confirmSources } from '../release.js';
import { requireSeparate } from '../separation.js';
import type { Dependencies } from '../service.js';
import { forgetDirections, remember } from './answers.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

type ApprovalDependencies = Pick<Dependencies, 'tasks' | 'settings'>;

/** Starts the implementation of a proposal, as it is or as the person has edited it. */
export async function approve(
  deps: ApprovalDependencies,
  { task, next, action }: Operation,
  pinned: Pinned,
  signal?: AbortSignal,
): Promise<Outcome> {
  const proposed = proposalOf(task);
  const { note = '', brief: edited } = action;
  if (proposed.question !== '' && note === '') {
    throw new ApplicationError('invalid', '判断の理由または回答を入力してください');
  }
  if (edited !== undefined) {
    if (edited.question !== proposed.question) {
      throw new ApplicationError('invalid', '確認事項は変更できません。回答は別途入力してください');
    }
    checkInput(() => validateBrief(edited, task.input.criteria));
  }
  const agreed = edited ?? proposed;
  if (agreed.parallel === true && !orchestrated(task)) throw new ApplicationError('action');
  // Work that answers an inspection must not start if nothing can verify it.
  await confirmSources(deps, task, pinned, signal);

  next.brief = agreed;
  if (agreed.parallel === true) next.parts = agreed.approach.map(() => ({}));
  else clear(next, 'parts');
  // The agreement replaces every direction about the draft.
  clear(next, 'guidance');
  if (!orchestrated(task)) forgetDirections(next);
  if (note !== '') remember(next, 'plan', proposed.question, note);
  enqueue(next, 'implement');
  return {
    detail: edited === undefined ? '提案を承認しました' : '提案を編集して承認しました',
  };
}

/** Accepts a version. The approval belongs to exactly the change that is confirmed here. */
export async function accept(
  deps: ApprovalDependencies,
  { task, next }: Operation,
  pinned: Pinned,
  settings: Settings,
  signal?: AbortSignal,
): Promise<Outcome> {
  await confirmLinked(deps, task, signal);
  requireSeparate(await confirmedVersion(deps, task, signal), task, pinned, settings);
  next.state = 'approved';
  return { detail: '検証済みの差分を承認しました' };
}

function proposalOf({ notes_only: notesOnly, brief, input }: Task): Brief {
  if (notesOnly === true || brief === undefined) throw new ApplicationError('action');
  try {
    validateBrief(brief, input.criteria);
  } catch (error) {
    throw new ApplicationError('action', undefined, { cause: error });
  }
  return brief;
}
