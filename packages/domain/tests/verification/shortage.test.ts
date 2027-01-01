import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Check, ToolNeed } from '@sacty/contracts/job';
import type { Pinned, Preparation, Task, Verification } from '@sacty/contracts/task';

import {
  conflictsOnBase,
  doubtOnBase,
  missingPrograms,
  type PlaceConflict,
  unaffectedFailures,
  versionDoubts,
} from '../../src/verification.js';
import { candidate, check, failure, newTask, verify } from './support.js';

const missing = (name: string): Check => check(name, { exit: 127, output: 'not found' });

/** An environment whose base has these results. */
function checkedBase(...checks: Check[]): Preparation {
  return {
    name: 'web',
    image: 'worker',
    reason: '依頼時の指定',
    survey: { commit: 'b0', files: 1, bytes: 1, tests: 0 },
    baseline: { owner: 'task', key: 'key', checks, passed: checks.every(({ exit }) => exit === 0) },
  };
}

/** Judges the checks of the next version in the setup of the earlier ones. */
function judge(
  task: Task,
  checks: Check[],
  order?: number[],
  setup: Partial<Verification> = {},
  rule = missingPrograms,
): number[] {
  const run = verify(task, 'now', checks, order).verifications?.at(-1);
  assert.ok(run);
  return rule(task, { ...run, ...setup }, checks);
}

function unaffected(task: Task, checks: Check[], order?: number[], setup?: Partial<Verification>): number[] {
  return judge(task, checks, order, setup, unaffectedFailures);
}

/** A test module that cannot be loaded. The runner returns the same exit code as for a defect. */
const unloaded = (time: string, tests = '1 test'): string =>
  `ERROR: test_stock\nModuleNotFoundError: No module named 'yaml'\n\nRan ${tests} in ${time}\n\nFAILED (errors=1)`;

/** An environment with the open questions and the needs of its survey, and what the operator has listed. */
function surveyed(
  unknown?: Record<string, string[]>,
  tools?: Record<string, string>,
  needs?: ToolNeed[],
): [Pick<Task, 'environment'>, Pick<Pinned, 'environment' | 'project'>] {
  const preparation = checkedBase();
  const checks = ['a', 'b'].map((name) => check(name).command);
  const project = { path: '/repo', branch: 'main', checks, max_files: 0, max_lines: 0 };
  return [
    { environment: { ...preparation, survey: { ...preparation.survey, unknown, needs } } },
    { environment: { image: 'worker', tools }, project },
  ];
}

test('a program that the base cannot find is in doubt whatever the operator has listed', () => {
  const checks = [check('a'), missing('b')];
  const doubt = { number: 2, exit: 127, missing: true, conflicts: [] };
  assert.deepEqual(doubtOnBase(...surveyed(), checks), { ...doubt, unconfirmed: [] });
  const listed = surveyed({ web: ['make（検証 2）'] }, { node: '24' });
  assert.deepEqual(doubtOnBase(...listed, checks), { ...doubt, unconfirmed: [] });
  const unlisted = surveyed({ web: ['make（検証 2）'] });
  assert.deepEqual(doubtOnBase(...unlisted, checks), { ...doubt, unconfirmed: ['make（検証 2）'] });
});

test('another failure on the base is only in doubt if a need is unconfirmed for want of a list', () => {
  const unknown = { web: ['playwright（検証 2）'], other: ['go（go.mod）'] };
  const checks = [check('a'), failure('b')];
  const expected = { number: 2, exit: 1, missing: false, unconfirmed: unknown.web, conflicts: [] };
  assert.deepEqual(doubtOnBase(...surveyed(unknown), checks), expected);

  const cases: [name: string, setup: ReturnType<typeof surveyed>, checks: Check[]][] = [
    ['passed', surveyed(unknown), [check('a'), check('b')]],
    ['nothing ran', surveyed(unknown), []],
    // Without a named need there is nothing that a person could look up.
    ['no survey of the tools', surveyed(), checks],
    ['no open need', surveyed({}), checks],
    ['only another environment', surveyed({ other: unknown.other }), checks],
    ['listed', surveyed(unknown, { playwright: '' }), checks],
    ['listed as empty', surveyed(unknown, {}), checks],
  ];
  for (const [name, setup, results] of cases) {
    assert.equal(doubtOnBase(...setup, results), undefined, name);
  }
  const [task, { project }] = surveyed(unknown);
  assert.equal(doubtOnBase({}, { project }, checks), undefined);
  assert.equal(doubtOnBase(task, { project }, checks), undefined);
});

