import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageSelect } from '@/components/language-select';
import { ConnectForm } from '@/features/shell/connect-form';
import { AccountDialog } from '@/features/shell/dialogs';
import { language, setLanguage } from '@/lib/locale';

afterEach(() => setLanguage('ja'));

type Parts = {
  children?: ReactNode;
  onChange?: (event: { target: { value: string } }) => void;
  onKeyDown?: (event: { key: string; stopPropagation: () => void }) => void;
};

/** 部品の中は開かず、書いた順に要素を並べる。ダイアログの中身は、静的な HTML には出ない。 */
function elementsIn(node: ReactNode): ReactElement<Parts>[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<Parts>(child) ? [child, ...elementsIn(child.props.children)] : [],
  );
}

function selectOf(props: Parameters<typeof LanguageSelect>[0]): Parts {
  const select = elementsIn(LanguageSelect(props)).find(({ type }) => type === 'select');
  assert.ok(select, '言語の選択欄がありません');
  return select.props;
}

test('ダイアログの選択欄は、上部と id を分け、言語の名前をアイコンの横に出さず、読み上げでは伝える', () => {
  const labels = { ja: '表示言語', en: 'Display language' };
  for (const locale of ['ja', 'en'] as const) {
    setLanguage(locale);
    const top = renderToStaticMarkup(createElement(LanguageSelect));
    const inDialog = renderToStaticMarkup(createElement(LanguageSelect, { inDialog: true }));
    const ids = [...`${top}${inDialog}`.matchAll(/ id="([^"]*)"/g)].map(([, id]) => id);
    assert.deepEqual(ids, ['language', 'dialog-language']);
    assert.match(top, /<span/);
    assert.doesNotMatch(inDialog, /<span/);
    assert.ok(inDialog.includes(`aria-label="${labels[locale]}"`));
    const values = [...inDialog.matchAll(/<option value="([^"]*)"/g)].map(([, value]) => value);
    assert.deepEqual(values, ['browser', 'ja', 'en']);
  }
});

test('ダイアログの選択欄でも同じ設定を替え、知らない値では替えない', () => {
  const { onChange } = selectOf({ inDialog: true });
  onChange?.({ target: { value: 'en' } });
  assert.deepEqual(language(), { choice: 'en', locale: 'en' });
  onChange?.({ target: { value: 'fr' } });
  assert.deepEqual(language(), { choice: 'en', locale: 'en' });
});

test('ダイアログの選択欄で押した Esc だけを止め、ほかのキーと上部の選択欄には手を加えない', () => {
  const { onKeyDown } = selectOf({ inDialog: true });
  assert.ok(onKeyDown);
  const stopped: string[] = [];
  for (const key of ['Tab', 'Enter', 'ArrowDown', 'Escape'])
    onKeyDown({ key, stopPropagation: () => stopped.push(key) });
  assert.deepEqual(stopped, ['Escape']);
  assert.equal(selectOf({}).onKeyDown, undefined);
});

test('接続のダイアログでは、トークンを入力するときだけ、入力欄とボタンの後ろに選択欄を置く', () => {
  const nothing = () => {};
  const partsOf = (login: boolean) =>
    elementsIn(
      AccountDialog({
        open: true,
        login,
        me: null,
        onClose: nothing,
        onSwitch: nothing,
        onLogout: nothing,
      }),
    ).map(({ type }) => type);

  const withToken = partsOf(false);
  assert.ok(withToken.includes(ConnectForm));
  assert.equal(withToken.at(-1), LanguageSelect);
  assert.equal(withToken.filter((type) => type === LanguageSelect).length, 1);
  assert.ok(!partsOf(true).includes(LanguageSelect));
});
