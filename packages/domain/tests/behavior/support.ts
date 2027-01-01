import type { Sample, SampleStatus } from '@sacty/contracts/job';
import type { BehaviorRun } from '@sacty/contracts/task';

const key = 'a'.repeat(64);

export function ok(value: string): Sample {
  return { key, status: 'ok', value };
}

export function failed(status: Exclude<SampleStatus, 'ok'>): Sample {
  return { key, status };
}

export function runWith(fields: Partial<BehaviorRun>): BehaviorRun {
  return { candidate_id: 'c1', digest: 'd1', scope: 'scope', binding: 'binding', image: 'image', ...fields };
}

/** A finished run in which the two versions gave these JSON texts. */
export function measured(before: string, after: string, fields: Partial<BehaviorRun> = {}): BehaviorRun {
  return runWith({
    probe_id: 'probe',
    summary: '残数を超える出庫',
    input: '{"qty":2}',
    before: ok(before),
    after: ok(after),
    status: before === after ? 'same' : 'different',
    ...fields,
  });
}
