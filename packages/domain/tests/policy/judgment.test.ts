import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  Correction,
  Judgment,
  Report,
  Reports,
  Response,
  ResponseUse,
  Signal,
  Verdict,
} from '@sacty/contracts/policy';

import {
  bindObservation,
  fixesMeasurement,
  observerLenses,
  repairText,
  validateHandoff,
  validateJudgment,
} from '../../src/policy.js';

const version = 'v2';
const signal: Signal = { file: 'src/a.ts', line: 2, fact: '事実', impact: '影響', uncertainty: '' };
const measured: Signal = { file: '', line: 0, fact: '入力と結果', impact: '以前と違う', uncertainty: '' };

/** Every lens reports, and the named ones have the given signals. */
function reportsWith(signals: Partial<Record<Report['lens'], Signal[]>>): Reports {
  const reports: Reports = {};
  for (const lens of observerLenses())
    reports[lens] = bindObservation({ summary: '確認', signals: [] }, lens, version);
  for (const lens of [...observerLenses(), 'verification', 'comparison', 'earlier'] as const) {
    const items = signals[lens];
    if (items) reports[lens] = bindObservation({ summary: '確認', signals: items }, lens, version);
  }
  return reports;
}

const respond = (ref: string, use: ResponseUse, reason = '根拠'): Response => ({ ref, use, reason });
const judge = (verdict: Verdict, ...responses: Response[]): Judgment => ({
  verdict,
  action: '次の行動',
  responses,
});
const correction: Correction = {
  refs: ['scope-1', 'maintenance-1'],
  basis: 'explicit',
  source: '利用者だけ',
  example: '別の利用者にも表示される',
  expected: '現在の利用者だけに表示する',
};

function accept(value: unknown, reports: Reports): void {
  assert.doesNotThrow(() => {
    validateJudgment(value, reports, version);
  });
}

function reject(value: unknown, reports: Reports | undefined, reason: RegExp): void {
  assert.throws(
    () => {
      validateJudgment(value, reports, version);
    },
    reason,
    JSON.stringify(value),
  );
}

test('silence of the observers does not decide the verdict', () => {
  for (const verdict of ['pass', 'change', 'unsure', 'needs_check'] as const)
    accept(judge(verdict), reportsWith({}));
  reject(judge('pass', respond('scope-1', 'dismiss')), reportsWith({}), /空配列/);
});

test('a judgment needs all reports of the same version', () => {
  const partial = reportsWith({});
  delete partial.scope;
  for (const reports of [undefined, {}, partial]) reject(judge('pass'), reports, /すべて必要/);
  assert.throws(() => {
    validateJudgment(judge('pass'), reportsWith({}), 'v3');
  }, /すべて必要/);
});

test('every signal gets exactly one answer', () => {
  const reports = reportsWith({ scope: [signal], maintenance: [signal] });
  const scope = respond('scope-1', 'dismiss');
  const maintenance = respond('maintenance-1', 'dismiss');
  accept(judge('pass', maintenance, scope), reports);
  reject(judge('pass', scope), reports, /^Error: maintenance-1 の採否がありません/);
  reject(judge('pass', scope, scope), reports, /scope-1 の採否が重複/);
  reject(judge('pass', scope, respond('maintenance-1', 'dismiss', '')), reports, /maintenance-1 の採否の理由/);
  reject(judge('pass', scope, respond('maintenance-1', 'fix')), reports, /合格にはできません/);
  reject(judge('needs_check', scope, respond('maintenance-1', 'fix')), reports, /change にしてください/);
  reject(judge('change', scope, respond('maintenance-1', 'ask')), reports, /unsure/);
  accept(judge('change', scope, respond('maintenance-1', 'fix')), reports);
  accept(judge('unsure', scope, respond('maintenance-1', 'ask')), reports);
  accept(judge('needs_check', scope, respond('maintenance-1', 'ask')), reports);
});

test('an unknown reference is never repeated', () => {
  const reports = reportsWith({ scope: [signal], maintenance: [signal] });
  for (const ref of ['untrusted-text', 'constructor', '__proto__', 'scope-9']) {
    assert.throws(
      () => {
        validateJudgment(judge('pass', respond(ref, 'dismiss')), reports, version);
      },
      (error) =>
        error instanceof Error &&
        !error.message.includes(ref) &&
        error.message.includes('maintenance-1、scope-1'),
    );
  }
});

test('only an earlier problem can be kept', () => {
  const reports = reportsWith({ scope: [signal], earlier: [signal, signal] });
  const answer = (verdict: Verdict, ...uses: string[]): unknown => ({
    ...judge(verdict),
    responses: ['scope-1', 'earlier-1', 'earlier-2'].map((ref, i) => ({ ref, use: uses[i], reason: '根拠' })),
  });
  for (const verdict of ['pass', 'change', 'unsure', 'needs_check'] as const) {
    accept(answer(verdict, 'dismiss', 'keep', 'dismiss'), reports);
  }
  reject(answer('pass', 'dismiss', 'keep', 'fix'), reports, /earlier-2 の修正を残して/);
  reject(answer('pass', 'dismiss', 'keep', 'ask'), reports, /earlier-2 に人の判断/);
  reject(answer('pass', 'keep', 'keep', 'keep'), reports, /scope-1 の採否を fix、dismiss、ask から/);
  reject(
    answer('pass', 'dismiss', 'other', 'keep'),
    reports,
    /earlier-1 の採否を fix、keep、dismiss、ask から/,
  );
});

