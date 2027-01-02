import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Brief, Citation, Deliverable, Epic, Page } from '@sacty/contracts/policy';

import {
  deliverableKind,
  headline,
  questionMode,
  validateDeliverable,
  validatePage,
} from '../../src/policy.js';

const citation: Citation = { source: '@request', quote: '在庫', fact: '在庫を確認する' };
const page: Page = {
  title: '残数を確認する',
  intro: '残数の見方です。',
  sections: [{ heading: '在庫不足', paragraphs: ['残数を確認します。'] }],
};
const epic: Epic = {
  title: '在庫の見える化',
  audience: '店舗の担当者',
  problem: '残数が分からない',
  outcome: '欠品に気付ける',
  measure: '欠品の件数',
  acceptance: ['残数を表示する', '不足を知らせる'],
  excludes: ['発注の自動化'],
};
const proposal: Brief = {
  goal: '条件をそろえる',
  criteria: ['部分一致', '空欄は全件'],
  approach: ['検索条件を変更'],
  excludes: [],
  question: '',
};
const deliver = (changes: Partial<Deliverable>): Deliverable => ({
  reason: '依頼の目的に合うため',
  answer: '',
  evidence: [citation],
  assumptions: [],
  unknowns: [],
  ...changes,
});
const empty = deliver({ evidence: [] });

function accept(value: unknown, mode: string, notes = false): void {
  assert.doesNotThrow(() => {
    validateDeliverable(value, mode, [], notes);
  });
}

function reject(value: unknown, mode: string, notes = false, reason: RegExp = /./): void {
  assert.throws(
    () => {
      validateDeliverable(value, mode, [], notes);
    },
    reason,
    JSON.stringify(value),
  );
}

test('question modes exclude every kind of development', () => {
  for (const mode of ['ask', 'research', 'epic', 'research-epic', 'page', 'inspect'])
    assert.ok(questionMode(mode));
  for (const mode of ['plan', 'auto', 'quick', 'measure', '']) assert.equal(questionMode(mode), false);
});

test('the populated fields determine the kind and the headline', () => {
  for (const [value, kind, title] of [
    [deliver({ answer: '結論' }), 'research', '結論'],
    [deliver({ epic }), 'epic', epic.title],
    [deliver({ epic, answer: '結論' }), 'research-epic', epic.title],
    [deliver({ page }), 'page', page.title],
    [deliver({ proposal }), 'plan', proposal.goal],
    [deliver({ inspect: true, evidence: [] }), 'inspect', '登録済みの設定と依存関係の点検'],
  ] as const) {
    assert.equal(deliverableKind(value), kind);
    assert.equal(headline(value), title);
    accept(value, 'ask');
    accept(value, kind);
    reject(value, kind === 'page' ? 'research' : 'page', false, /種類が一致しません/);
    reject(value, 'quick', false, /種類が一致しません/);
  }
});

test('an answer needs a reason and evidence or a stated gap', () => {
  reject(deliver({ answer: '結論', reason: '' }), 'ask', false, /reason/);
  reject(deliver({ answer: '結論', evidence: [] }), 'ask', false, /根拠/);
  accept(deliver({ answer: '結論', evidence: [], unknowns: ['設定は確認できない'] }), 'ask');
  reject(deliver({ answer: '長'.repeat(601) }), 'ask', false, /600文字/);
  reject(empty, 'ask', false, /600文字/);
  reject(deliver({ answer: '結論', assumptions: ['改\n行'] }), 'ask', false, /260文字/);
});

test('a citation refers to a criterion of the deliverable', () => {
  const first = { ...citation, criterion: 1 };
  accept(deliver({ proposal, evidence: [first] }), 'plan');
  // One source may support two criteria.
  accept(deliver({ proposal, evidence: [first, { ...first, criterion: 2 }] }), 'ask');
  for (const criterion of [-1, 1, 3]) {
    reject(deliver({ proposal, evidence: [first, { ...first, criterion }] }), 'plan', false, /根拠2/);
  }
  accept(deliver({ epic, evidence: [{ ...first, criterion: 2 }] }), 'epic');
  reject(deliver({ answer: '結論', evidence: [first] }), 'research', false, /条件番号/);
  accept(
    deliver({ answer: '結論', evidence: [{ ...citation, criterion: 0, line: 3, quote: '\tif (x)' }] }),
    'research',
  );
});

