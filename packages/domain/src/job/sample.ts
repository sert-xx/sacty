import { digest } from '@sacty/contracts/digest';
import type { Sample } from '@sacty/contracts/job';
import { InstructionMode, SampleStatus } from '@sacty/contracts/job';

import { canonicalObject } from '../policy.js';
import { validDigest } from './source.js';

/** Binds a measurement to its attempt, so that an earlier result is never reused for it. */
export function sampleKey(id: string, command: readonly string[], input: string): string {
  return digest([InstructionMode.measure, id, command, input]);
}

export function validSample({ key, status, value = '' }: Sample): boolean {
  if (!validDigest(key)) return false;
  if (status !== SampleStatus.ok) return value === '';
  return value !== '' && canonicalObject(value) === value;
}