test('a judgment must have exactly the agreed form', () => {
  const reports = reportsWith({});
  for (const bad of [
    null,
    [],
    { verdict: 'pass', action: '合格' },
    { ...judge('pass'), responses: null },
    { ...judge('pass'), action: '' },
    { ...judge('pass'), action: '長'.repeat(481) },
    { ...judge('pass'), approved: true },
    { ...judge('pass'), verdict: 'approved' },
    { ...judge('change'), corrections: [{}] },
    judge('pending'),
  ]) {
    reject(bad, reports, /結論、理由/);
  }
  accept({ ...judge('pass'), corrections: [] }, reports);
  reject({ ...judge('pass'), corrections: [correction] }, reports, /change 以外/);
});

test('the origin of a repair needs a measured operation', () => {
  const measurement = reportsWith({ comparison: [measured] });
  const fix = judge('change', respond('comparison-1', 'fix'));
  const dismiss = judge('pass', respond('comparison-1', 'dismiss'));
  for (const extra of [{ repair_from: 'current' }, { reconsider: '原文' }, { watch: ['total'] }]) {
    reject({ ...judge('change'), ...extra }, reportsWith({}), /比較記録のない/);
  }
  // A reply always contains these fields, even when they do not apply.
  accept({ ...judge('change'), reconsider: '', watch: [] }, reportsWith({}));

  for (const base of ['current', 'original', 'previous']) accept({ ...fix, repair_from: base }, measurement);
  accept({ ...dismiss, repair_from: 'current', reconsider: '原文' }, measurement);
  reject({ ...dismiss, repair_from: 'original' }, measurement, /組み直せる/);
  reject({ ...fix, repair_from: 'latest' }, measurement, /起点を選んで/);
  reject({ ...dismiss, reconsider: '改\n行' }, measurement, /240文字以内の原文/);
  accept({ ...fix, watch: ['total'] }, measurement);
  reject({ ...dismiss, watch: ['total'] }, measurement, /watch/);
});

test('only an adopted measurement is fixed', () => {
  const others = respond('scope-2', 'dismiss');
  assert.ok(fixesMeasurement(judge('change', others, respond('comparison-1', 'fix'))));
  assert.equal(fixesMeasurement(judge('change', others, respond('comparison-1', 'dismiss'))), false);
  assert.equal(fixesMeasurement(judge('change', others, respond('scope-1', 'fix'))), false);
  assert.equal(fixesMeasurement(judge('unsure', others, respond('comparison-1', 'fix'))), false);
});

test('a repair is authorized by corrections that cover every fix once', () => {
  const citable = (quote: string): boolean => quote === correction.source;
  const judgment = judge(
    'change',
    respond('scope-1', 'fix'),
    respond('maintenance-1', 'fix'),
    respond('acceptance-1', 'dismiss', '将来案'),
  );
  const handOver = (...corrections: unknown[]): void => {
    validateHandoff({ ...judgment, corrections: corrections as Correction[] }, citable);
  };
  validateHandoff(judge('pass'), citable);
  // A stored judgment without corrections stays readable, but starts no repair.
  assert.throws(() => {
    validateHandoff(judgment, citable);
  }, /corrections が必要/);

  const independent = { ...correction, refs: [], basis: 'regression', source: '日付順だった' };
  handOver(correction, independent);
  for (const [changes, reason] of [
    [{ refs: null }, /refs 配列/],
    [{ refs: ['scope-1'] }, /maintenance-1 がありません/],
    [{ refs: [...correction.refs, 'scope-1'] }, /各1回/],
    [{ refs: [...correction.refs, 'acceptance-1'] }, /各1回/],
    [{ refs: [...correction.refs, 'absent-1'] }, /各1回/],
    [{ source: '人が決めていないこと' }, /原文/],
    [{ basis: 'necessary', source: '人が決めていないこと' }, /原文/],
    [{ basis: 'proposal' }, /修正根拠/],
    [{ example: ' ' }, /1〜240文字/],
    [{ expected: '改行\n混入' }, /1〜240文字/],
    [{ expected: '数'.repeat(241) }, /1〜240文字/],
  ] as const) {
    assert.throws(
      () => {
        handOver({ ...correction, ...changes });
      },
      reason,
      JSON.stringify(changes),
    );
  }
});

test('the text of a repair contains only what was authorized', () => {
  const judgment: Judgment = {
    ...judge('change', respond('acceptance-1', 'dismiss', '将来案')),
    action: '将来案は保留',
    corrections: [
      correction,
      { refs: [], basis: 'regression', source: '日付順だった', example: '未整列', expected: '日付順に戻す' },
    ],
  };
  const reports = reportsWith({ scope: [signal], maintenance: [{ ...signal, line: 9 }] });
  assert.equal(
    repairText({ judgment, reports }),
    [
      '修正 1（scope-1、maintenance-1） src/a.ts:2 src/a.ts:9',
      '明示された条件　利用者だけ',
      '問題例　別の利用者にも表示される',
      '必要な結果　現在の利用者だけに表示する',
      '修正 2（統括の発見）',
      '変更前の動作　日付順だった',
      '問題例　未整列',
      '必要な結果　日付順に戻す',
    ].join('\n'),
  );
  assert.equal(repairText({ judgment: judge('pass'), reports: {} }), '');
});

test('a decision number is not presented as a place in the source', () => {
  const reports = reportsWith({ earlier: [{ ...signal, file: 'decision-1' }] });
  const judgment = { ...judge('change'), corrections: [{ ...correction, refs: ['earlier-1'] }] };
  assert.match(repairText({ judgment, reports }), /^修正 1（earlier-1）\n/);
});
