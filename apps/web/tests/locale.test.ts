import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ConsoleShell, nextShown } from '../src/features/shell';
import { LockedScreen } from '../src/features/shell/locked';
import { guardApi } from '../src/features/shell/session';
import { TopBar } from '../src/features/shell/top-bar';
import { ApiError } from '../src/lib/api';
import {
  browserLocale,
  language,
  locale,
  read,
  say,
  setLanguage,
  startLanguage,
  subscribeLanguage,
  text,
} from '../src/lib/locale';

type BrowserOptions = { languages: string[]; saved?: string; storage?: boolean };

/** 優先する言語と保存した値だけを持つ、偽のブラウザー。 */
function openBrowser({ languages, saved, storage = true }: BrowserOptions) {
  const kept = new Map<string, string>(saved === undefined ? [] : [['sacty-language', saved]]);
  const listeners = new Map<() => void, string>();
  const navigator = { language: languages[0], languages };
  const value = {
    navigator,
    location: new URL('https://sacty.example.test/'),
    get localStorage() {
      if (!storage) throw new Error('保存できません');
      return {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, item: string) => kept.set(key, item),
        removeItem: (key: string) => kept.delete(key),
      };
    },
    addEventListener: (type: string, listener: () => void) => listeners.set(listener, type),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value });
  return {
    saved: () => [...kept],
    change(next: string[]) {
      Object.assign(navigator, { language: next[0], languages: next });
      for (const [listener, type] of listeners) if (type === 'languagechange') listener();
    },
  };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window');
  setLanguage('ja');
});

const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

/** 言語の選択欄にある「日本語」は、どの言語でも訳さない。 */
const assertEnglish = (html: string) => assert.doesNotMatch(html.replaceAll('日本語', ''), japanese);

// 最初に置く。ほかの試験が言語を変えた後では、読み込んだ直後の状態を確かめられない。
test('書き出す HTML は、ブラウザーの言語にかかわらず日本語にし、選択欄を 1 つだけ出す', () => {
  openBrowser({ languages: ['en-US'], saved: 'en' });
  assert.deepEqual(language(), { choice: 'browser', locale: 'ja' });
  const html = renderToStaticMarkup(createElement(ConsoleShell));
  assert.match(html, /接続を確認しています…/);
  assert.equal(html.split('id="language"').length, 2);
});

test('ブラウザーの優先順で日本語か英語を選び、ほかの言語だけなら英語、分からなければ日本語にする', () => {
  const cases: [string[], string][] = [
    [['ja-JP', 'en-US'], 'ja'],
    [['en-GB', 'ja'], 'en'],
    [['fr-FR', 'JA'], 'ja'],
    [['fr-FR', 'de'], 'en'],
    [['jam', 'enm'], 'en'],
    [[], 'ja'],
    [[''], 'ja'],
  ];
  for (const [tags, expected] of cases) assert.equal(browserLocale(tags), expected, tags.join());
});

test('選んだ言語だけを保存して次も使い、ブラウザーに合わせると保存を消す', () => {
  const first = openBrowser({ languages: ['ja'] });
  startLanguage()();
  assert.deepEqual([language(), first.saved()], [{ choice: 'browser', locale: 'ja' }, []]);
  setLanguage('en');
  assert.deepEqual(first.saved(), [['sacty-language', 'en']]);

  // 保存のないブラウザーで開き、続けて、保存のあるブラウザーで開き直す。
  openBrowser({ languages: ['ja'] });
  startLanguage()();
  assert.equal(locale(), 'ja');
  const again = openBrowser({ languages: ['ja'], saved: 'en' });
  startLanguage()();
  assert.deepEqual(language(), { choice: 'en', locale: 'en' });
  setLanguage('browser');
  assert.deepEqual([language(), again.saved()], [{ choice: 'browser', locale: 'ja' }, []]);

  openBrowser({ languages: ['ja'], saved: 'fr' });
  startLanguage()();
  assert.equal(language().choice, 'browser');
});

test('ブラウザーの言語の変更には、合わせる設定のときだけ従う', () => {
  const browser = openBrowser({ languages: ['ja'] });
  const stop = startLanguage();
  browser.change(['en-US']);
  assert.equal(locale(), 'en');
  setLanguage('ja');
  browser.change(['en-GB']);
  assert.equal(locale(), 'ja');
  setLanguage('browser');
  assert.equal(locale(), 'en');
  stop();
  browser.change(['ja']);
  assert.equal(locale(), 'en');
});

