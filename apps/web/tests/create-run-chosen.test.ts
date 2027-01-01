// 閉じた選択欄は長い文を途中で切るので、指定した作業環境の名前、タグ、digest を、欄の中で折り返して一度だけ示すこと。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blank, type Draft, settle, toInput } from '@/features/create/draft';
import { SelectField } from '@/features/create/fields';
import { RunFields } from '@/features/create/run-fields';
import type { RunImage } from '@/features/create/runs';
import { type Locale, setLanguage } from '@/lib/locale';
import type { Catalog } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const long = `storefront-${'checkout-'.repeat(8)}node`;
const longTag = `24-${'bookworm-'.repeat(8)}slim`;
const sample: RunImage = { name: 'sample', tag: '1', preview: 'p-sample' };
const images: Record<string, RunImage> = {
  node: { name: 'node', tag: '24', preview: 'p-short' },
  'node-24': { name: 'node', tag: '24', digest: '5ac75ac75ac7', preview: 'p-node' },
  [long]: { name: 'node', tag: longTag, preview: 'p-long' },
  sample,
};
const catalog: Catalog = {
  projects: {
    stock: {
      preview: 'p1',
      environments: Object.keys(images),
      runs: {
        docker: { preview: 'all', environments: images },
        edge: { preview: 'edge', environments: { sample }, missing: { 'node-24': '未登録', [long]: '未登録' } },
      },
      pages: [],
      source: '',
      branch: 'main',
      github: 'example/stock',
      contexts: ['base'],
      backends: ['docker', 'edge'],
      source_paths: [],
      allowed_paths: [],
      max_files: 0,
      max_lines: 0,
    },
  },
  backends: {
    docker: { kind: 'docker', demo: false, demo_environments: ['sample'] },
    edge: { kind: 'kubernetes', demo: false },
  },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};

function look(change: Partial<Draft>, language: Locale = 'ja') {
  setLanguage(language);
  const draft: Draft = { ...blank(), project: 'stock', request: '直す', ...change };
  const plan = settle(catalog, draft);
  const html = renderToStaticMarkup(
    createElement(RunFields, {
      catalog,
      draft,
      plan,
      pending: false,
      mark: (name) => ({ id: name, name, invalid: false, describedBy: undefined }),
      noteId: 'run',
      onChange: () => {},
    }),
  );
  return { html, sent: toInput(catalog, draft, plan) };
}

/** 選択欄に重ね、省かずに折り返す行。 */
const lines = (html: string): string[] =>
  [
    ...html
      .replace(/<select.*?<\/select>/g, '')
      .matchAll(/<p(?: aria-hidden="true")? class="([^"]*)">([^<]*)<\/p>/g),
  ]
    .filter(([, style]) => style.includes('wrap-anywhere') && !/truncate|line-clamp|hidden|sr-only/.test(style))
    .map(([, , text]) => text);

const classOf = (html: string, tag: RegExp): string[] =>
  (/class="([^"]*)"/.exec(tag.exec(html)?.[0] ?? '')?.[1] ?? '').split(' ');
const cell = ['col-start-1', 'row-start-2'];
const clear = '[-webkit-text-fill-color:transparent]';
/** 閉じた選択欄の文字を消しているか。 */
const cleared = (html: string, name = 'environment'): boolean =>
  classOf(html, new RegExp(`<select[^>]*name="${name}"[^>]*>`)).includes(clear);

test('指定した作業環境の名前、タグ、digest を、長さと言語によらず、欄の中で省かずに一度だけ示す', () => {
  const cases: [name: string, label: string][] = [
    ['node', 'node · node:24'],
    ['node-24', 'node-24 · node:24 · sha256:5ac75ac75ac7…'],
    [long, `${long} · node:${longTag}`],
  ];
  for (const language of ['ja', 'en'] as const)
    for (const [name, label] of cases) {
      const { html, sent } = look({ environment: name }, language);
      assert.deepEqual(lines(html), [label]);
      // 閉じた欄の文字を消し、同じ場所に重ねる。高さは固定せず、重ねた行に合わせる。
      assert.ok(cleared(html));
      const select = classOf(html, /<select[^>]*name="environment"[^>]*>/);
      const line = classOf(html, /<p aria-hidden="true"[^>]*>/);
      for (const place of cell) assert.ok(select.includes(place) && line.includes(place));
      assert.ok(select.includes('h-full') && !select.includes('h-9'));
      // 重ねた行は操作を遮らず、開いた一覧の文字は消さない。
      assert.ok(line.includes('pointer-events-none'));
      assert.ok(select.includes('*:[-webkit-text-fill-color:currentcolor]'));
      assert.equal(cleared(html, 'backend'), false);
      // 選択肢の値と文、欄の説明、送る内容は変えない。
      assert.ok(html.includes(`<option value="${name}" selected="">${label}</option>`));
      assert.match(html, /<select[^>]*name="environment"[^>]*aria-describedby="run"/);
      assert.deepEqual([sent.environment, sent.run], [name, images[name].preview]);
      // どの欄のものか分かるよう、次の欄より前に置く。
      const places = ['name="environment"', `>${label}</p>`, 'name="backend"', 'id="run"'];
      const positions = places.map((place) => html.indexOf(place));
      assert.ok(positions.every((position, index) => position > (positions[index - 1] ?? 0)));
    }
});

test('デモ応答を使うことと、今は使えないことも、選択欄と同じ文で示す', () => {
  assert.deepEqual(lines(look({ environment: 'sample' }).html), ['sample（デモ応答） · sample:1']);
  const lost = { environment: 'node-24', backend: 'edge' };
  assert.deepEqual(lines(look(lost).html), ['node-24（今は使えません）']);
  assert.deepEqual(lines(look(lost, 'en').html), ['node-24 (cannot be used right now)']);
});

test('自動選択の間は、指定した作業環境の行を出さず、選択欄の文字をそのまま見せる', () => {
  const { html, sent } = look({});
  assert.deepEqual(lines(html), []);
  assert.equal(cleared(html), false);
  assert.equal(sent.environment, undefined);
});

test('重ねる文が見つからない値では、選択欄の文字を消さない', () => {
  const html = renderToStaticMarkup(
    createElement(SelectField, {
      id: 'environment',
      name: 'environment',
      label: '作業環境',
      value: 'gone',
      options: [['node', 'node · node:24']],
      whole: true,
      onChange: () => {},
    }),
  );
  assert.deepEqual(lines(html), []);
  assert.equal(cleared(html), false);
});