test('a page contains text for readers only', () => {
  accept(deliver({ page }), 'ask', true);
  accept(deliver({ page: { ...page, sections: [] } }), 'ask', true);
  for (const changes of [{ proposal }, { epic }, { answer: '結論' }]) {
    reject(deliver({ page, ...changes }), 'ask', false, /混ぜないで/);
  }
  reject(deliver({ page, evidence: [] }), 'ask', false, /根拠/);
  const section = { heading: '見出し', paragraphs: ['本文'] };
  for (const bad of [
    undefined,
    { ...page, title: '' },
    { ...page, intro: 'bad\nline' },
    { ...page, sections: null },
    { ...page, note: '運用メモ' },
    { ...page, sections: [{ ...section, heading: '\u202e' }] },
    { ...page, sections: [{ ...section, paragraphs: [] }] },
    { ...page, sections: [{ ...section, paragraphs: ['文'.repeat(801)] }] },
  ]) {
    assert.throws(() => {
      validatePage(bad);
    });
  }
});

test('a proposal is delivered alone and only for source projects', () => {
  reject(deliver({ proposal }), 'ask', true, /開発提案/);
  reject(deliver({ proposal, answer: '結論' }), 'ask', false, /開発提案/);
  reject(deliver({ proposal, unknowns: ['未確認'] }), 'ask', false, /開発提案/);
  assert.throws(() => {
    validateDeliverable(deliver({ proposal }), 'plan', ['依頼者の条件'], false);
  }, /欠けています/);
});

test('an epic states its criteria and its limits', () => {
  accept(deliver({ epic }), 'epic', true);
  for (const changes of [
    { measure: '' },
    { acceptance: [] },
    { excludes: [] },
    { excludes: Array(6).fill('対象外') },
  ]) {
    reject(deliver({ epic: { ...epic, ...changes } }), 'epic', false, /エピック/);
  }
  reject(deliver({ epic: { ...epic, excludes: ['長'.repeat(181)] } }), 'epic', false, /180文字/);
});

test('an inspection never comes with results of its own', () => {
  const inspect = { ...empty, inspect: true };
  accept(inspect, 'inspect', true);
  for (const changes of [{ answer: '結論' }, { epic }, { evidence: [citation] }, { unknowns: ['未確認'] }]) {
    reject({ ...inspect, ...changes }, 'ask', false, /点検を選ぶとき/);
  }
});

test('only an open question can request the withheld inspection report', () => {
  const internal = (mode: string): unknown => ({ ...empty, use_inspection: mode });
  for (const mode of ['plan', 'research', 'epic', 'research-epic']) accept(internal(mode), 'ask');
  reject(internal('plan'), 'ask', true, /点検資料/);
  reject(internal('research'), 'research', false, /点検資料/);
  for (const mode of ['', 'page', 'inspect']) reject(internal(mode), 'ask', false, /点検資料/);
  reject({ ...empty, use_inspection: 'research', answer: '結論' }, 'ask', false, /点検資料/);
  reject({ ...empty, use_inspection: 'research', inspect: true }, 'ask', false, /点検資料/);
});

test('a deliverable must have exactly the agreed form', () => {
  for (const bad of [
    null,
    [],
    { reason: '理由', answer: '結論', evidence: [citation], assumptions: [] },
    { ...deliver({ answer: '結論' }), evidence: null },
    { ...deliver({ answer: '結論' }), page: null },
    { ...deliver({ answer: '結論' }), destination: 'https://example.com' },
    { ...deliver({ answer: '結論' }), inspect: 'false' },
    { ...deliver({ answer: '結論' }), evidence: [{ ...citation, criterion: '1' }] },
  ]) {
    reject(bad, 'ask', false, /形式を確認/);
  }
});

test('a recorded external read can support a page or an epic without an invented quote', () => {
  for (const [mode, content] of [
    ['page', { page }],
    ['epic', { epic }],
  ] as const) {
    const draft = deliver({ ...content, evidence: [] });
    assert.throws(() => validateDeliverable(draft, mode, [], false, false));
    assert.doesNotThrow(() => validateDeliverable(draft, mode, [], false, true));
  }
});
