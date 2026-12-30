import { newId } from '@sacty/contracts/digest';
import type { Spec } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type { Attempt, Pinned, Space, Task } from '@sacty/contracts/task';
import { lifetime } from '@sacty/domain/job';
import { missingReports } from '@sacty/domain/policy';
import { changeChecks, preflight } from '@sacty/domain/project';
import {
  decision,
  orchestrated,
  pendingParts,
  readyToJudge,
  target,
  validParts,
  verified,
} from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import { retainOwner, type Transition } from '../transitions.js';
import { activeAttempt, type Outcome, type Turn } from './turn.js';

type ReserveDependencies = Pick<Dependencies, 'now'>;

/** What distinguishes the attempts that are reserved together. */
type Role = Pick<Attempt, 'lens' | 'part'>;

// Added to the time limit of a worker, in seconds. The worker reports its own
// timeout before the deadline, and its environment outlives both.
const deadlineMargin = 60;
const lifetimeMargin = 120;

/** The number of attempts that the next reservation of a queued task can use. */
export function demand(task: Task): number {
  const parts = pendingParts(task).length;
  if (parts > 0) return parts;
  if (task.stage !== 'observe') return 1;
  // The proposal of an operation to measure follows the last report.
  return Math.max(1, missingReports(task.reports, target(task)).length);
}

/**
 * Records the next attempts before anything starts, so that a restart finds
 * every environment that may exist. Rejects with `snapshot` if the state of the
 * task does not permit its stage.
 */
export function reserve({ now }: ReserveDependencies, { task, pinned, slots }: Turn): Outcome {
  const planned = plannedRoles(task, pinned).slice(0, Math.max(0, slots));
  if (planned.length === 0) return 'waiting';
  const at = now();
  if (task.workspace !== undefined && endsEarly(task.workspace, pinned, at)) return rotate(task);

  const next = structuredClone(task);
  if (pinned.backend.workspace === 'task') next.workspace ??= newSpace(task, pinned, at);
  const { workspace, stage } = next;
  const [active, ...peers] = planned.map((role) => {
    const own = { id: newId(), stage, ttl_seconds: pinned.timeout + lifetimeMargin };
    // Within a shared environment, only the identity of the attempt is new.
    const spec: Spec = { image: pinned.backend.image, ...workspace?.spec, ...own };
    return newAttempt(task, pinned, at, { ...role, spec });
  });
  next.active = active;
  if (peers.length > 0) next.peers = peers;
  next.state = 'running';
  next.runs += planned.length;
  const detail = `${describe(stage, planned)} の実行を予約しました`;
  return { next, change: { event: { kind: 'reserved', detail } } };
}

/** Whether observers may read the version while its verification is still running. */
export function canOverlap(task: Task, pinned: Pinned): boolean {
  const { candidate, inspecting, stage, workspace } = task;
  return (
    pinned.project.overlap_observations === true &&
    orchestrated(task) &&
    workspace?.loaded === true &&
    workspace.retire !== true &&
    stage === 'verify' &&
    candidate !== undefined &&
    inspecting !== true &&
    !verified(task) &&
    changeChecks(task, pinned).checks.length > 1
  );
}

/**
 * Reserves observers while the active verification runs its last check. Their
 * reports only count once that verification has passed. A lens whose early
 * observation has failed is repeated afterwards.
 */
