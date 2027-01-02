// 短い知らせが、出ている間に言語を替えても読めること。サーバーの原文と、送信の成否の判定は変えないこと。
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { after, afterEach, test } from 'node:test';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';
import { ApiError } from '@/lib/api';
import { read, setLanguage, type Text, text } from '@/lib/locale';
import { failureText, NoticeError } from '../src/features/resources/model';
import { publishFailure } from '../src/features/resources/pages';

const api = new API();
after(() => api.close());

afterEach(() => setLanguage('ja'));

/** 同じ知らせを、日本語、英語の順に読む。 */
function bothOf(notice: Text | string): [ja: string, en: string] {
  setLanguage('ja');
  const ja = read(notice);
  setLanguage('en');
  const en = read(notice);
  setLanguage('ja');
  return [ja, en];
}

test('反映の成否が分からない失敗は、どちらの言語でも再送を勧めず、元の例外の文を出さない', () => {
  const lost = new ApiError(0, text('応答なし', 'No response'));
  const broken = new ApiError(503, text('中断しました', 'Interrupted'));
  for (const error of [lost, broken, new TypeError('internal detail')]) {
    const { cause, notice } = publishFailure(error);
    const [ja, en] = bothOf(notice);
    assert.equal(ja, '反映結果を確認できません。再送せず、最新の状態と履歴を確認してください。');
    assert.match(en, /^The publishing outcome could not be confirmed\. Do not send it again;/);
    assert.ok(cause instanceof NoticeError);
    assert.equal(cause.cause, error);
  }
});

test('断られた反映の知らせは対訳に従い、対訳のないサーバーの文は原文のまま出す', () => {
  const refused = new ApiError(409, text('内容が更新されています', 'The content has been updated'));
  assert.deepEqual(bothOf(publishFailure(refused).notice), [
    '内容が更新されています',
    'The content has been updated',
  ]);
  const original = new ApiError(400, '公開先を確認してください');
  assert.deepEqual(bothOf(publishFailure(original).notice), [original.message, original.message]);
  for (const error of [refused, original]) assert.equal(publishFailure(error).cause, error);
});

test('反映の失敗は、短い知らせと画面に残す案内が、どちらの言語でも同じ文になる', () => {
  for (const status of [0, 400, 409, 503]) {
    // 英語の画面で失敗した後に、日本語へ替えた場合も含む。
    for (const failedIn of ['ja', 'en'] as const) {
      setLanguage(failedIn);
      const { cause, notice } = publishFailure(new ApiError(status, text('原文', 'Explained')));
      for (const shownIn of ['ja', 'en'] as const) {
        setLanguage(shownIn);
        assert.equal(read(notice), failureText({ cause }));
      }
    }
  }
});

/** notify の引数の中で、呼んだ時の言語の文字列にしているところ。 */
function fixedNotices(code: string): string[] {
  using parsed = api.createSourceFile('sample.tsx', code);
  const source = parsed.sourceFile;
  const found: string[] = [];
  const visit = (node: ts.Node, inside: boolean): void => {
    const callee = ts.isCallExpression(node) ? node.expression.getText() : '';
    if (inside && (callee === 'say' || callee === 'read')) found.push(node.getText());
    node.forEachChild((child) => visit(child, inside || callee === 'notify'));
  };
  visit(source, false);
  return found;
}

test('短い知らせには、その時の言語の文字列ではなく対訳を渡す', async () => {
  assert.deepEqual(
    fixedNotices('notify(say("a", "b")); notify(ok ? text("a", "b") : read(c)); label(say("a", "b"));'),
    ['say("a", "b")', 'read(c)'],
  );
  const root = new URL('../src/features/', import.meta.url);
  const files = (await readdir(root, { recursive: true })).filter((name) => /\.tsx?$/.test(name));
  assert.ok(files.length > 0, '画面のソースを読めていません');
  for (const file of files) {
    const code = await readFile(new URL(file, root), 'utf8');
    assert.deepEqual(
      fixedNotices(code),
      [],
      `${file} の notify には、say ではなく text の対訳を渡してください`,
    );
  }
});
