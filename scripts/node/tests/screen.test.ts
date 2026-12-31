import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missing, type Name, readNames, uncited } from './screen.js';

const sample = (...lines: string[]): Name[] =>
  readNames('sample.tsx', ["import { say, text as pair } from '@/lib/locale';", ...lines].join('\n'));

const has = (names: readonly Name[], ja: string, en: string): boolean =>
  names.some((name) => name.ja === ja && name.en === en);

test('対訳は、書き方によらず日本語と英語の対で読み取る', () => {
  const names = sample(
    'const inline = (ja: string, en: string) => ({ toString: () => say(ja, en) });',
    'const saved = pair("保存", "Save");',
    'const opened = inline("開く", "Open");',
    'const chosen = () => say(done ? "済み" : "まだ", done ? "Done" : "Not yet");',
    'const approve = () => say(<>承認する</>, <>Approve</>);',
  );
  for (const [ja, en] of [
    ['保存', 'Save'],
    ['開く', 'Open'],
    ['済み', 'Done'],
    ['まだ', 'Not yet'],
    ['承認する', 'Approve'],
  ]) {
    assert.ok(has(names, ja, en), ja);
  }
  // 日本語の側の文は、英語の画面には出ない。
  assert.ok(!names.some(({ en }) => en === '保存'));
});

test('件数や版を添えた文からは、名称の部分も読み取る', () => {
  const names = sample(
    'const basis = () => say(`提案の根拠 · ${count} 件`, `Basis for the plan · ${count}`);',
    'const record = () => say(`直後の記録　r${revision}`, `Next record · r${revision}`);',
    'const edits = () => say(`テスト行に変更　${count} 件`, `${count} edits to test lines`);',
    'const kind = pair("開発 · 提案を先に承認", "Development · approve the plan first");',
  );
  assert.ok(has(names, '提案の根拠', 'Basis for the plan'));
  assert.ok(has(names, '直後の記録', 'Next record'));
  assert.ok(has(names, '開発 · 提案を先に承認', 'Development · approve the plan first'));
  // 語順が違って対にできなくても、それぞれの言語の名称は見つかる。
  assert.ok(names.some(({ ja }) => ja === 'テスト行に変更'));
  assert.ok(names.some(({ en }) => en === 'edits to test lines'));
});

test('対訳にしていない文は両方の言語で同じとし、コメントと型は読まない', () => {
  const names = sample(
    '// 以前の名称',
    'type Mark = "型の値";',
    'const languages = { ja: "日本語", en: "English" };',
    'const view = () => <p title="題名">',
    '  本文',
    '</p>;',
  );
  for (const words of ['日本語', 'English', '題名', '本文']) assert.ok(has(names, words, words), words);
  for (const words of ['以前の名称', '型の値']) assert.ok(!names.some(({ ja }) => ja.includes(words)), words);
});

test('画面の名称は言語ごとに、文の一部ではなく全体で照合する', () => {
  assert.deepEqual(missing(['差分を承認', '差分を承'], 'ja'), ['差分を承']);
  assert.deepEqual(missing(['Approve changes', 'Approve chang'], 'en'), ['Approve chang']);
  assert.deepEqual(missing(['差分を承認'], 'en'), ['差分を承認']);
  assert.deepEqual(uncited(['Approve changes'], '**差分を承認** を押します。'), []);
  assert.deepEqual(uncited(['Approve changes'], '**パッチを保存** を押します。'), ['Approve changes']);
});
