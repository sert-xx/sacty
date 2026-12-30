import type { Spec, Status } from '@sacty/contracts/job';

import { isSpec, isStatus } from './wire.js';

const idPattern = /^[0-9a-f]{32}$/;
const instancePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const imagePattern = /^[a-zA-Z0-9][a-zA-Z0-9/._:@-]{0,299}$/;

/** Identifies an attempt, or the environment that hosts it. */
export function validId(id: string): boolean {
  return idPattern.test(id);
}

export function validateSpec(value: unknown): asserts value is Spec {
  if (!isSpec(value)) throw new Error('実行先の指定が不正です');
  const { instance, runtime } = value;
  if (instance !== undefined && (runtime === undefined || !instancePattern.test(instance))) {
    throw new Error('実行環境の実体 ID が不正です');
  }
  if ((runtime !== undefined && !validId(runtime)) || (value.remote === true && runtime === undefined)) {
    throw new Error('環境 ID が不正です');
  }
  if (!validId(value.id) || value.ttl_seconds < 5 || value.ttl_seconds > 7500) {
    throw new Error('試行IDまたは期限が不正です');
  }
  if (!imagePattern.test(value.image)) throw new Error('コンテナイメージ名が不正です');
}

/** The attempts of one task share an environment, which then owns the resources. */
export function owner(spec: Spec): string {
  return spec.runtime ?? spec.id;
}

/**
 * Names the container. Git only is internal to the publisher, and therefore not
 * part of a spec that a client can send.
 */
export function name(spec: Spec, gitOnly = false): string {
  return `${gitOnly ? 'sacty-v2-git' : 'sacty-v2'}-${owner(spec)}`;
}

/** Seconds until the environment ends on its own, even if nothing removes it. */
export function lifetime(spec: Spec, gitOnly = false): number {
  if (gitOnly) return 180;
  return spec.runtime === undefined ? spec.ttl_seconds : Math.min(86_400, spec.ttl_seconds * 10);
}

/** The result still has to be checked against the stage of the attempt. */
export function validateStatus(value: unknown, id: string): asserts value is Status {
  if (!isStatus(value)) throw new Error('実行先の応答の形式が不正です');
  const { phase, passed_checks: passed = 0 } = value;
  if (value.observed_reason !== undefined && phase !== 'missing' && phase !== 'lost') {
    throw new Error('実行先の終了記録が不正です');
  }
  if (passed !== 0 && (phase !== 'running' || passed < 1 || passed > 7)) {
    throw new Error('実行中の検証の進捗が不正です');
  }
  const { instance } = value;
  if (
    value.id !== id ||
    (phase === 'finished') !== (value.result !== undefined) ||
    (instance !== undefined && !instancePattern.test(instance))
  ) {
    throw new Error('実行先の応答が試行に一致しません');
  }
}
