import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Instructions } from '@sacty/contracts/job';
import type { Judgment, ResponseUse } from '@sacty/contracts/policy';

import { validateHandoff } from '../../src/job.js';
import { short } from '../../src/policy.js';

const empty = 'reconsider が空です。';
const form = 'reconsider は改行や制御文字のない240文字以内です。';
const mismatch = 'そのままの形で見つかりません。';
const again =
  '採否は引用の都合に合わせず、資料の根拠からもう一度判断してください。reconsider が必要なのは comparison-1 を dismiss にする場合だけです。';

function ruling(use: ResponseUse, reconsider: string): Judgment {
  const ref = 'comparison-1';
  const judgment: Judgment = {
    verdict: use === 'fix' ? 'change' : use === 'ask' ? 'unsure' : 'pass',
    action: '確認しました',
    reconsider,
    responses: [{ ref, use, reason: '合成機密・理由' }],
  };
  if (use === 'fix') {
    judgment.corrections = [
      { refs: [ref], basis: 'regression', source: '以前の結果', example: '例', expected: '結果' },
    ];
  }
  return judgment;
}

function message(run: () => void): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

test('a correction quotes the agreement that is still active', () => {
  const input: Instructions = {
    title: '予約を変更したい',
    request: '窓口から予約。手数料は500円。',
    criteria: ['手数料は無料。'],
    amendments: [{ revision: 9, number: 1, before: '手数料は500円。', after: '手数料は無料。' }],
    answers: {
      old: { question: '', answer: '500円', revision: 2 },
      other: { question: '氏名も共有するか', answer: '曜日を表示する', revision: 3 },
      new: { question: '', answer: '交通費は500円', revision: 12 },
    },
  };
  const rules = [{ source: 'rules.md', text: '料金は税込で表示。手数料は500円。' }];
  const quotes: [string, boolean][] = [
    ['予約を変更', true],
    ['窓口から予約', true],
    ['手数料は無料', true],
    ['曜日を表示する', true],
    ['料金は税込', true],
    ['交通費は500円', true],
    ['氏名も共有', false],
    ['手数料は500円', false],
    ['窓口から予約。手数料は500円。', false],
    ['新規の条件', false],
  ];
  for (const [source, accepted] of quotes) {
    const judgment: Judgment = {
      verdict: 'change',
      action: '直します',
      responses: [],
      corrections: [{ refs: [], basis: 'necessary', source, example: '例', expected: '結果' }],
    };
    assert.equal(message(() => validateHandoff(input, judgment, rules)) === '', accepted, source);
  }
});

test('a post on the pull request cannot be quoted as a requirement', () => {
  const input: Instructions = {
    title: '在庫を表示する',
    request: '在庫は0以上で表示する。',
    criteria: ['在庫は0以上'],
    pull_review: { head: 'c'.repeat(40), ci: 'failure', comments: ['在庫は0以上です。価格も税込にする。'] },
  };
  const correct = (source: string): Judgment => ({
    verdict: 'change',
    action: '直します',
    responses: [],
    corrections: [{ refs: [], basis: 'explicit', source, example: '例', expected: '結果' }],
  });
  validateHandoff(input, correct('在庫は0以上'));
  assert.throws(() => validateHandoff(input, correct('価格も税込にする')), /原文をそのまま引用/);
});

test('a retraction explains only the defect of its quote', () => {
  const exact = 'あ'.repeat(240);
  const input: Instructions = {
    repeated_sample: true,
    title: '予約を変更したい',
    request: `窓口から予約。合成機密・依頼\n手数料は500円。${exact}い`,
    criteria: ['手数料は無料。'],
    amendments: [{ revision: 9, number: 1, before: '手数料は500円。', after: '手数料は無料。' }],
    answers: {
      old: { question: '', answer: '割引は500円', revision: 2 },
      new: { question: '氏名も共有するか', answer: '曜日を表示する。合成機密・回答', revision: 12 },
    },
  };
  const rules = [{ source: 'rules.md', text: '料金は税込で表示。合成機密・規約' }];
  for (const quote of ['予約を変更', '窓口から予約', '手数料は無料', '曜日を表示する', '料金は税込', exact]) {
    validateHandoff(input, ruling('dismiss', quote), rules);
  }
  const rejected: [string, string][] = [
    ['', empty],
    [' 　', empty],
    // Both texts exist in the request, so only their form can be at fault.
    [`${exact}い`, form],
    ['合成機密・依頼\n手数料', form],
    ['合成機密・説明書の一文', mismatch],
    ['窓口からの予約', mismatch],
    ['氏名も共有', mismatch],
    ['手数料は500円', mismatch],
  ];
  for (const [quote, reason] of rejected) {
    const got = message(() => validateHandoff(input, ruling('dismiss', quote), rules));
    for (const other of [empty, form, mismatch]) assert.equal(got.includes(other), other === reason, got);
    // A worker can only return a single line of up to 400 characters.
    assert.ok(got.endsWith(again) && short(got, 400), got);
    assert.ok(!got.includes('合成機密') && (quote.trim() === '' || !got.includes(quote)), got);
  }
});

test('no other ruling needs or accepts such a quote', () => {
  const quote = '窓口から予約';
  const cases: [boolean, ResponseUse][] = [
    [false, 'dismiss'],
    [false, 'fix'],
    [true, 'fix'],
    [true, 'ask'],
  ];
  for (const [repeated_sample, use] of cases) {
    const input: Instructions = { title: '', request: quote, criteria: ['条件'], repeated_sample };
    validateHandoff(input, ruling(use, ''));
    assert.throws(() => validateHandoff(input, ruling(use, quote)), /空文字にしてください/);
  }
});

test('a repair starts from a version that was offered', () => {
  const input: Instructions = {
    title: '',
    request: '',
    criteria: ['条件'],
    repair_bases: ['current', 'original'],
  };
  validateHandoff(input, { ...ruling('fix', ''), repair_from: 'original' });
  assert.throws(() => validateHandoff(input, { ...ruling('fix', ''), repair_from: 'previous' }), /修正起点/);
});
