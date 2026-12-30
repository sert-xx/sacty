import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Skill } from '@sacty/contracts/config';
import type { Instructions, Manifest } from '@sacty/contracts/job';
import type { Citation, Deliverable } from '@sacty/contracts/policy';
import type { Files } from '@sacty/contracts/worktree';

import { describe, guideSource, humanText, knowledgeSource, locate, orderedAnswers } from '../../src/job.js';

const file = (content: string) => ({ data: Buffer.from(content).toString('base64') });
const instructions = (changes: Partial<Instructions> = {}): Instructions => ({
  title: '運用の確認',
  request: '動作を教えて',
  criteria: ['原文を引用'],
  mode: 'ask',
  ...changes,
});
const answer = (evidence: Citation[], changes: Partial<Deliverable> = {}): Deliverable => ({
  reason: '調べました',
  answer: '回答',
  evidence,
  assumptions: [],
  unknowns: [],
  ...changes,
});
const document = (text: string): Skill => ({ source: 'rules/fee.md', text, locked: false });

test('answers follow their revision, then their key', () => {
  const answers = {
    b: { question: '', answer: '二', revision: 2 },
    a: { question: '', answer: '三', revision: 3 },
    d: { question: '', answer: '一の後' },
    c: { question: '', answer: '一の前' },
  };
  assert.deepEqual(
    orderedAnswers(answers).map((entry) => entry.answer),
    ['一の前', '一の後', '二', '三'],
  );
  assert.deepEqual(orderedAnswers(undefined), []);
  const input = instructions({ answers });
  assert.equal(humanText(input), '運用の確認\n動作を教えて\n原文を引用\n一の前\n一の後\n二\n三');
});

test('a quote is bound to one line of a selected source', () => {
  const input = instructions({
    references: [{ ref: 'parent', text: '調査結果　30秒\n仮説　60秒' }],
    source_paths: ['docs'],
  });
  const files: Files = {
    'docs/a': file('x\ny\nx\n\t  z\r\n'),
    'docs/b': file('x\0z'),
    'docs/c': { data: Buffer.from([0xff, 0x7a]).toString('base64') },
    outside: file('x'),
  };
  const entries = Object.fromEntries(Object.entries(files).map(([name, content]) => [name, describe(content)]));
  const manifest: Manifest = { commit: 'a'.repeat(40), entries };
  // The last number is the expected line. Zero means that the quote is rejected.
  const cases: [string, string, number, number][] = [
    ['@request', '原文を引用', 0, 3],
    ['@1', '60秒', 0, 2],
    ['@1', '5秒', 0, 0],
    ['@2', '仮説', 1, 0],
    ['docs/a', 'x', 0, 0],
    ['docs/a', 'x', 1, 1],
    ['docs/a', 'x', 2, 0],
    ['docs/a', 'x', 3, 3],
    ['docs/a', 'x', 99, 0],
    ['docs/a', 'y', 1, 2],
    ['docs/a', '\t  z', 0, 4],
    ['docs/a', '  x', 0, 0],
    ['docs/a', 'x\ny', 0, 0],
    ['docs/b', 'z', 1, 0],
    ['docs/c', 'z', 1, 0],
    ['docs/missing', 'x', 1, 0],
    ['docs/../outside', 'x', 1, 0],
    ['outside', 'x', 1, 0],
    ['toString', 'native', 1, 0],
  ];
  for (const [source, quote, line, expected] of cases) {
    const value = answer([{ source, quote, fact: '原文の一部', line }]);
    const resolve = () => locate(input, value, files, undefined, undefined, true);
    const label = `${source} ${JSON.stringify(quote)} ${line}`;
    if (expected === 0) {
      assert.throws(resolve, Error, label);
      continue;
    }
    const resolved = resolve();
    assert.equal(resolved.evidence[0]?.line, expected, label);
    assert.equal(value.evidence[0]?.line, line, 'the input stays unchanged');
    locate(input, resolved, files, undefined, undefined, false);
    locate(input, resolved, undefined, manifest, undefined, false);
    const wrong = answer([{ source, quote, fact: '原文の一部', line: 99 }]);
    assert.throws(() => locate(input, wrong, files, undefined, undefined, false), Error, label);
    assert.throws(() => locate(input, wrong, undefined, manifest, undefined, false), Error, label);
  }
});

