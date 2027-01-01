import type { Sample } from '@sacty/contracts/job';
import { SampleStatus } from '@sacty/contracts/job';
import type { Observation } from '@sacty/contracts/policy';
import { Stage } from '@sacty/contracts/policy';
import type { BehaviorRun } from '@sacty/contracts/task';
import { BehaviorStatus, BehaviorTrend } from '@sacty/contracts/task';

import { sampleKey, validSample } from '../job.js';
import { canonicalObject, validateObservation } from '../policy.js';

/** What a run needs next. */
export type Step = 'propose' | 'measure_before' | 'measure_after' | 'judge';

/** Never skips the candidate because the base was unreadable. Both outcomes are part of the evidence. */
export function nextStep(run: BehaviorRun): Step {
  if (run.status !== undefined) return 'judge';
  if (run.probe_id === undefined) return 'propose';
  return run.before === undefined ? 'measure_before' : 'measure_after';
}

const stages: Readonly<Record<Step, Stage>> = {
  propose: Stage.observe,
  measure_before: Stage.verify,
  measure_after: Stage.verify,
  judge: Stage.decide,
};

/** The stage whose worker provides what the run needs next. */
export function behaviorStage(run: BehaviorRun): Stage {
  return stages[nextStep(run)];
}

/** Reports whether both versions gave a value that can be compared. */
export function comparable({ status }: BehaviorRun): boolean {
  return status === BehaviorStatus.same || status === BehaviorStatus.different;
}

/** The JSON text of a confirmed measurement. Anything else says nothing about the behavior. */
export function confirmedValue(sample: Sample | undefined): string | undefined {
  return sample?.status === SampleStatus.ok && validSample(sample) ? sample.value : undefined;
}

/**
 * Judges the two readings against each other and against the earlier runs,
 * given oldest first. It never says whether a difference was intended.
 */
export function compareReadings(
  run: BehaviorRun,
  earlier: readonly BehaviorRun[],
): Pick<BehaviorRun, 'status' | 'trend'> {
  const before = confirmedValue(run.before);
  const after = confirmedValue(run.after);
  if (before === undefined || after === undefined) return { status: BehaviorStatus.unknown };
  let trend: BehaviorTrend | undefined;
  for (const old of [...earlier].reverse()) {
    const control = confirmedValue(old.before);
    if (old.probe_id !== run.probe_id || control === undefined) continue;
    if (control !== before) return { status: BehaviorStatus.unstableBase };
    // The most recent match fixes the trend. All earlier controls still count,
    // including those whose candidate could not be measured.
    const value = confirmedValue(old.after);
    if (value === undefined || trend === BehaviorTrend.unchanged || trend === BehaviorTrend.returned) continue;
    if (value !== after) trend = BehaviorTrend.changed;
    else trend = trend === undefined ? BehaviorTrend.unchanged : BehaviorTrend.returned;
  }
  const status = before === after ? BehaviorStatus.same : BehaviorStatus.different;
  return trend === undefined ? { status } : { status, trend };
}

/** Accepts the reply of the observer that proposes the operation. `id` is its attempt. */
export function withOperation(run: BehaviorRun, id: string, observation: Observation): BehaviorRun {
  if (nextStep(run) !== 'propose') throw new Error('比較する操作は既に決まっています');
  validateObservation(observation);
  const { summary, signals, probe_input: raw = '' } = observation;
  if (signals.length > 0) throw new Error('反例探索は操作と根拠だけを返してください');
  const next: BehaviorRun = { ...run, id, probe_id: id, summary };
  if (raw === '') return { ...next, status: BehaviorStatus.skipped };
  const input = canonicalObject(raw);
  if (input === undefined) throw new Error('操作の入力を一つのJSONオブジェクトで指定してください');
  return { ...next, input };
}

/** Ends the run after the last failed attempt to obtain an operation. */
export function withoutOperation(run: BehaviorRun, id: string): BehaviorRun {
  if (nextStep(run) !== 'propose') throw new Error('比較する操作は既に決まっています');
  const summary = '操作の提案を取得できませんでした。比較は未実施です。';
  return { ...run, id, probe_id: id, summary, status: BehaviorStatus.noInput };
}

/**
 * Accepts a measurement of the base, then one of the candidate. The key of the
 * sample ties it to this attempt, the registered command and the input, so a
 * late or repeated reply is never taken for it.
 */
export function withSample(
  run: BehaviorRun,
  id: string,
  command: readonly string[],
  sample: Sample | undefined,
  earlier: readonly BehaviorRun[],
): BehaviorRun {
  const step = nextStep(run);
  if (run.input === undefined || (step !== 'measure_before' && step !== 'measure_after')) {
    throw new Error('測定する操作がありません');
  }
  if (sample === undefined || !validSample(sample) || sample.key !== sampleKey(id, command, run.input)) {
    throw new Error('実測の結果と今回指定した操作が一致しません');
  }
  if (step === 'measure_before') return { ...run, id, before: sample };
  const measured: BehaviorRun = { ...run, id, after: sample };
  return { ...measured, ...compareReadings(measured, earlier) };
}
