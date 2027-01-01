import type { Result } from '@sacty/contracts/job';
import { counterexample, type Observation } from '@sacty/contracts/policy';
import type { Attempt } from '@sacty/contracts/task';
import { withOperation } from '@sacty/domain/behavior';
import {
  bindObservation,
  completeReports,
  missingReports,
  validateObservation,
  validLens,
} from '@sacty/domain/policy';
import { earlyObserver, exploring, orchestrated, target, verified } from '@sacty/domain/task';
import { observationSeal } from '@sacty/domain/verification';

import { confirmRuns } from '../content.js';
import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { afterObservations, finish, recordRun, type Transition } from '../transitions.js';
import { confirmLocations } from './locations.js';
import { activeAttempt, type Turn } from './turn.js';

type ObservationDependencies = Pick<Dependencies, 'tasks'>;

/** Adopts the report of one observer, or the operation that one proposes to measure. */
export async function acceptObservation(
  deps: ObservationDependencies,
  turn: Turn,
  { observation }: Result,
): Promise<Transition> {
  const active = activeAttempt(turn.task);
  const adopted = checkInput(() => {
    validateObservation(observation);
    return observation;
  });
  return active.lens === counterexample
    ? acceptOperation(deps, turn, active, adopted)
    : acceptReport(deps, turn, active, adopted);
}

/** An observer never decides. Its report only becomes evidence for the version that it has seen. */
async function acceptReport(
  deps: ObservationDependencies,
  { task, pinned }: Turn,
  { lens, spec }: Attempt,
  observation: Observation,
): Promise<Transition> {
  const early = earlyObserver(task);
  const version = target(task);
  const expected =
    validLens(lens) &&
    orchestrated(task) &&
    (early || verified(task)) &&
    missingReports(task.reports, version).includes(lens);
  if (!expected || (observation.probe_input ?? '') !== '') {
    throw new ApplicationError('invalid', '依頼した観点と検証済みの版を確認できません');
  }
  await confirmLocations(deps, task, observation.signals, 'source');

  const report = bindObservation(observation, lens, version);
  const next = structuredClone(task);
  next.reports = { ...next.reports, [lens]: report };
  delete next.observer_retries?.[lens];
  // The count belongs to the verification while that one is still running.
  if (!early) next.retries = 0;
  // The seal covers this report as well, so it comes last.
  const seal = observationSeal(next, pinned);
  if (seal === undefined) delete next.observation_seal;
  else next.observation_seal = seal;
  if (verified(next) && completeReports(next.reports, version)) afterObservations(next, pinned);
  const event = { kind: 'observed', detail: `${lens} · ${observation.summary}` };
  return finish(next, 'queued', event, [evidence(`observe/${spec.id}`, report)]);
}

async function acceptOperation(
  deps: ObservationDependencies,
  { task, pinned }: Turn,
  { spec }: Attempt,
  observation: Observation,
): Promise<Transition> {
  const { measuring } = task;
  if (measuring === undefined || !exploring(task)) throw new ApplicationError('snapshot');
  await confirmRuns(deps, task, pinned);
  const run = checkInput(() => withOperation(measuring, spec.id, observation));
  const detail = `比較する操作を検討しました。${observation.summary}`;
  return recordRun(task, run, { kind: 'operation', detail });
}
