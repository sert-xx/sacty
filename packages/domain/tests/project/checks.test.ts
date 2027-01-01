import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Environment } from '@sacty/contracts/config';
import type { PinnedProject } from '@sacty/contracts/task';

import { candidateChecks, changeChecks, coversPlan, extendChecks } from '../../src/project.js';
import { accepted, candidate, check } from './support.js';

const environment: Environment = {
  image: 'web:stable',
  checks_on_change: [
    { paths: ['src/ui', 'index.html'], command: ['ui'] },
    { paths: ['src'], command: ['unit'] },
  ],
};

test('changed paths select checks on a path boundary', () => {
  const cases: [string[], string[], number[] | undefined][] = [
    [[], ['types'], undefined],
    [['src2/ui/a.js', 'index.html.old'], ['types'], undefined],
    [['src/ui-x/a.js'], ['types', 'unit'], [0, -2]],
    [['index.html'], ['types', 'ui'], [0, -1]],
    [
      ['index.html', 'src/ui/a.js', 'src/ui/b.js'],
      ['types', 'ui', 'unit'],
      [0, -1, -2],
    ],
  ];
  for (const [paths, names, order] of cases) {
    const plan = candidateChecks(environment, [['types']], paths);
    assert.deepEqual(
      plan.checks,
      names.map((name) => [name]),
      paths.join(),
    );
    assert.deepEqual(plan.order, order, paths.join());
  }
  assert.deepEqual(candidateChecks({}, [['types']], ['src/a.js']), { checks: [['types']] });
});

test('the plan follows the current version and excludes the base', () => {
  const { task, pinned } = accepted();
  pinned.environment = environment;
  assert.deepEqual(changeChecks(task, pinned), { checks: pinned.project.checks });

  const changed = { ...task, candidate: candidate('src/a.ts') };
  assert.deepEqual(changeChecks(changed, pinned), {
    checks: [...pinned.project.checks, ['unit']],
    order: [0, 1, -2],
  });
  assert.deepEqual(changeChecks(changed, { ...pinned, environment: undefined }), {
    checks: pinned.project.checks,
  });

  pinned.project.inspections = [{ check: 2, title: '書式', scope: '全体', impact: '読みにくい' }];
  assert.deepEqual(changeChecks({ ...task, inspecting: true }, pinned), { checks: [['lint']] });
});

test('a record covers the plan only with every command in its place', () => {
  const { task, pinned } = accepted();
  pinned.environment = environment;
  pinned.project.inspections = [{ check: 2, title: '書式', scope: '全体', impact: '読みにくい' }];
  task.candidate = candidate('src/a.ts');
  const recorded = [check(['node', '--test']), check(['点検 2　書式（コマンド非表示）']), check(['unit'])];
  assert.equal(coversPlan({ ...task, checks: recorded }, pinned), true);
  assert.equal(coversPlan(task, pinned), false);
  assert.equal(coversPlan({ ...task, checks: recorded.slice(0, 2) }, pinned), false);
  assert.equal(coversPlan({ ...task, checks: [...recorded, check(['ui'])] }, pinned), false);
  assert.equal(coversPlan({ ...task, checks: recorded.toReversed() }, pinned), false);
  // The original command must never have been recorded for an inspection.
  assert.equal(coversPlan({ ...task, checks: recorded.with(1, check(['lint'])) }, pinned), false);
});

test('an operator can only append checks for the same version', () => {
  const { project } = accepted().pinned;
  const extra = ['node', 'extra.mjs'];
  const checks = [...project.checks, extra];
  const current: PinnedProject = { ...project, checks, carry_corrections: true };
  // Whether corrections are carried was decided at intake.
  assert.deepEqual(extendChecks(project, current), { ...project, checks });

  const rejected: [PinnedProject, RegExp][] = [
    [project, /末尾/],
    [{ ...project, checks: [extra, ...project.checks] }, /末尾/],
    [{ ...project, checks: [project.checks[0], extra, ['other']] }, /末尾/],
    [{ ...current, checks: [...project.checks, project.checks[0]] }, /同じ検証/],
    [{ ...current, checks: [...project.checks, extra, extra] }, /同じ検証/],
    [{ ...current, checks: [...project.checks, []] }, /検証コマンド/],
    [{ ...current, allowed_paths: ['src', 'docs'] }, /対象変更/],
    [{ ...current, branch: 'release' }, /対象変更/],
  ];
  for (const [changed, message] of rejected) {
    assert.throws(() => extendChecks(project, changed), message);
  }
  const many = Array.from({ length: 9 }, (_, index) => [`check-${index}`]);
  const full = { ...project, checks: many.slice(0, 8) };
  assert.throws(() => extendChecks(full, { ...project, checks: many }), /8件/);
});

test('added checks have to fit in next to every conditional check', () => {
  const { project } = accepted().pinned;
  const extend = (...added: string[][]) =>
    extendChecks(project, { ...project, checks: [...project.checks, ...added] }, environment);
  const four = Array.from({ length: 4 }, (_, index) => [`check-${index}`]);
  assert.equal(extend(...four).checks.length, 6);
  // Both conditional checks count, whichever paths the current version has.
  assert.throws(() => extend(...four, ['check-4']), /checks_on_change も含めて8件/);
  assert.throws(() => extend(['unit']), /同じ検証.*checks_on_change/);
});