test('only the knowledge delivered to this stage can be cited', () => {
  const source = knowledgeSource('fee');
  const value = answer([{ source, quote: '一律100円', fact: '手数料の決定' }]);
  const knowledge = { fee: document('# 再発行\n\n一律100円です。') };
  const resolved = locate(instructions(), value, undefined, undefined, knowledge, true);
  assert.equal(resolved.evidence[0]?.line, 3);
  // A file with the same name must not replace the material.
  const manifest: Manifest = {
    commit: 'a'.repeat(40),
    entries: { [source]: { digest: 'b'.repeat(64), bytes: 1000, lines: 10 } },
  };
  locate(instructions(), resolved, undefined, manifest, knowledge, false);
  for (const bad of [undefined, { fee: document('一律100円') }, { fee: document('# 再発行\n\n一律50円') }]) {
    assert.throws(() => locate(instructions(), resolved, undefined, manifest, bad, false));
  }
});

test('a file of a skill is cited from the pack, and never from the project', () => {
  const path = 'skills/audit/table.csv';
  const source = guideSource(path);
  assert.equal(source, '@guide:skills/audit/table.csv');
  const pack: Files = {
    [path]: file('品名,在庫\nりんご,3\n'),
    'skills/audit/photo.png': { data: Buffer.from([0x89, 0x50, 0xff]).toString('base64') },
  };
  const cite = (name: string, quote: string, line?: number): Deliverable =>
    answer([{ source: name, quote, fact: '在庫数', line }]);
  const input = instructions();
  const resolved = locate(input, cite(source, 'りんご,3'), undefined, undefined, undefined, true, pack);
  assert.equal(resolved.evidence[0]?.line, 2);

  // The controller compares the quote as well, even if it has not seen the project.
  const manifest: Manifest = {
    commit: 'a'.repeat(40),
    entries: { [path]: { digest: 'b'.repeat(64), bytes: 1000, lines: 10 } },
  };
  const confirm = (value: Deliverable, held?: Files) =>
    locate(input, value, undefined, manifest, undefined, false, held);
  confirm(resolved, pack);
  assert.throws(() => confirm(resolved), Error, 'without a pack');
  assert.throws(() => confirm(resolved, { [path]: file('品名,在庫\nりんご,5\n') }), Error, 'another pack');
  assert.throws(() => confirm(cite(source, 'りんご,3', 1), pack), Error, 'another line');
  for (const name of ['skills/audit/other.csv', 'skills/audit/photo.png', '../table.csv', 'toString', '']) {
    assert.throws(() => confirm(cite(guideSource(name), 'P', 1), pack), Error, name);
  }

  // The same path in the project is another source with its own text.
  const files: Files = { [path]: file('りんご,3は古い値\n') };
  const own = locate(input, cite(path, '古い値'), files, undefined, undefined, true, pack);
  assert.equal(own.evidence[0]?.line, 1);
  assert.throws(() => locate(input, cite(source, '古い値'), files, undefined, undefined, true, pack), Error);
  assert.throws(() => locate(input, cite(source, '古い値'), files, undefined, undefined, true), Error);
});

test('a withheld report can be requested but never cited', () => {
  const request = answer([], { answer: '', use_inspection: 'research' });
  const withheld = instructions({ references: [{ ref: 'parent', withheld: true, text: '非表示' }] });
  assert.throws(() => locate(instructions(), request, undefined, undefined, undefined, true), /不要です/);
  locate(withheld, request, undefined, undefined, undefined, true);
  for (const use_inspection of ['page', 'inspect', 'ask', 'quick']) {
    const other = { ...request, use_inspection };
    assert.throws(() => locate(withheld, other, undefined, undefined, undefined, true));
  }
  const cited = answer([{ source: '@1', quote: '非表示', fact: '出典' }]);
  const collision: Files = { '@1': file('非表示') };
  assert.throws(() => locate(withheld, cited, collision, undefined, undefined, true));
  const mixed = { ...cited, use_inspection: 'research' };
  assert.throws(() => locate(withheld, mixed, collision, undefined, undefined, true));
});
