import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blank, type Draft, settle } from '@/features/create/draft';
import { KindField } from '@/features/create/kind-field';
import { checkMode, kindsOf, othersNote } from '@/features/create/kinds';
import { OtherDrafts } from '@/features/create/other-drafts';
import { outcomeOf } from '@/features/create/outcome';
import { ContextPreview, ProjectSurvey, RegisteredContext, SurveyResult } from '@/features/create/preview';
import { SourcePicker, type Sources } from '@/features/create/sources';
import { StartSummary } from '@/features/create/start-summary';
import type { Sent, Unfinished } from '@/features/create/unfinished';
import { checkNote, follow } from '@/features/create/use-project';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, ProjectPreview, StageMaterial, TaskRow } from '@/lib/types';

const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。（）「」]/u;

afterEach(() => setLanguage('ja'));

const inEnglish = <T>(act: () => T): T => {
  setLanguage('en');
  try {
    return act();
  } finally {
    setLanguage('ja');
  }
};

/** 両方の言語で描画する。英語では、data に挙げた原文だけが日本語で残り、日本語に戻すと元の表示になる。 */
function both(element: () => ReactElement, data: string[] = []): { ja: string; en: string } {
  const render = () => renderToStaticMarkup(element());
  const ja = render();
  const en = inEnglish(render);
  let rest = en;
  for (const value of data) {
    assert.ok(ja.includes(value) && en.includes(value), value);
    rest = rest.replaceAll(value, '');
  }
  assert.doesNotMatch(rest, japanese);
  assert.equal(render(), ja);
  return { ja, en };
}

const includesAll = (html: string, parts: string[]) => {
  for (const part of parts) assert.ok(html.includes(part), part);
};
const valuesOf = (html: string) => [...html.matchAll(/ value="([^"]*)"/g)].map(([, value]) => value);
const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
const api = { get: unused, post: unused, text: unused };

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base'],
  backends: ['docker'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});