test('an inspection that finds a difference on the base casts no doubt on the environment', () => {
  const [task, pinned] = surveyed({ web: ['node（package.json）'] });
  const inspections = [{ check: 2, title: '書式', scope: 'すべての文書', impact: '読みにくくなります' }];
  const inspecting = { ...pinned, project: { ...pinned.project, inspections } };
  const outcome = (exit: number): boolean =>
    doubtOnBase(task, inspecting, [check('a'), check('b', { exit })]) !== undefined;
  assert.deepEqual([outcome(1), outcome(2), outcome(127)], [false, true, true]);
});

/** One place needs Go, which the listed tools leave out. */
const ledger: ToolNeed = { tool: 'go', version: '>=1.24', source: 'ledger/go.mod' };
const listedTools = { make: '4.4.1', node: '22.14.0' };
const absent = 'go >=1.24（ledger/go.mod）';
const makeLog = 'go -C ledger vet ./...\nmake: go: No such file or directory\nmake: *** [verify] Error 127';

function failed(command: string[], output: string, exit = 2): Check[] {
  return [check('a', { command, exit, output })];
}

test('a known conflict is only a hint, whatever the check shows', () => {
  const setup = surveyed(undefined, listedTools, [ledger]);
  const hints: [name: string, checks: Check[]][] = [
    ['the place and the tool', failed(['make', '-C', 'ledger'], makeLog)],
    ['no output', failed(['make', 'verify'], '')],
    ['a defect in another place', failed(['make', 'verify'], 'node desk/check.mjs\nAssertionError')],
    ['a package script', failed(['npm', 'test'], makeLog)],
    ['a command that uses the tool', failed(['go', 'vet', './...'], '')],
  ];
  for (const [name, checks] of hints) {
    assert.equal(doubtOnBase(...setup, checks), undefined, name);
    assert.deepEqual(conflictsOnBase(...setup, checks), [absent], name);
  }
  // A program that was not found is a reason by itself, and the conflict helps to choose another environment.
  const lost = { number: 1, exit: 127, missing: true, unconfirmed: [], conflicts: [absent] };
  assert.deepEqual(doubtOnBase(...setup, failed(['sh', 'verify.sh'], '', 127)), lost);
});

test('a failure without a known conflict gives no hint', () => {
  const checks = failed(['make', 'verify'], makeLog);
  const cases: [name: string, setup: ReturnType<typeof surveyed>, checks: Check[]][] = [
    ['suitable', surveyed(undefined, { ...listedTools, go: '1.24.1' }, [ledger]), checks],
    ['no version', surveyed(undefined, listedTools, [{ tool: 'go', source: 'ledger/go.mod' }]), checks],
    ['no list', surveyed(undefined, undefined, [ledger]), checks],
    ['older survey', surveyed(undefined, listedTools), checks],
    ['CI', surveyed(undefined, listedTools, [{ ...ledger, source: '.github/workflows/go.yml' }]), checks],
    [
      'browser',
      surveyed(undefined, listedTools, [{ ...ledger, tool: 'playwright', source: 'ledger/package.json' }]),
      checks,
    ],
    ['another tool', surveyed(undefined, listedTools, [ledger]), failed(['node', '--test'], makeLog, 1)],
    ['passed', surveyed(undefined, listedTools, [ledger]), failed(['make', 'verify'], makeLog, 0)],
  ];
  for (const [name, setup, results] of cases) {
    assert.deepEqual(conflictsOnBase(...setup, results), [], name);
  }
  // An inspection that reports a difference has worked, whatever it names.
  const [task, pinned] = surveyed(undefined, listedTools, [ledger]);
  const inspections = [{ check: 1, title: '書式', scope: 'すべての文書', impact: '読みにくくなります' }];
  const inspecting = {
    ...pinned,
    project: { ...pinned.project, checks: [['make', 'verify']], inspections },
  };
  const hints = (exit: number): string[] =>
    conflictsOnBase(task, inspecting, failed(['make', 'verify'], makeLog, exit));
  assert.deepEqual([hints(1), hints(2)], [[], [absent]]);
});

