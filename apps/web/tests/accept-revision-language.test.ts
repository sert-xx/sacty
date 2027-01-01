import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Dialog } from '@/components/ui/dialog';
import { AcceptDialog } from '@/features/actions/accept-dialog';
import type { ActionSession } from '@/features/actions/action-form';
import { followUpFacts } from '@/features/detail/model';
import { setLanguage } from '@/lib/locale';
import type { Detail, Task } from '@/lib/types';

/** 和文の文字と、全角の空白、句読点、括弧。 */
const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;

function inEnglish<T>(run: () => T): T {
  setLanguage('en');
  try {
    return run();
  } finally {
    setLanguage('ja');
  }
}

const task = (overrides: Partial<Task>): Task => ({
  id: 'task-a',
  revision: 8,
  state: 'ready',
  stage: 'decide',
  input: {
    project: 'sample',
    title: 'Fix the stock display',
    request: 'Show stock per shelf',
    mode: 'quick',
    context: 'shared',
    backend: 'local',
    lenses: [],
  },
  created: 0,
  updated: 0,
  base: 'a'.repeat(40),
  branch: 'main',
  demo: false,
  excluded: 0,
  agent_names: { implement: 'writer', observe: 'observer', decide: 'judge' },
  context_digest: 'context-a',
  candidate: {
    id: 'candidate-a',
    digest: 'digest-a',
    paths: ['src/a.ts'],
    added: 1,
    deleted: 0,
    summary: 'Added the unit',
  },
  reworks: 0,
  max_reworks: 2,
  retries: 0,
  runs: 1,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  ...overrides,
});

const event = (revision: number, kind: string, detail: string) => ({ revision, at: 0, kind, detail });

/** 修正の指示と一緒に残る控え。名前の番号は、指示を送る前の版。 */
const direction = (revision: number, answer: string) => ({
  [`direction-${String(revision - 1).padStart(8, '0')}`]: { question: '修正の依頼', answer, revision },
});

const unused = () => assert.fail('描画だけで呼ばれた');

/** 承認の画面を開いたときの全体と、指摘と返答の行。 */
function opened(view: Detail) {
  const session: ActionSession = {
    api: { get: unused, post: unused, text: unused },
    detail: view,
    busy: false,
    run: unused,
    settle: unused,
    refresh: unused,
    close: unused,
    leave: unused,
  };
  const html = renderToStaticMarkup(createElement(Dialog, null, createElement(AcceptDialog, { session })));
  const rows = [...html.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/gs)].map(
    ([, name, value]) => [name, value] as const,
  );
  return { html, rows };
}

/** 詳細画面の行。版の比較は、承認の画面では行ではなく先頭の文で示す。 */
function shownInDetail(view: Detail) {
  const scope = ['確認範囲', 'Scope to review'];
  const facts = followUpFacts(view);
  return {
    compared: facts.find(([name]) => scope.includes(name))?.[1],
    rows: facts.filter(([name]) => !scope.includes(name)),
  };
}

function assertSameAsDetail(view: Detail) {
  const { html, rows } = opened(view);
  const expected = shownInDetail(view);
  assert.ok(html.includes(`<p>${expected.compared}</p>`), expected.compared);
  assert.deepEqual(rows, expected.rows);
}

test('承認の画面でも、版の比較と指摘を、詳細画面と同じ内容と今の言語で示す', () => {
  const summary = '修正依頼（r5）時の版から、変わったファイル 1 件、外れたファイル 1 件です。';
  const view: Detail = {
    task: task({
      answers: { ...direction(3, 'Exclude Saturdays.'), ...direction(5, 'Show the unit.') },
      revision_paths: ['src/a.ts', 'src/b.ts'],
    }),
    history: [],
    actions: ['accept'],
    decision: { verdict: 'pass' },
    exchange: {
      origin: event(3, 'revise', '修正を依頼しました。Exclude Saturdays.'),
      asked: event(5, 'revise', '修正を依頼しました。修正先　src/a.ts、src/b.ts。Show the unit.'),
      latest: event(6, 'candidate', 'Added the unit'),
    },
    revised: {
      summary,
      facts: { revision: 5, comparison: 'different', checks: 'renewed' },
      changed: ['src/a.ts'],
      dropped: ['src/c.ts'],
    },
  };
  const before = structuredClone(view);

  assertSameAsDetail(view);
  const ja = opened(view);
  assert.ok(ja.html.includes(`<p>${summary}</p>`));
  assert.equal(new Map(ja.rows).get('最新の指摘'), 'r5　修正先　src/a.ts、src/b.ts　Show the unit.');

  inEnglish(() => {
    assertSameAsDetail(view);
    const { html, rows } = opened(view);
    assert.match(
      html,
      /<p>Compared with the version at change request r5: 1 file changed, 1 file no longer in the diff\. Verification ran after the request\.<\/p>/,
    );
    const facts = new Map(rows);
    assert.equal(facts.get('Original change request'), 'r3 · Exclude Saturdays.');
    assert.equal(
      facts.get('Latest change request'),
      'r5 · Files to change: src/a.ts, src/b.ts · Show the unit.',
    );
    assert.doesNotMatch(html, japanese);
  });
  assert.deepEqual(view, before);
});

test('出所を確かめられない記録と、項目を返さない以前のサーバーの文は、原文のまま示す', () => {
  const summary = '修正依頼（r5）時の版と同じ内容です。';
  const by = { id: 'u1', name: '山田', source: 'local' };
  const withRecord = (detail: string): Detail => ({
    task: task({}),
    history: [],
    actions: ['accept'],
    decision: { verdict: 'pass' },
    exchange: { asked: { ...event(5, 'revise', detail), by }, latest: event(6, 'candidate', '単位を足した') },
    revised: { summary },
  });
  const saved = '修正を依頼しました。修正先　src/a.ts。単位も表示する';
  const cases: [detail: string, ja: string, en: string][] = [
    [saved, `r5　${saved}`, `r5 · Saved record: ${saved}`],
    ['残数が空欄です', 'r5　残数が空欄です', 'r5 · 残数が空欄です'],
  ];
  for (const [detail, ja, en] of cases) {
    const view = withRecord(detail);
    assertSameAsDetail(view);
    assert.equal(new Map(opened(view).rows).get('最新の指摘'), ja);
    inEnglish(() => {
      assertSameAsDetail(view);
      const { html, rows } = opened(view);
      const facts = new Map(rows);
      assert.ok(html.includes(`<p>${summary}</p>`));
      assert.equal(facts.get('Latest change request'), en);
      assert.equal(facts.get('Requested by'), '山田');
      assert.equal(facts.get('Reply'), '単位を足した');
    });
  }
});
