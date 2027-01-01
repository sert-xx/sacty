import type { Automation } from '@sacty/contracts/automation';
import type { ReviewOperations } from '@sacty/contracts/reviews';
import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  Decisions,
  DevelopmentFlow,
  Engine,
  Guidance,
  Intake,
  PagePublishing,
  ProjectEditing,
  Records,
  Service,
} from '../src/service.js';

type Parts = [
  import('@sacty/contracts/audit').Auditing,
  import('@sacty/contracts/operations').ExternalOperations,
  import('@sacty/contracts/staffing').Staffing,
  import('@sacty/contracts/bundles').BundleOperations,
  Automation,
  ReviewOperations,
  Intake,
  DevelopmentFlow,
  Decisions,
  Records,
  Guidance,
  ProjectEditing,
  PagePublishing,
  Engine,
];

type Keys<Part> = Part extends unknown ? keyof Part : never;
type Missing = Exclude<keyof Service, Keys<Parts[number]>>;
type Repeated<List extends unknown[], Seen = never> = List extends [infer Head, ...infer Rest]
  ? (keyof Head & Seen) | Repeated<Rest, Seen | keyof Head>
  : never;
type Empty<T> = [T] extends [never] ? true : false;

// The type check rejects these values if a method is added to the service alone.
test('exactly one part implements each method of the service', () => {
  const complete: [Empty<Missing>, Empty<Repeated<Parts>>] = [true, true];
  assert.deepEqual(complete, [true, true]);
});
