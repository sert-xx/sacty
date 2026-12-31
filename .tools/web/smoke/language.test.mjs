// Which Japanese the check of the English page accepts. It starts no browser and no container.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pageTools } from './page.mjs';

const title = '出庫後の表示を直す';
const next = { id: 'next-attention', text: 'Next to check', title };

/** What the check reports for these elements. Each of them is visible and has one text. */
function left(elements, { data = [], titles = [title], heading = 'Sacty' } = {}) {
  const nodes = elements.map(({ id = '', text = '', ...attributes }) => ({
    id,
    text,
    checkVisibility: () => true,
    closest: () => null,
    getAttribute: (name) => attributes[name] ?? null,
  }));
  const createTreeWalker = () => {
    const rest = nodes.map((el) => ({ data: el.text, parentElement: el }));
    return {
      nextNode() {
        this.currentNode = rest.shift();
        return this.currentNode;
      },
    };
  };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.document = {
    title: heading,
    body: { querySelectorAll: () => nodes },
    querySelectorAll: () => [],
    createTreeWalker,
  };
  try {
    return pageTools().untranslated(data, undefined, titles);
  } finally {
    delete globalThis.document;
    delete globalThis.NodeFilter;
  }
}

test('the button to the next task may show the title of another task as it was written', () => {
  assert.deepEqual(left([next]), []);
  assert.deepEqual(left([{ ...next, title: '出庫後の\n 表示' }], { titles: ['出庫後の 表示'] }), []);
  // Without a task that waits, the page has no such button.
  assert.deepEqual(left([{ text: 'Tasks' }]), []);
});

test('only a known title, and only as the whole tooltip, is accepted', () => {
  assert.deepEqual(left([next], { titles: [] }), [title]);
  for (const other of ['次の確認へ', '表示を直す', `次の依頼 ${title}`, title + title]) {
    assert.deepEqual(left([{ ...next, title: other }]), [other]);
  }
});

test('the same words anywhere else are still wording that nobody translated', () => {
  const elsewhere = [
    { ...next, text: title },
    { ...next, 'aria-label': title },
    { ...next, placeholder: title },
    { ...next, id: 'another' },
    { text: title },
  ];
  for (const element of elsewhere) assert.deepEqual(left([next, element]), [title]);
  assert.deepEqual(left([next], { heading: title }), [title]);
});

test('an accepted title hides no missing translation next to it', () => {
  assert.deepEqual(left([{ ...next, text: '次の確認へ' }]), ['次の確認へ']);
  assert.deepEqual(left([next, { text: '調査結果' }]), ['調査結果']);
  // The data of the open task is still taken away wherever the page quotes it.
  const data = ['残数の扱い'];
  assert.deepEqual(left([next, { text: 'Task: 残数の扱い' }], { data }), []);
  assert.deepEqual(left([next, { text: '依頼 残数の扱い' }], { data }), ['依頼 ']);
});

test('the page gives that button the title itself, without words of its own', () => {
  const path = '../../../apps/web/src/features/shell/workspace.tsx';
  const page = readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(page, /<Button\s+id="next-attention"[^>]*\stitle=\{next\.title\}/);
});