test('a base that has passed the same command rules out the image', () => {
  const after = [check('a'), missing('b')];
  const cases: [name: string, environment: Preparation | undefined, expected: number[]][] = [
    ['passed', checkedBase(check('a'), check('b')), []],
    ['no baseline', undefined, [2]],
    ['missing before', checkedBase(check('a'), missing('b')), [2]],
    // The run ended first, or another program of the command failed. Neither shows this one.
    ['not reached', checkedBase(failure('a')), [2]],
    ['failed before', checkedBase(check('a'), failure('b')), [2]],
    ['another command', checkedBase(check('a'), check('c')), [2]],
  ];
  for (const [name, environment, expected] of cases) {
    assert.deepEqual(judge(newTask({ environment }), after), expected, name);
  }
});

test('every other failure is left to its author', () => {
  assert.deepEqual(judge(newTask(), [failure('a'), missing('b'), failure('c'), missing('d')]), [2, 4]);
  assert.deepEqual(judge(newTask(), [check('a', { exit: 126 })]), []);
  assert.deepEqual(judge(newTask(), [check('a')]), []);
});

test('an earlier version that has passed the same command rules out the image', () => {
  const environment = checkedBase(check('a'));
  const start = newTask({ environment });
  const passed = verify(start, 'v1', [check('a'), check('x')], [0, -1]);
  const now = [check('a'), missing('x')];
  assert.deepEqual(judge(passed, now, [0, -1]), []);
  // The base never runs a conditional check, whatever position it has.
  assert.deepEqual(judge(start, now, [0, -1]), [2]);
  // Another rule is another command.
  assert.deepEqual(judge(passed, now, [0, -2]), [2]);
  assert.deepEqual(judge(verify(start, 'v1', [failure('a')], [0, -1]), now, [0, -1]), [2]);
  assert.deepEqual(judge(verify(start, 'v1', now, [0, -1]), now, [0, -1]), [2]);
  for (const setup of [{ image: 'other' }, { pin_digest: 'other' }]) {
    assert.deepEqual(judge(passed, now, [0, -1], setup), [2]);
  }
});

test('only the failure that the base has already shown is unaffected', () => {
  const onBase = (...checks: Check[]): Task => newTask({ environment: checkedBase(...checks) });
  const before = failure('b', unloaded('0.000s'));
  const start = onBase(check('a'), before);
  const now = [check('a'), failure('b', unloaded('0.013s'))];
  assert.deepEqual(unaffected(start, now), [2]);

  const cases: [name: string, task: Task, last: Check][] = [
    ['another failure', start, failure('b', 'AssertionError: 3 != 5\n\nRan 1 test in 0.000s')],
    ['more tests', start, failure('b', unloaded('0.000s', '2 tests'))],
    ['another exit code', start, { ...before, exit: 2 }],
    ['clipped log', start, { ...before, truncated: true }],
    ['repaired', start, check('b')],
    ['no output', onBase(check('a'), failure('b', '')), failure('b', '')],
    ['passed on the base', onBase(check('a'), check('b')), before],
    ['not reached', onBase(failure('a')), before],
    ['another command', onBase(check('a'), failure('c', before.output)), before],
    ['no baseline', newTask(), before],
  ];
  for (const [name, task, last] of cases) {
    assert.deepEqual(unaffected(task, [check('a'), last]), [], name);
  }
  // The base never runs a conditional check, whatever position it has.
  assert.deepEqual(unaffected(start, now, [0, -1]), []);
});

test('a failure that a version has already overcome is the fault of the change', () => {
  const start = newTask({ environment: checkedBase(check('a'), failure('b', unloaded('0.000s'))) });
  const now = [check('a'), failure('b', unloaded('0.013s'))];
  const passed = verify(start, 'v1', [check('a'), check('b')]);
  assert.deepEqual(unaffected(passed, now), []);
  assert.deepEqual(unaffected(passed, now, undefined, { image: 'other' }), [2]);
  assert.deepEqual(unaffected(verify(start, 'v1', now), now), [2]);
});