const catalog: Catalog = {
  projects: {
    memo: project({ source: 'notes' }),
    remote: project({ source: 'github', github: 'example/remote', source_paths: ['src'] }),
    stock: project(),
  },
  backends: { docker: { kind: 'docker', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const planOf = (change: Partial<Draft>) => settle(catalog, draft(change));

const row = (id: string, title: string): TaskRow => ({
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
  outputs: [1, 2].map((edition) => ({ ref: `${id}@${edition}`, kind: 'research' })),
});

const stage: StageMaterial = {
  rules: [{ source: 'team/AGENTS.md', text: '変更は小さくする' }],
  skills: { review: { source: 'team/review', text: '差分を読む', locked: true } },
  knowledge: { glossary: { source: 'team/decisions/shop/glossary.md', text: '用語集', locked: false } },
  references: { mcp: ['tracker', 'search'] },
};
const shop: ProjectPreview = {
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: { api: { repository: 'https://github.com/example/shop-api' } },
  },
  context: {
    digest: 'd'.repeat(64),
    stages: { plan: stage, implement: stage, review: { rules: [], skills: {} } },
    versions: [
      {
        name: 'team',
        origin: 'git',
        url: 'https://git.example.com/team/rules',
        ref: 'main',
        commit: 'b'.repeat(40),
        digest: 'd2',
      },
    ],
  },
};

test('規約の見出しと件数だけを切り替え、原文と、開閉する欄の数は変えない', () => {
  const { ja, en } = both(
    () => createElement(RegisteredContext, { preview: shop, orchestrated: true }),
    ['変更は小さくする', '差分を読む', '用語集', '店舗'],
  );
  includesAll(ja, ['2 工程に共通の本文', '使う工程 · 要件・設計、実装', '>観測<']);
  includesAll(en, [
    'Text shared by 2 stages',
    'Used in · Requirements and design, Implementation',
    '>Observation<',
    '1 rule · 1 skill · 1 document',
    'Project decision · shop · glossary',
    'Registered references · tracker, search',
    'review · Protected',
  ]);
  const sections = (html: string) => html.split('<details').length;
  assert.equal(sections(en), sections(ja));
});

test('規約の指定がない案内と、読み込み中の案内も英語で読める', () => {
  const shown = (context: string) =>
    both(() => createElement(ContextPreview, { api, project: 'stock', context, orchestrated: false })).en;
  assert.match(shown(''), /Rules are chosen to suit the environment/);
  assert.match(shown('base'), /Loading rules…/);
});

test('構成の調査は、件数の単複と文の区切りを英語に合わせ、サーバーの理由は変えない', () => {
  const survey = {
    commit: 'c'.repeat(40),
    files: 3,
    bytes: 1,
    tests: 1,
    languages: ['TypeScript'],
    backend: 'trial',
    candidates: ['node', 'web'],
    needs: [{ tool: 'node', version: '24', source: 'package.json' }],
    missing: { go: ['Go の版が違います'] },
  };
  const { en } = both(() => createElement(SurveyResult, { survey, environments: true }), ['Go の版が違います']);
  includesAll(en, [
    'TypeScript, 3 files, 1 possible test file, 0 CI definitions',
    'on backend trial · node, web',
    'node 24 (package.json)',
    'go is not suitable · Go の版が違います',
  ]);
  const props = { api, project: 'shop', target: 'api', backend: 'trial', environments: true };
  assert.match(
    both(() => createElement(ProjectSurvey, props)).en,
    /base branch of repository api\. Nothing is changed\. It also shows .* on backend trial\./,
  );
});

test('ほかの書きかけは、書いた題名と引き継ぐ成果の題名を訳さずに示す', () => {
  const entries: Unfinished[] = [
    { id: 1, origin: ['0123456789@2'], project: 'stock', draft: draft({ request: '在庫を直す' }) },
    { id: 2, origin: [], project: 'stock', draft: draft({ request: '後で書いた本文' }) },
    { id: 3, origin: [], project: '', draft: blank() },
  ];
  const sent: Sent = {
    key: 'k',
    input: { project: 'stock', title: '送った題名' },
    sending: false,
    unconfirmed: true,
  };
  const { en } = both(
    () =>
      createElement(OtherDrafts, {
        catalog,
        entries,
        sentOf: (id) => (id === 2 ? sent : undefined),
        rows: [row('0123456789', '前の調査')],
        onResume: () => {},
        onDiscard: () => {},
      }),
    ['在庫を直す', '送った題名', '前の調査'],
  );
  includesAll(en, [
    '3 drafts (submission not confirmed for 1)',
    'stock · from 前の調査 · 01234567 · r2',
    'Discard draft “送った題名”',
    'No text entered yet',
    'Project not chosen yet',
  ]);
});

test('参照する成果は、題名と選択肢の値を変えずに、操作と案内だけを切り替える', () => {
  const picker = (change: Partial<Sources>, refs = ['0123456789@2']) => {
    const rows = [row('0123456789', '前の調査')];
    const sources: Sources = { rows, project: 'stock', mode: '', error: '', loading: false, reload: () => {} };
    const props = { sources: { ...sources, ...change }, project: 'stock', refs, onChange: () => {} };
    return () => createElement(SourcePicker, props);
  };
  const { ja, en } = both(picker({}), ['前の調査']);
  includesAll(en, ['Referenced results', 'aria-label="Remove @1"', 'Add another result']);
  assert.deepEqual(valuesOf(en), valuesOf(ja));
  assert.ok(valuesOf(en).includes('0123456789@1'));
  assert.match(both(picker({}, []), ['前の調査']).en, /Use an earlier result \(optional\)/);
  assert.match(both(picker({ loading: true })).en, /role="status".*Checking the referenced results/);
  assert.match(both(picker({ error: 'Offline.' })).en, /could not be checked\. Offline\..*Load again/);
});

test('依頼すると起きることを、どの種類でも英語で示し、届かないものは約束しない', () => {
  const summary = (change: Partial<Draft>) => () =>
    createElement(StartSummary, {
      id: 'outcome',
      outcome: outcomeOf(catalog, draft(change), planOf(change)),
      waiting: '',
      limited: { id: 'limited', onShow: () => {} },
      simulated: null,
      recipients: null,
      drafting: null,
    });
  for (const name of ['stock', 'memo', 'remote'])
    for (const mode of planOf({ project: name }).modes) both(summary({ project: name, mode }));

  const outcome = (change: Partial<Draft>) =>
    inEnglish(() => outcomeOf(catalog, draft(change), planOf(change)));
  assert.equal(
    outcome({ project: 'remote', refs: ['a@1', 'a@2'] })?.reading,
    'Uses your request, rules, documents, 2 referenced results, and the source code of example/remote on GitHub (src).',
  );
  assert.equal(
    outcome({ project: 'memo' })?.reading,
    'Uses only your request, rules, and documents. No code is fetched.',
  );
  assert.match(outcome({})?.receiving ?? '', /development plan/);
  assert.doesNotMatch(outcome({ project: 'memo' })?.receiving ?? '', /development/);
  assert.match(outcome({ mode: 'plan' })?.receiving ?? '', /does not start until you approve/);
});

test('種類の選択は、言語を切り替えても値と選んだ状態を保つ', () => {
  const plan = planOf({ mode: 'research' });
  const render = () =>
    renderToStaticMarkup(
      createElement(KindField, { id: 'mode', plan, lost: '', invalid: false, onChange: () => {} }),
    );
  const ja = render();
  const en = inEnglish(render);
  includesAll(en, ['>Kind of task</legend>', '>Other kinds</span>', '>Specify the kind</label>']);
  assert.deepEqual(valuesOf(en), valuesOf(ja));
  const picked = (html: string) => html.match(/<(?:input|option)[^>]* (?:checked|selected)=""[^>]*>/g);
  assert.equal(picked(ja)?.length, 2);
  assert.deepEqual(picked(en), picked(ja));
  assert.equal(
    inEnglish(() => othersNote(kindsOf(plan))),
    'Specify another kind of task, for example: research only, epic draft, direct implementation.',
  );
});

test('出したままの案内も、言語を切り替えると今の言語で読める', () => {
  const problem = checkMode({ mode: 'plan' }, planOf({ project: 'memo' }));
  assert.match(problem?.message ?? '', /^選んでいた「.+」は、このプロジェクトでは今は使えません/);
  assert.match(
    inEnglish(() => problem?.message ?? ''),
    /cannot be used with this project right now/,
  );

  const look = { changes: [], reload: () => {} };
  for (const state of [{ loading: true }, { loading: false, preview: shop }])
    assert.doesNotMatch(inEnglish(() => checkNote({ ...look, ...state })) ?? '', japanese);
});

test('変更点は、比べた内容を残して、表示する時の言語で作り直せるようにする', () => {
  const first = follow(null, { key: 'shop#0', project: 'shop', preview: shop });
  assert.equal(first.compared, undefined);
  const next = { ...shop, preview: 'p2', url: 'https://github.com/example/shop-next' };
  const moved = follow(first, { key: 'shop#1', project: 'shop', preview: next });
  assert.equal(moved.changes.length, 1);
  assert.deepEqual(moved.compared, [shop, next]);
  // 読み直しに失敗したら、前の変更点を今の内容の変更点として示さない。
  const failed = follow(moved, { key: 'shop#2', project: 'shop', error: new Error('offline') });
  assert.deepEqual([failed.changes, failed.compared, failed.seen], [[], undefined, next]);
});