export function reserveObservers({ now }: ReserveDependencies, turn: Turn, passed: number): Outcome {
  const { task, pinned, settings, slots } = turn;
  const { deferred_problem: deferred, observer_retries: failed = {}, peers = [], workspace } = task;
  const { spec } = activeAttempt(task);
  if (workspace === undefined || spec.stage !== 'verify' || deferred !== undefined) return 'waiting';
  if (!canOverlap(task, pinned) || passed !== changeChecks(task, pinned).checks.length - 1) return 'waiting';

  const version = target(task);
  const lenses = missingReports(task.reports, version).filter(
    (lens) => !Object.hasOwn(failed, lens) && !peers.some((peer) => peer.lens === lens),
  );
  const at = now();
  if (lenses.length === 0 || endsEarly(workspace, pinned, at)) return 'waiting';
  const free = Math.min(slots, settings.config.defaults.concurrency - 1 - peers.length);
  if (free < 1) return 'spare';

  const reserved = lenses.slice(0, free);
  const observers = reserved.map((lens) =>
    newAttempt(task, pinned, at, {
      spec: { ...spec, id: newId(), stage: 'observe' },
      lens,
      verify_id: spec.id,
    }),
  );
  const next = structuredClone(task);
  next.peers = [...(next.peers ?? []), ...observers];
  next.runs += observers.length;
  const detail = `最後の検証と並行してコードを確認します。${reserved.join('、')}`;
  return { next, change: { event: { kind: 'overlap', detail } } };
}

/** The attempts that the stage needs, in the order in which they get the free slots. */
function plannedRoles(task: Task, pinned: Pinned): Role[] {
  const { active, candidate, inspecting, notes_only: notes, parts = [], peers = [], stage } = task;
  // Another reservation would lose the environment of these attempts.
  if (active !== undefined || peers.length > 0) throw new ApplicationError('snapshot');
  if (inspecting === true && (stage !== 'verify' || candidate !== undefined)) {
    throw new ApplicationError('snapshot');
  }
  if ((notes === true || pinned.project.source === 'notes') && stage !== 'respond') {
    throw new ApplicationError('snapshot');
  }
  if (parts.length > 0 && !preflight(task)) {
    const pending = pendingParts(task);
    if (!validParts(task) || pending.length === 0) throw new ApplicationError('snapshot');
    return pending.map((part) => ({ part }));
  }
  if (stage === 'decide' && !readyToJudge(task, pinned)) throw new ApplicationError('snapshot');
  if (stage !== 'review' && stage !== 'observe') return [{}];

  const { missing = [] } = decision(task);
  if (missing.length === 0 || !verified(task) || (stage === 'observe') !== orchestrated(task)) {
    throw new ApplicationError('snapshot');
  }
  return missing.slice(0, demand(task)).map((lens) => ({ lens }));
}

function newAttempt(
  task: Task,
  { timeout }: Pinned,
  at: number,
  attempt: Role & Pick<Attempt, 'spec' | 'verify_id'>,
): Attempt {
  return {
    ...attempt,
    digest: target(task),
    started: at,
    deadline: at + (timeout + deadlineMargin) * 1000,
    created: false,
    confirmed: false,
    dispatched: false,
  };
}

function newSpace({ remote_source: remote, stage }: Task, { backend, timeout }: Pinned, at: number): Space {
  const spec: Spec = {
    id: newId(),
    runtime: newId(),
    image: backend.image,
    stage,
    ttl_seconds: timeout + lifetimeMargin,
    // The choice of an environment needs no source.
    ...(remote === true && stage !== 'choose' && { remote: true }),
  };
  return { spec, loaded: false, expires: at + lifetime(spec) * 1000 };
}

/** Whether the shared environment could end before a new attempt does. */
function endsEarly({ expires }: Space, { timeout }: Pinned, at: number): boolean {
  return expires <= at + (timeout + lifetimeMargin) * 1000;
}

function rotate(task: Task): Transition {
  const next = structuredClone(task);
  retainOwner(next);
  if (next.workspace !== undefined) next.workspace.retire = true;
  next.state = 'cleaning';
  next.after = 'queued';
  const detail = '次の試行の実行時間を確保するため、確定済みの版から環境を作り直します';
  return { next, change: { event: { kind: 'rotate', detail } } };
}

function describe(stage: Stage, roles: readonly Role[]): string {
  const parts = roles.flatMap(({ part }) => part ?? []);
  if (parts.length > 0) return `実装の担当 ${parts.join('、')}`;
  const lenses = roles.flatMap(({ lens }) => lens ?? []);
  return lenses.length > 0 ? `${stage} ${lenses.join('、')}` : stage;
}
