import { assessChange } from '@sacty/domain/reviews/risk';
import { currentVersion } from '../versions.js';
import type { EventDraft, Object as StoredObject } from '@sacty/contracts/store';
import type { Pinned, Task, TrialStatus } from '@sacty/contracts/task';
import { changeChecks } from '@sacty/domain/project';
import { currentJudgment, shorten, target } from '@sacty/domain/task';

import { addTrial } from '../outputs.js';
import type { Dependencies } from '../service.js';
import { finish, type Transition } from '../transitions.js';

type ConcludeDependencies = Pick<Dependencies, 'tasks'>;

/**
 * Orders the next implementation for a failed check, a finding, a decision or a
 * conflict between parts. `next` already holds the evidence, which `record`
 * stores. `detail` becomes the instruction, so it must only contain what was
 * adopted. A person can approve one implementation in advance. That one is used
 * up here and does not count as an automatic repair.
 */
export async function repair(
  deps: ConcludeDependencies,
  next: Task,
  pinned: Pinned,
  detail: string,
  record: StoredObject,
  signal?: AbortSignal,
): Promise<Transition> {
  next.retries = 0;
  next.repair = detail;
  const preview = shorten(detail, 240);
  if (next.amend_request !== undefined && next.amend_request === target(next)) {
    delete next.amend_request;
    next.stage = 'implement';
    const event = { kind: 'apply_amendment', detail: `訂正時に依頼された実装に進みます。${preview}` };
    return finish(next, 'queued', event, [record]);
  }
  if (next.reworks >= next.max_reworks) {
    const reason = next.max_reworks === 0 ? '自動修正は無効です。' : '自動修正の上限に達しました。';
    const message = `${reason}検証とレビューの結果を確認し、必要なら修正を指示してください。`;
    next.problem = { code: 'rework_limit', message };
    const event = { kind: 'rework_limit', detail: message };
    return concludeTrial(deps, next, pinned, 'blocked', event, record, signal);
  }
  next.reworks += 1;
  next.stage = 'implement';
  const event = { kind: 'rework', detail: `自動修正 ${next.reworks}/${next.max_reworks}。${preview}` };
  return finish(next, 'queued', event, [record]);
}

/**
 * Ends the work on the current version and keeps it as a trial, which refers to
 * the `record` of the same save. Work that stops before its checks have run
 * says nothing about a version, so it leaves no trial.
 */
export async function concludeTrial(
  deps: ConcludeDependencies,
  next: Task,
  pinned: Pinned,
  after: 'ready' | 'blocked',
  event: EventDraft,
  record: StoredObject,
  signal?: AbortSignal,
): Promise<Transition> {
  if (next.candidate === undefined || next.stage === 'implement' || (next.checks ?? []).length === 0) {
    return finish(next, after, event, [record]);
  }
  if (after === 'ready') {
    const gaps = [...(next.check_notes ?? [])];
    if (next.checks?.some((check) => check.exit !== 0)) gaps.push('検証が不成功です');
    if (next.demo) gaps.push('デモのため AI 判定は模擬です');
    const version = await currentVersion(deps, next);
    next.change_risk = {
      id: next.candidate.id,
      digest: next.candidate.digest,
      seal: next.check_seal,
      ...assessChange(next.candidate.paths, version.patch, gaps),
    };
  }
  const outcome = after === 'ready' ? event.detail : (next.repair ?? '');
  const trial = await addTrial(
    deps,
    next,
    pinned,
    {
      status: statusOf(next, after),
      decision: currentJudgment(next)?.action ?? outcome,
      required: changeChecks(next, pinned).checks.length,
    },
    record,
  );
  signal?.throwIfAborted();
  return finish(next, after, event, [record, trial]);
}

function statusOf({ stage }: Task, after: 'ready' | 'blocked'): TrialStatus {
  if (after === 'ready') return 'verified';
  return stage === 'verify' ? 'check_failed' : 'changes_requested';
}
