import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourcePicker, type Sources } from '@/features/create/sources';
import type { TaskRow } from '@/lib/types';

const row = (id: string, title: string, editions: number[]): TaskRow => ({
  id,
  title,
  project: 'stock',
  issue: 0,
  stage: 'respond',
  state: 'delivered',
  updated: 0,
  revision: 1,
  demo: false,
  backend: 'docker',
  mode: 'research',
  has_plan: false,
  reworks: 0,
  outputs: editions.map((edition) => ({ ref: `${id}@${edition}`, kind: 'research' })),
});

const render = (rows: TaskRow[], refs: string[]) => {
  const sources: Sources = { rows, project: 'stock', mode: '', error: '', loading: false, reload: () => {} };
  return renderToStaticMarkup(
    createElement(SourcePicker, { sources, project: 'stock', refs, onChange: () => {} }),
  );
};

test('参照する成果は、題名の長さや一覧の有無によらず、省かない場所に識別番号と版番号を示す', () => {
  const long = '題'.repeat(180);
  const html = render([row('0123456789', long, [11, 12])], ['0123456789@12', 'fedcba9876@3']);
  const items = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, body]) => body);
  const shown = items.map((item) => {
    const text = item.slice(0, item.indexOf('<button'));
    const parts =
      /<span class="[^"]*line-clamp-\d[^"]*">([^<]*)<\/span><span class="([^"]*)">([^<]*)<\/span>/.exec(text);
    assert.ok(parts, '題名と版が分かれていません');
    const [, title, style, edition] = parts;
    assert.doesNotMatch(style, /truncate|line-clamp|hidden|sr-only/);
    // 題名と版をまとめて省くと、狭い画面で版が消える。
    assert.doesNotMatch(text, /truncate/);
    return [title, edition];
  });
  assert.deepEqual(shown, [
    [long, '01234567 · r12'],
    ['参照資料', 'fedcba98 · r3'],
  ]);
  assert.ok(items.every((item, index) => item.includes(`aria-label="@${index + 1} を外す"`)));
  // 追加の選択肢は、題名と版を 1 行で示す。
  assert.match(html, new RegExp(`<option value="0123456789@11">${long} · 01234567 · r11</option>`));
});