test('a version only explains the failure of a conditional check that uses it for unsuited files', () => {
  const rules = [
    { paths: ['apps/a'], command: ['npm', '--prefix', 'apps/a', 'test'] },
    { paths: ['apps'], command: ['node', '--test', 'apps'] },
    { paths: ['apps/a'], command: ['make', 'test'] },
  ];
  const paths = ['apps/a/page.js', 'apps/b/page.js'];
  const conflict: PlaceConflict = {
    tool: 'node',
    paths: ['apps/a/page.js'],
    conflict: 'node <21',
    edited: false,
  };
  const other: PlaceConflict = { ...conflict, tool: 'python', conflict: 'python >=3.13' };
  const doubts = (
    task: Task,
    checks: Check[],
    order: number[],
    conflicts: PlaceConflict[] = [conflict],
  ): PlaceConflict[] => {
    const changed = { ...task, candidate: candidate('now', { paths }) };
    const run = verify(changed, 'now', checks, order).verifications?.at(-1);
    assert.ok(run);
    return versionDoubts(
      changed,
      { environment: { image: 'worker', checks_on_change: rules } },
      run,
      checks,
      conflicts,
    );
  };
  const start = newTask();
  const now = [check('a'), failure('x')];
  // What the command does not use, or what lies elsewhere, is no part of the explanation.
  const elsewhere = { ...conflict, paths: ['apps/b/page.js'] };
  assert.deepEqual(doubts(start, now, [0, -1], [other, conflict, elsewhere]), [conflict]);

  const cases: [name: string, conflicts: PlaceConflict[]][] = [
    ['passed', doubts(start, [check('a'), check('x')], [0, -1])],
    ['a check that always runs', doubts(start, [failure('a')], [0, -1])],
    ['also for files that suit', doubts(start, [check('a'), failure('y')], [0, -2])],
    ['next to another failure', doubts(start, [failure('a'), failure('x')], [0, -1])],
    ['no conflict', doubts(start, now, [0, -1], [])],
    ['another tool', doubts(start, now, [0, -1], [other])],
    ['tools unknown', doubts(start, now, [0, -3])],
    ['changed definition', doubts(start, now, [0, -1], [{ ...conflict, edited: true }])],
    ['passed before', doubts(verify(start, 'v1', [check('a'), check('x')], [0, -1]), now, [0, -1])],
  ];
  for (const [name, conflicts] of cases) assert.deepEqual(conflicts, [], name);
});

/** Whether a failure with the second output counts as the one that the base had with the first. */
function compareOutputs(cases: [before: string, after: string, equal: boolean][]): void {
  for (const [before, after, equal] of cases) {
    const task = newTask({ environment: checkedBase(failure('a', before)) });
    assert.deepEqual(unaffected(task, [failure('a', after)]), equal ? [1] : [], after);
  }
}

test('two runs of one failure differ in their times only', () => {
  compareOutputs([
    ['✖ 一覧 (12.5ms)', '✖ 一覧 (0.9ms)', true],
    ['✘ stock.spec.ts:3:1 › 一覧 (5ms)', '✘ stock.spec.ts:3:1 › 一覧 (12ms)', true],
    ['ℹ fail 1\nℹ duration_ms 53.1', 'ℹ fail 1\nℹ duration_ms 61', true],
    ['Start at  10:02:03\nDuration  1.20s', 'Start at  10:05:41\nDuration  980ms', true],
    [
      'Total time:  0.512 s\nFinished at: 2026-01-02T10:02:03Z',
      'Total time:  01:02 min\nFinished at: 2026-01-03T10:05:41+09:00',
      true,
    ],
    ['want 3, got 5', 'want 3, got 4', false],
    ['stock.py:12: error', 'stock.py:14: error', false],
    // A date in the result is what the test is about.
    ['Received: 2026-01-02T10:02:03Z', 'Received: 2026-01-03T10:02:03Z', false],
  ]);
});

test('the directory of a run is no difference, but everything else about a path is', () => {
  const before = '/tmp/sacty-aB3dE6/source/pom.xml has 1 error';
  compareOutputs([
    [before, '/tmp/sacty-Zy9xW8/source/pom.xml has 1 error', true],
    [
      '/tmp/sacty-aB3dE6/source/a /tmp/sacty-aB3dE6/home/b',
      '/tmp/sacty-Zy9xW8/source/a /tmp/sacty-Zy9xW8/home/b',
      true,
    ],
    [before, '/tmp/sacty-Zy9xW8/source/pom.xml has 2 errors', false],
    [before, '/tmp/sacty-Zy9xW8/source/web/pom.xml has 1 error', false],
    [before, '/tmp/sacty-Zy9xW8/home/pom.xml has 1 error', false],
    // Only the name of the run itself is left out.
    ['/tmp/other-aB3dE6/source/a', '/tmp/other-Zy9xW8/source/a', false],
    [`${before}\n/tmp/sacty-111111/source/a`, `${before}\n/tmp/sacty-222222/source/a`, false],
  ]);
});
