import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Inspection, Project } from '@sacty/contracts/config';

import {
  coversInspections,
  inspectionCommands,
  inspectionEvidence,
  inspectionReport,
  unfinishedInspection,
  unregisteredInspection,
  validateInspections,
} from '../../src/project.js';
import { check } from './support.js';

const inspection = (number: number, changes: Partial<Inspection> = {}): Inspection => ({
  check: number,
  title: '依存管理',
  scope: '開発依存の版',
  impact: '再現性を損なう',
  ...changes,
});
const project = (changes: Partial<Project> = {}): Project => ({
  path: '/repo',
  branch: 'main',
  checks: [['tool', 'private-flag'], ['test'], ['node', 'environment']],
  max_files: 0,
  max_lines: 0,
  inspections: [inspection(3, { title: '実行条件', scope: '実行環境の下限' }), inspection(1)],
  ...changes,
});
const executed = (first: number, second: number) => [
  check(['node', 'environment'], first),
  check(['tool', 'private-flag'], second),
];

test('an inspection refers to one existing check and explains it', () => {
  validateInspections(project());
  validateInspections(project({ inspections: undefined }));
  for (const number of [0, 4, 1.5, Number.NaN]) {
    assert.throws(() => validateInspections(project({ inspections: [inspection(number)] })), /番号/);
  }
  assert.throws(() => validateInspections(project({ inspections: [inspection(1), inspection(1)] })), /重複/);
  assert.throws(() => validateInspections(project({ source: 'notes' })), /番号/);
  for (const change of [{ title: '' }, { scope: ' ' }, { impact: 'あ'.repeat(241) }]) {
    assert.throws(() => validateInspections(project({ inspections: [inspection(1, change)] })), /影響/);
  }
});

test('an inspection runs its commands in the order of the report', () => {
  assert.deepEqual(inspectionCommands(project()), [
    ['node', 'environment'],
    ['tool', 'private-flag'],
  ]);
  assert.deepEqual(inspectionCommands(project({ inspections: undefined })), []);
  assert.throws(() => inspectionCommands(project({ inspections: [inspection(4)] })), /番号/);
});

test('the evidence of an inspection keeps its command and output private', () => {
  const selected = { ...check(['tool', 'private-flag'], 1), truncated: true, test_selection: { count: 1 } };
  assert.deepEqual(inspectionEvidence(project(), 0, selected), {
    command: ['点検 1　依存管理（コマンド非表示）'],
    exit: 1,
    output: '対象　開発依存の版\n条件を外れた場合　再現性を損なう\n終了コード 1',
    truncated: false,
    duration_ms: 5,
  });
  assert.equal(inspectionEvidence(project(), 1, check(['test'])), undefined);
  assert.equal(inspectionEvidence(project(), 1, check(['tool'])), undefined);
});

test('a repeated command of an inspection stays private at every position', () => {
  // For example a check for changed paths that runs the same command again.
  const repeated = inspectionEvidence(project(), 3, check(['tool', 'private-flag']));
  assert.deepEqual(repeated?.command, ['点検 4\u3000依存管理（コマンド非表示）']);
  assert.doesNotMatch(JSON.stringify(repeated), /private/);
});

test('the report separates a difference from a check that did not work', () => {
  const report = inspectionReport(project(), executed(1, 0));
  assert.equal(report.summary, '適合 1 件、違いあり 1 件、検査不能 0 件');
  assert.deepEqual(
    report.items.map(({ title, status, exit }) => [title, status, exit]),
    [
      ['実行条件', 'difference', 1],
      ['依存管理', 'pass', 0],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /private/);

  const broken = inspectionReport(project(), executed(2, 127));
  assert.equal(broken.summary, '適合 0 件、違いあり 0 件、検査不能 2 件');
  const unfinished = unfinishedInspection(project(), '検査が時間内に終わりませんでした。');
  assert.equal(unfinished.summary, broken.summary);
  assert.match(unfinished.limit, /^検査が時間内に終わりませんでした。 .*判定していません/);
  assert.ok(unfinished.items.every(({ exit }) => exit === undefined));
});

test('an outdated image is named in the report', () => {
  const checks = [['sacty-npm', 'lint']];
  const outdated = project({ checks, inspections: [inspection(1)] });
  const report = inspectionReport(outdated, [check(checks[0], 78)]);
  assert.equal(report.items[0].status, 'unknown');
  assert.match(report.limit, /イメージを作り直して/);
  assert.doesNotMatch(inspectionReport(outdated, [check(checks[0])]).limit, /イメージ/);
});

test('a report needs exactly the registered checks', () => {
  const [first, second] = executed(0, 0);
  assert.throws(() => inspectionReport(project(), [first]), /件数/);
  assert.throws(() => inspectionReport(project(), [first, first]), /一致しません/);
  assert.throws(() => inspectionReport(project(), [second, first]), /一致しません/);
  assert.throws(() => inspectionReport(project(), [first, { ...second, exit: 256 }]), /一致しません/);
  const none = project({ inspections: [] });
  assert.throws(() => inspectionReport(none, []), /登録されていません/);
  assert.throws(() => unfinishedInspection(none, '中断しました。'), /登録されていません/);
  assert.match(unregisteredInspection().summary, /未実施/);
});

test('a later project has to keep the inspected rules', () => {
  const rules = inspectionReport(project(), executed(1, 0)).items.map(({ rule }) => rule);
  const extended = project({
    source: 'local',
    checks: [['new'], ...project().checks],
    inspections: [inspection(1), inspection(2), inspection(4, { title: '別名', scope: '実行環境の下限' })],
  });
  assert.equal(coversInspections(extended, rules), true);
  assert.equal(coversInspections(project({ inspections: undefined }), []), true);
  const changes: Partial<Project>[] = [
    { inspections: undefined },
    { inspections: [inspection(1)] },
    { checks: [['tool'], ['test'], ['node', 'environment']] },
    { branch: 'release' },
    { source_paths: ['src'] },
    { inspections: [inspection(3, { scope: '別の対象' }), inspection(1)] },
  ];
  for (const change of changes) {
    assert.equal(coversInspections(project(change), rules), false, JSON.stringify(change));
  }
});
