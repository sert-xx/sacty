import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { names, setLanguage, text } from '../src/lib/locale';
import { lookup } from '../src/lib/lookup';

afterEach(() => setLanguage('ja'));

const table = names<'running' | 'closed'>({
  running: text('進行中', 'In progress'),
  closed: text('終了', 'Closed'),
});

test('名前の表は、作った後に言語を替えても、引いた時の言語で読む', () => {
  const shown = () => [table.running, lookup(table, 'closed'), Object.values(table)];
  assert.deepEqual(shown(), ['進行中', '終了', ['進行中', '終了']]);
  setLanguage('en');
  assert.deepEqual(shown(), ['In progress', 'Closed', ['In progress', 'Closed']]);
  setLanguage('ja');
  assert.deepEqual(shown(), ['進行中', '終了', ['進行中', '終了']]);
});

test('名前の表のキーと順番は言語で変わらず、知らない値は引けない', () => {
  for (const language of ['ja', 'en'] as const) {
    setLanguage(language);
    assert.deepEqual(Object.keys(table), ['running', 'closed']);
    for (const key of ['future', 'constructor', undefined]) assert.equal(lookup(table, key), undefined);
  }
});

test('写した表は、写した時の言語のまま変わらない', () => {
  const copied = { ...table };
  setLanguage('en');
  assert.equal(copied.running, '進行中');
  assert.equal(table.running, 'In progress');
});
