import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { TestSelection } from '@sacty/contracts/job';

import type { Coverage, Loss, Suite } from '../../src/verification/suites.js';
import { compareSuites, nodeTotals, suites, unlistedTests } from '../../src/verification/suites.js';
import { check, failure } from './support.js';

function reported(name: string, coverage: Coverage, count = 0, skipped = 0): Suite {
  return { command: [name], coverage, count, skipped, files: new Set() };
}

function listed(name: string, ...files: string[]): Suite {
  return { ...reported(name, 'listed', files.length), files: new Set(files) };
}

test('a loss belongs to the same command', () => {
  const s = listed('s', 'a');
  const none = reported('s', 'silent');
  const cases: [name: string, base: Suite[], now: Suite[], expected: string[], partial: boolean][] = [
    ['unchanged', [s], [s], [], false],
    ['added', [s], [listed('s', 'a', 'b')], [], false],
    ['equal count', [listed('s', 'a', 'c')], [listed('s', 'b', 'c')], ['1 [a] 0'], false],
    ['moved to a new suite', [s], [listed('s', 'b'), listed('new', 'a')], ['1 [a] 1'], false],
    ['covered twice', [s, listed('new', 'a')], [listed('s', 'b'), listed('new', 'a')], ['1 [a] 1'], false],
    ['second command', [s, listed('t', 'b', 'c')], [s, listed('t', 'b')], ['2 [c] 0'], false],
    ['all skipped', [s], [reported('s', 'listed', 0, 2)], ['1 [a] 0'], false],
    ['count only', [listed('s', 'a', 'b')], [reported('s', 'counted', 1)], ['1 [] 0'], true],
    ['same count without names', [s], [reported('s', 'counted', 1)], [], true],
    ['ambiguous now', [s], [reported('s', 'ambiguous')], [], true],
    ['silent before', [none], [s], [], true],
    ['silent', [none], [none], [], false],
    ['another command', [s, listed('t', 'b')], [listed('s'), listed('u', 'b')], [], false],
    ['command not run', [s, listed('t', 'b')], [listed('s', 'c')], [], false],
    ['no baseline', [], [s], [], false],
  ];
  for (const [name, base, now, expected, partial] of cases) {
    const result = compareSuites(base, now);
    const found = result.losses.map((loss) => `${loss.number} [${loss.missing.join()}] ${loss.elsewhere}`);
    assert.deepEqual([found, result.partial], [expected, partial], name);
    for (const { number, before, after } of result.losses) {
      assert.deepEqual([before, after], [base[number - 1], now[number - 1]], name);
    }
  }
});

test('a changed test is only unlisted if a command reported its tests', () => {
  const changed = ['z', 'a', 'b'];
  const none = reported('tsc', 'silent');
  const s = listed('s', 'a');
  const lost: Loss = { number: 1, before: s, after: s, missing: ['z'], elsewhere: 0 };
  const cases: [name: string, now: Suite[], losses: Loss[], missing: string[], partial: boolean][] = [
    ['no report', [none], [], [], false],
    ['keeps the order', [none, s], [], ['z', 'b'], false],
    ['any suite', [s, listed('t', 'b', 'z')], [], [], false],
    ['already lost', [s], [lost], ['b'], false],
    ['names unavailable', [s, reported('t', 'counted', 3)], [], ['z', 'b'], true],
    ['ambiguous', [reported('s', 'ambiguous')], [], changed, true],
  ];
  for (const [name, now, losses, missing, partial] of cases) {
    assert.deepEqual(unlistedTests(changed, now, losses), { missing, partial }, name);
  }
  assert.deepEqual(unlistedTests([], [s], []), { missing: [], partial: false });
});

test('the coverage follows from what the command reported', () => {
  const cases: [selection: TestSelection | undefined, coverage: Coverage][] = [
    [undefined, 'silent'],
    [{ count: 0 }, 'ambiguous'],
    [{ count: 3 }, 'counted'],
    [{ count: 0, skipped: 2 }, 'listed'],
    [{ count: 1, files: ['a.test.ts'] }, 'listed'],
  ];
  for (const [selection, coverage] of cases) {
    const [found] = suites([check('a', { test_selection: selection })]) ?? [];
    assert.equal(found.coverage, coverage, JSON.stringify(selection));
  }
});

test('a failed or damaged report says nothing about the others', () => {
  const unsorted: TestSelection = { count: 2, files: ['b', 'a'] };
  assert.equal(suites([check('a'), failure('b')]), undefined);
  assert.equal(suites([check('a'), check('b', { test_selection: unsorted })]), undefined);
});

test('an ambiguous summary of the Node.js test runner is not read', () => {
  const cases: [output: string, expected: ReturnType<typeof nodeTotals>][] = [
    ['# tests 0\n# skipped 0\n', { tests: 0, skipped: 0 }],
    ['ℹ tests 5\r\nℹ pass 3\r\nℹ skipped 2\r\n', { tests: 5, skipped: 2 }],
    ['some text tests 0', undefined],
    ['# tests 2\n', undefined],
    ['# skipped 0\n# tests 2\n', undefined],
    ['# tests 2\n# skipped 3', undefined],
    ['# tests 2\n# skipped 1\n# tests 0\n# skipped 0', undefined],
  ];
  for (const [output, expected] of cases) assert.deepEqual(nodeTotals(output), expected, output);
});
