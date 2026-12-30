import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ControllerReport,
  CorrectionBasis,
  counterexample,
  Lens,
  ResponseUse,
  Severity,
  Stage,
  Verdict,
} from '../src/policy.js';

// Workers and stored records use these values. The lists are spelled out so
// that a renamed value fails here instead of in a running task.
test('policy enumerations keep their wire values', () => {
  const cases: [Record<string, string>, string[]][] = [
    [Stage, ['choose', 'respond', 'plan', 'replan', 'implement', 'verify', 'review', 'observe', 'decide']],
    [Lens, ['acceptance', 'scope', 'maintenance']],
    [ControllerReport, ['verification', 'comparison', 'earlier']],
    [Verdict, ['pass', 'change', 'unsure', 'needs_check', 'pending']],
    [Severity, ['must', 'note']],
    [ResponseUse, ['fix', 'keep', 'dismiss', 'ask']],
    [CorrectionBasis, ['explicit', 'necessary', 'regression']],
  ];
  for (const [values, expected] of cases) assert.deepEqual(Object.values(values), expected);
});

// The part of a reference before the hyphen selects its report.
test('report names are distinct and contain no hyphen', () => {
  const names = [...Object.values(Lens), ...Object.values(ControllerReport), counterexample];
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.doesNotMatch(name, /-/);
});
