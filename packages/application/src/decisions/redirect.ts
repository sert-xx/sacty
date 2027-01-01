import type { Pinned, Task } from '@sacty/contracts/task';
import { orchestrated } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { beginInspection } from '../transitions.js';
import { rememberDirection } from './answers.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

/**
 * Repeats a consultation as another kind of work. Earlier results stay in the
 * history. A change still needs a proposal and its approval.
 */
export function redirect({ task, next, action }: Operation, pinned: Pick<Pinned, 'project'>): Outcome {
  const { mode, note = '' } = action;
  if (mode === undefined || task.candidate !== undefined || !orchestrated(task)) {
    throw new ApplicationError('action');
  }
  if (mode === 'plan' && task.notes_only === true) throw new ApplicationError('action');
  if (task.study !== undefined && mode !== 'research') {
    throw new ApplicationError(
      'invalid',
      '知識案の訂正は research を指定してください。別の仕事は成果から依頼できます',
    );
  }
  if (mode === task.preference && note === '') {
    throw new ApplicationError('invalid', '訂正内容を入力するか、新しい種類を指定してください');
  }

  // Corrections of internal work can name a finding that other readers must not see.
  if ((task.input.from ?? []).length > 0 && !forOthers(currentMode(task)) && forOthers(mode)) {
    next.private_through = task.revision;
  }
  next.preference = mode;
  clear(next, 'internal_mode', 'route_reason', 'brief', 'proposal_evidence', 'guidance');
  if (note !== '') {
    next.guidance = note;
    rememberDirection(next, '依頼の訂正', note);
  }
  if (mode === 'inspect') {
    const { event, objects = [] } = beginInspection(next, pinned).change;
    return { ...event, objects: [...objects] };
  }
  enqueue(next);
  return { detail: `依頼の種類を指定して相談をやり直します。${mode}` };
}

function currentMode({ internal_mode: internal, preference, input }: Task): string {
  return internal ?? preference ?? input.mode;
}

function forOthers(mode: string): boolean {
  return mode === 'ask' || mode === 'page';
}
