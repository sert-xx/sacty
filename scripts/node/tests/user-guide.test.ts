// 利用者向けガイドだけの決まり。リンク、見出し、図版、太字の名称は docs.test.ts が調べる。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../bundle.js';
import { capture, languageOf } from './documents.js';
import { missing } from './screen.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const guides = ['docs/user/README.md', 'docs/user/README.en.md'];

// 片方だけに手順や行を足すと、もう一方の読者には古い案内が残る。番号や記号の書き方は問わない。
test('日英の利用者向けガイドは、見出しごとの表の行と箇条書きの数が同じ', () => {
  const [japanese, english] = guides.map((name) => read(name).split(/^#{1,6} /m));
  const shape = (section: string) => ({
    rows: capture(section, /^ *(\|)/gm).length,
    items: capture(section, /^ *(\d+[.)]|[-*+]) /gm).length,
  });
  assert.equal(english.length, japanese.length);
  for (const [i, section] of english.entries()) {
    assert.deepEqual(shape(section), shape(japanese[i]), section.split('\n', 1)[0]);
  }
});

// 太字でも「開発 · 」で始まる名称でもないので、資料全体の検査では見つからない。
test('最初から選ばれている種類を、画面と同じ名称で案内する', () => {
  for (const name of guides) {
    const labels = capture(read(name), /[「“"*](依頼文から[^」*\n]+|Choose automatically [^”"*\n]+)[」”"*]/g);
    assert.ok(labels.length > 0, name);
    assert.deepEqual(missing(labels, languageOf(name)), [], name);
  }
});

test('パッチのファイル名と修正文の文字数の上限は、画面の実装と一致する', () => {
  const actions = 'apps/web/src/features/actions';
  const [saved = ''] = capture(read(`${actions}/index.tsx`), /saveFile\(`([^`]+)`, patch\)/g);
  const [limit = ''] = capture(read(`${actions}/parts.tsx`), /^export const NOTE_LIMIT = (\d+);$/gm);
  assert.ok(saved && limit);
  const file = saved.replace(/\$\{[^}]+\}/, 'xxxxxxxx');
  for (const name of guides) {
    const text = read(name);
    assert.ok(text.includes(`\`${file}\``), `${name}: ${file}`);
    assert.ok(text.includes(Number(limit).toLocaleString('en-US')), `${name}: ${limit}`);
  }
});