test('保存できない環境でも、開いている間は選んだ言語を使う', () => {
  const browser = openBrowser({ languages: ['ja'], storage: false });
  const stop = startLanguage();
  setLanguage('en');
  browser.change(['ja-JP']);
  assert.deepEqual(language(), { choice: 'en', locale: 'en' });
  stop();
});

test('持っておいた対訳は今の言語で読み、利用者やサーバーの文は変えない', () => {
  const held = text('確認待ち', 'Needs attention');
  const shown = () => [say('終了', 'Closed'), read(held), read('在庫の表示')];
  assert.deepEqual(shown(), ['終了', '確認待ち', '在庫の表示']);
  setLanguage('en');
  assert.deepEqual(shown(), ['Closed', 'Needs attention', '在庫の表示']);
});

test('言語か選択が変わったときだけ、画面に知らせる', () => {
  let changes = 0;
  const stop = subscribeLanguage(() => {
    changes += 1;
  });
  setLanguage('en');
  setLanguage('en');
  assert.equal(changes, 1);
  stop();
  setLanguage('ja');
  assert.equal(changes, 1);
});

test('上部には、接続の前後とも同じ選択欄を出し、英語では訳し残しがない', () => {
  setLanguage('en');
  for (const connection of ['connecting', 'online', 'offline', 'locked'] as const) {
    for (const onHome of [undefined, () => {}]) {
      const html = renderToStaticMarkup(createElement(TopBar, { connection, onHome }));
      assertEnglish(html);
      assert.doesNotMatch(html, /Sacty v2/);
      const [select, ...rest] = html.match(/<select id="language".*?<\/select>/g) ?? [];
      assert.ok(select, '言語の選択欄がありません');
      assert.equal(rest.length, 0);
      const values = [...select.matchAll(/<option value="([^"]*)"/g)].map(([, value]) => value);
      assert.deepEqual(values, ['browser', 'ja', 'en']);
      assert.match(select, /aria-label="Display language"/);
      assert.match(select, /<option value="en"[^>]* selected=""/);
    }
  }
});

test('接続の案内は両方の言語で示し、サーバーが返した理由は変えない', () => {
  openBrowser({ languages: ['ja'] });
  const shown = (login: boolean, message: Parameters<typeof LockedScreen>[0]['message']) =>
    renderToStaticMarkup(createElement(LockedScreen, { login, message, onConnect: () => {} }));
  const reason = text('ログアウトしました。', 'You have signed out.');
  assert.match(shown(false, reason), /Sacty に接続.*ログアウトしました。.*接続トークンを入力/);
  setLanguage('en');
  assert.match(shown(false, reason), /Connect to Sacty.*You have signed out\..*enter the connection token/);
  for (const login of [false, true]) assertEnglish(shown(login, reason));
  assert.match(shown(true, '期限切れです'), /期限切れです/);
});

test('接続を終えた理由は対訳のまま持ち、遅れて届いた通知では替えない', () => {
  const access = { kind: 'token', token: 'one' } as const;
  const opened = nextShown({ session: { phase: 'starting', epoch: 0 }, reason: '' }, { type: 'open', access });
  const { epoch } = opened.session;
  const reason = text('終了しました', 'Closed');
  const locked = nextShown(opened, { type: 'lock', epoch, message: reason });
  assert.deepEqual([locked.session.phase, locked.reason], ['locked', reason]);
  assert.equal(nextShown(locked, { type: 'lock', epoch, message: '遅い通知' }), locked);
  assert.equal(nextShown(locked, { type: 'open', access }).reason, '');
});

test('操作中に認証が切れた理由も、閉じた後の画面で言語を切り替えて読める', async () => {
  openBrowser({ languages: ['ja'] });
  const access = { kind: 'token', token: 'one' } as const;
  let shown = nextShown({ session: { phase: 'starting', epoch: 0 }, reason: '' }, { type: 'open', access });
  const { epoch } = shown.session;
  const fail = () => Promise.reject(new ApiError(401, text('期限切れです', 'Your connection has expired')));
  const api = guardApi({ get: fail, post: fail, text: fail }, (_message, reason) => {
    shown = nextShown(shown, { type: 'lock', epoch, message: reason });
  });
  await assert.rejects(api.get('/api/tasks'), { status: 401 });
  assert.equal(shown.session.phase, 'locked');

  const html = () =>
    renderToStaticMarkup(
      createElement(LockedScreen, { login: false, message: shown.reason, onConnect: () => {} }),
    );
  assert.match(html(), /期限切れです/);
  setLanguage('en');
  assert.match(html(), /Your connection has expired/);
  assertEnglish(html());
});
