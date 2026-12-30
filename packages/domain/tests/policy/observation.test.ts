import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Report, Reports, Signal } from '@sacty/contracts/policy';
import { maxEarlier } from '@sacty/contracts/policy';

import {
  bindObservation,
  completeReports,
  missingReports,
  observerLenses,
  readyForDecision,
  validateObservation,
} from '../../src/policy.js';

const version = 'v2';
const signal: Signal = {
  file: 'src/a.ts',
  line: 2,
  fact: '決済先は一社',
  impact: '追加できない',
  uncertainty: '',
};
const measured: Signal = { file: '', line: 0, fact: '入力と結果', impact: '以前と違う', uncertainty: '' };

function report(lens: Report['lens'], count: number, item = signal): Report {
  return bindObservation({ summary: '確認済み', signals: Array<Signal>(count).fill(item) }, lens, version);
}

function observed(): Reports {
  return Object.fromEntries(observerLenses().map((lens) => [lens, report(lens, 0)]));
}

test('an observation states facts and their impact', () => {
  validateObservation({ summary: '指摘なし', signals: [] });
  validateObservation({
    summary: '提案あり',
    signals: [signal, { ...signal, uncertainty: '予定は不明' }, signal],
  });
  for (const bad of [
    { summary: '不完全' },
    { summary: '', signals: [] },
    { summary: '結論を含む', signals: [], verdict: 'pass' },
    { summary: '多すぎる指摘', signals: Array(4).fill(signal) },
    { summary: '空の根拠', signals: [{}] },
    { summary: '場所がない', signals: [{ ...signal, line: 0 }] },
    { summary: '場所がない', signals: [measured] },
    { summary: '影響がない', signals: [{ ...signal, impact: '' }] },
  ]) {
    assert.throws(
      () => {
        validateObservation(bad);
      },
      Error,
      JSON.stringify(bad),
    );
  }
});

test('the controller numbers the signals', () => {
  assert.deepEqual(report('scope', 2), {
    lens: 'scope',
    digest: version,
    summary: '確認済み',
    signals: { 'scope-1': signal, 'scope-2': signal },
  });
});

test('every lens has to report on the same version', () => {
  assert.deepEqual(missingReports(undefined, version), ['acceptance', 'scope', 'maintenance']);
  assert.equal(completeReports(undefined, version), false);
  assert.equal(readyForDecision(undefined, version), false);
  assert.ok(completeReports(observed(), version));
  assert.ok(readyForDecision(observed(), version));
  assert.equal(readyForDecision(observed(), 'v3'), false);

  const valid = report('scope', 1);
  const invalid: (Report | undefined)[] = [
    undefined,
    { ...valid, digest: 'v1' },
    { ...valid, lens: 'maintenance' },
    { ...valid, summary: '' },
    { ...valid, signals: { other: signal } },
    { ...valid, signals: { 'scope-2': signal } },
    { ...valid, signals: { 'scope-1': { ...signal, fact: '' } } },
    report('scope', 4),
  ];
  for (const bad of invalid) {
    const reports = observed();
    if (bad === undefined) delete reports.scope;
    else reports.scope = bad;
    assert.deepEqual(missingReports(reports, version), ['scope'], JSON.stringify(bad));
    assert.equal(readyForDecision(reports, version), false);
  }
});

test('an empty version matches no report', () => {
  const reports = Object.fromEntries(
    Object.entries(observed()).map(([name, r]) => [name, { ...r, digest: '' }]),
  );
  assert.equal(readyForDecision(reports, ''), false);
});

test('a report of the controller is optional but never empty or unlimited', () => {
  for (const [lens, most, item] of [
    ['verification', 2, signal],
    ['comparison', 1, measured],
    ['earlier', maxEarlier, signal],
  ] as const) {
    for (let count = 0; count <= most + 1; count++) {
      const reports = { ...observed(), [lens]: report(lens, count, item) };
      assert.equal(readyForDecision(reports, version), count >= 1 && count <= most, `${lens} ${count}`);
      assert.equal(completeReports(reports, version), false);
    }
  }
  assert.equal(readyForDecision({ ...observed(), other: report('scope', 1) }, version), false);
});

test('a measurement does not claim a place in the source', () => {
  for (const changes of [{ file: 'src/a.ts' }, { line: 1 }, { uncertainty: '不明' }, { impact: '' }]) {
    const comparison = report('comparison', 1, { ...measured, ...changes });
    assert.equal(readyForDecision({ ...observed(), comparison }, version), false, JSON.stringify(changes));
  }
});
