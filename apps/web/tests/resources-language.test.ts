import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { type Api, ApiError, type RequestOptions } from '@/lib/api';
import { type Locale, setLanguage, text } from '@/lib/locale';
import type { Artifact, Catalog, Detail, FeedbackMode, Journal, PagePreview, Recollection } from '@/lib/types';
import { TaskResources } from '../src/features/resources';
import { ArtifactBody, PageBody } from '../src/features/resources/artifact';
import {
  type CarriedScope,
  type Failure,
  failureText,
  feedbackHelp,
  pageState,
  recordFacts,
} from '../src/features/resources/model';
import { ReleaseChecks } from '../src/features/resources/pages';
import { type Records, RecordsSection } from '../src/features/resources/records';
import {
  createProposal,
  previewProposal,
  publishPage,
  requestStudy,
  sendFeedback,
} from '../src/features/resources/requests';
import type { ProposalSource } from '../src/features/resources/types';

const japanese = /[ぁ-んァ-ヶ一-龠、。（）「」：]/;
const nothing = () => undefined;
const idle = () => Promise.resolve();

function speaking<T>(language: Locale, work: () => T): T {
  setLanguage(language);
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

/**
 * 原文のまま出る値を確かめて除く。残りに日本語があれば、訳していない製品の文。
 * 開くまで描画されないダイアログの文は、untranslated.test.ts がソースで確かめる。
 */
function assertEnglish(html: string, data: string[]): void {
  const rest = data.reduce((current, value) => {
    assert.ok(current.includes(value), `${value} がありません`);
    return current.replaceAll(value, '');
  }, html);
  assert.equal(japanese.exec(rest)?.[0], undefined, rest);
}

interface Sent {
  path: string;
  body: unknown;
  options: RequestOptions | undefined;
}

function fakeApi(reply: () => unknown = () => ({})): { api: Api; sent: Sent[] } {
  const sent: Sent[] = [];
  const api: Api = {
    async get<T>() {
      return reply() as T;
    },
    async post<T>(path: string, body: unknown, options?: RequestOptions) {
      sent.push({ path, body, options });
      return reply() as T;
    },
    async text() {
      throw new Error('この画面では使わない通信です');
    },
  };
  return { api, sent };
}

const version = {
  name: 'team',
  github: 'example/rules',
  ref: 'refs/heads/main',
  commit: 'a'.repeat(40),
  digest: 'b'.repeat(64),
};
const receipt = { id: '81', version: '1', edition: 'e1', text_hash: '', body_hash: '', target: 'guide' };
const pending = { target: 'guide', ref: 'task-a@4', revision: 7, preview: 'token', edition: 'e1' };

const view: Detail = {
  task: {
    id: 'task-a',
    revision: 7,
    state: 'delivered',
    stage: 'respond',
    input: {
      project: 'stock',
      title: '残数を案内する',
      request: '',
      mode: 'page',
      context: 'shared',
      backend: 'docker',
      lenses: [],
      from: ['task-s@1'],
    },
    created: 0,
    updated: 0,
    base: 'base',
    branch: 'main',
    demo: false,
    excluded: 0,
    agent_names: {},
    context_digest: 'context',
    context_versions: [version],
    reworks: 0,
    max_reworks: 2,
    retries: 0,
    runs: 1,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    study: { ref: 'decision-1', fingerprint: '' },
    outputs: [{ ref: 'task-a@4', kind: 'page', digest: 'digest', title: '残数の読み方' }],
    page_results: [
      { ...receipt, ref: 'task-a@3', url: 'http://127.0.0.1:4100/page' },
      { ...receipt, ref: 'task-a@4', url: `https://www.notion.so/${'a'.repeat(32)}` },
    ],
    knowledge_prs: [
      {
        revision: 6,
        layer: 'team',
        name: 'floor',
        ref: 'answer-plan',
        edition: 'task-a@4',
        base: 'base',
        commit: 'commit',
        url: 'https://github.com/example/rules/pull/3',
      },
    ],
  },
  source_changes: [
    {
      ref: 'task-s@1',
      latest: 'task-s@2',
      status: 'compared',
      before: { kind: 'research', base: 'base', summary: '以前の要約' },
      after: { kind: 'research', base: 'base', summary: '改めた要約', correction: '返品を除く' },
      quotes: [
        { source: '@1', quote: '残数は三つ', fact: '', line: 3, position: 'moved', new_line: 5 },
        { source: '@1', quote: '負の数もある', fact: '', position: 'missing', used_by: 'task-t@1' },
      ],
    },
  ],
  history: [],
  actions: [],
  decision: { verdict: 'pending' },
};

const catalog: Catalog = {
  projects: {
    stock: {
      environments: [],
      pages: ['guide'],
      source: '',
      branch: 'main',
      github: '',
      contexts: ['shared'],
      backends: ['docker'],
      source_paths: [],
      allowed_paths: [],
      max_files: 0,
      max_lines: 0,
    },
  },
  backends: {},
  context: 'shared',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 2,
  orchestrator: 'claude',
  manage: true,
  git_profiles: [],
};

const journal = (rest: Partial<Journal> = {}): Journal => ({
  id: 'task-a',
  project: 'stock',
  base: 'base',
  revision: 12,
  context: 'shared',
  context_digest: 'context',
  context_versions: [version],
  backend: 'docker',
  entries: [],
  ...rest,
});

const tab = (detail: Detail, settings = catalog) =>
  renderToStaticMarkup(
    createElement(TaskResources, {
      api: fakeApi().api,
      detail,
      catalog: settings,
      notify: nothing,
      refresh: nothing,
      select: nothing,
      onNew: nothing,
    }),
  );

function recordsView(state: Partial<Records>): string {
  const records: Records = {
    query: '',
    setQuery: nothing,
    results: null,
    record: null,
    busy: false,
    error: '',
    search: idle,
    open: idle,
    reload: idle,
    back: nothing,
    studyKey: () => 'key-1',
    ...state,
  };
  return renderToStaticMarkup(
    createElement(RecordsSection, {
      api: fakeApi().api,
      records,
      recipients: [],
      task: view.task,
      anchor: { current: null },
      manage: true,
      notify: nothing,
      refresh: nothing,
      select: nothing,
      onPropose: nothing,
    }),
  );
}

test('関連情報を英語で示し、成果の題名、要約、引用は変えない', () => {
  const html = speaking('en', () => tab(view));
  assertEnglish(html, ['残数の読み方', '以前の要約', '改めた要約', '返品を除く', '残数は三つ', '負の数もある']);
  for (const words of [
    'User-facing pages',
    'Knowledge proposals',
    'Result sharing',
    'Search past decisions and evidence',
    'New task from this result',
    'Newer versions available · 1 source',
    'Line 3 → Moved to line 5',
  ]) {
    assert.ok(html.includes(words), words);
  }
});

test('反映できない理由を英語でも分け、反映できる条件は言語で変えない', () => {
  const states = () => [
    pageState(view, catalog),
    pageState(view, { ...catalog, projects: {} }),
    pageState(
      {
        ...view,
        task: {
          ...view.task,
          definition: { url: 'git@github.com:example/stock.git', commit: 'a', digest: 'b' },
        },
      },
      { ...catalog, projects: {}, registered: { stock: { url: 'git@github.com:example/stock.git' } } },
    ),
    pageState({ ...view, source_warning: 'check' }, catalog),
    pageState({ ...view, task: { ...view.task, page_pending: pending } }, catalog),
  ];
  const kinds = states().map(({ kind }) => kind);
  assert.deepEqual(kinds, ['ready', 'blocked', 'blocked', 'blocked', 'pending']);
  const english = speaking('en', states);
  assert.deepEqual(
    english.map(({ kind }) => kind),
    kinds,
  );
  const reasons = english.flatMap((state) => (state.kind === 'blocked' ? [state.reason] : []));
  assert.equal(new Set(reasons).size, 3);
  for (const reason of reasons) assert.doesNotMatch(reason, japanese);
});

test('英語の案内でも、公開先のページに載る「資料版」の表記で探せる', () => {
  const props = { pending, stopped: false, absent: false, onStopped: nothing, onAbsent: nothing };
  const checks = speaking('en', () => renderToStaticMarkup(createElement(ReleaseChecks, props)));
  assertEnglish(checks, ['資料版 e1']);
  assert.match(checks, /the trash for “資料版 e1” and confirmed that it is nowhere/);
  assert.match(checks, /If anything is unclear, do not release the hold/);
  assert.equal(checks.match(/type="checkbox"/g)?.length, 2);
  assert.doesNotMatch(checks, /checked=""/);

  const page = { title: 'ご利用ガイド', intro: 'はじめに', sections: [] };
  const body = speaking('en', () => renderToStaticMarkup(createElement(PageBody, { page, edition: 'e1' })));
  assertEnglish(body, ['ご利用ガイド', 'はじめに', '資料版 e1']);
});

test('成果の根拠、条件、人の補足は、英語の見出しの下に原文のまま出す', () => {
  const artifact: Artifact = {
    ref: 'task-s@1',
    base: 'base',
    title: '在庫を調べる',
    request: '残数を案内する',
    criteria: ['負の数を出さない'],
    corrections: [{ question: 'どの画面', answer: '商品一覧', revision: 2 }],
    from: ['task-r@1'],
    content: {
      reason: '一覧を優先',
      answer: '三つあります',
      evidence: [
        { source: '@request', quote: '残数は三つ', fact: '原文に記載', line: 3, criterion: 1 },
        ...['二', '三', '四', '五'].map((number) => ({ source: '@1', quote: number, fact: number })),
      ],
      assumptions: ['日次で更新'],
      unknowns: ['返品の扱い'],
    },
  };
  const html = speaking('en', () =>
    renderToStaticMarkup(createElement(ArtifactBody, { artifact, onOpen: nothing })),
  );
  assertEnglish(html, [
    '在庫を調べる',
    '残数を案内する',
    '負の数を出さない',
    'どの画面',
    '商品一覧',
    '一覧を優先',
    '三つあります',
    '残数は三つ',
    '原文に記載',
    '日次で更新',
    '返品の扱い',
    ...['二', '三', '四', '五'],
  ]);
  assert.match(html, /Request and added input · line 3/);
  assert.match(html, /Show 1 more item of evidence/);
});

test('記録の検索、原文、追記、知識案の依頼を英語で示し、入力した検索語と記録は変えない', () => {
  const entry: Recollection = {
    ref: 'check-3-1',
    kind: 'check',
    title: '検証 1',
    text: '残数が負',
    past: true,
    command: ['node', '--test'],
    actions: ['watch', 'withdraw'],
    notes: [{ revision: 4, ref: 'check-3-1', mode: 'watch', reason: '再び出た' }],
    criteria: ['負の数を出さない'],
    candidate_id: 'c1',
  };
  const opened = journal({ entries: [entry], study_trial: 'task-a@4', study_quote: '抜き書き' });
  const html = speaking('en', () => recordsView({ query: '残り', record: opened }));
  assertEnglish(html, ['検証 1', '残数が負', '再び出た', '負の数を出さない', '抜き書き', '残り']);
  assert.match(html, /check-3-1 · Earlier version · Track recurrence/);

  const page = journal({ entries: [entry], unavailable: ['x', 'y'], next: 60 });
  const list = speaking('en', () => recordsView({ results: { query: '', offset: 30, journal: page } }));
  assertEnglish(list, ['検証 1', '残数が負']);
  assert.match(list, /Some records could not be verified: x, y/);

  const values = () => recordFacts(opened, { ...entry, image: 'image' }).map(([, value]) => value);
  assert.deepEqual(speaking('en', values), values());
});

test('追記の影響の説明は、英語では文の間を空け、段階ごとの違いを保つ', () => {
  const modes: FeedbackMode[] = ['watch', 'withdraw', 'reject', 'clear'];
  const scopes: (CarriedScope | undefined)[] = [true, false, 'pull', undefined];
  const paths = ['task', 'pull', 'none', undefined] as const;
  const variants = () =>
    modes.map((mode) => scopes.flatMap((scope) => paths.map((path) => feedbackHelp(mode, scope, path))));
  const english = speaking('en', variants);
  for (const help of english.flat()) {
    assert.doesNotMatch(help, japanese);
    assert.doesNotMatch(help, /\.[A-Z]| {2}/);
    assert.match(help, /^[A-Z].*\.$/);
  }
  const kinds = (all: string[][]) => all.map((helps) => new Set(helps).size);
  assert.deepEqual(kinds(english), kinds(variants()));
  assert.match(
    speaking('en', () => feedbackHelp('reject', false, 'pull')),
    /same PR cannot be fixed until sharing is resumed.*do not reject it/,
  );
});

test('表示中の失敗は切り替えた言語で読め、サーバーが返した理由は変えない', async () => {
  const failed = async (work: () => Promise<unknown>): Promise<Failure> => {
    try {
      await work();
    } catch (cause) {
      return { cause };
    }
    return assert.fail('失敗しませんでした');
  };
  const { api, sent } = fakeApi();
  const empty = await failed(() => sendFeedback(api, journal(), 'decision-1', 'watch', ' '));
  assert.equal(sent.length, 0);
  assert.equal(failureText(empty), '理由を入力してください。');
  assert.equal(
    speaking('en', () => failureText(empty)),
    'Enter a reason.',
  );

  const lost = { cause: new ApiError(0, text('応答なし', 'No response')) };
  assert.equal(failureText(lost), '応答なし');
  assert.equal(
    speaking('en', () => failureText(lost)),
    'No response',
  );

  const refused = { cause: new ApiError(409, '内容が更新されています') };
  assert.equal(
    speaking('en', () => failureText(refused)),
    '内容が更新されています',
  );
  assert.equal(failureText(null), '');
});

test('送る内容は、画面の言語で変わらない', async () => {
  const source: ProposalSource = {
    task: 'task-a',
    revision: 7,
    project: 'stock',
    context: 'shared',
    versions: [version],
    decision: { ref: 'answer-plan', original: '0と表示する' },
  };
  const draft = { layer: 'team', name: 'floor', when: '一覧', rule: '0と表示する' };
  const preview: PagePreview = {
    target: 'guide',
    ref: 'task-a@4',
    revision: 7,
    preview: 'token',
    action: 'create',
    provider: 'confluence',
    origin: 'https://example.atlassian.net',
    parent: '42',
    document: { title: 'ご利用ガイド', intro: '', sections: [] },
    edition: 'e1',
  };
  const requests = async () => {
    const { api, sent } = fakeApi();
    await sendFeedback(api, journal(), 'decision-1', 'reject', '条件の見落とし');
    await requestStudy(api, journal(), 'decision-1', '補足', 'key-1', []);
    await publishPage(api, 'task-a', preview);
    await previewProposal(api, source, draft, 'synthetic-admin-token');
    await createProposal(api, source, draft, 'token', 'synthetic-admin-token');
    return sent;
  };
  const usual = await requests();
  assert.equal(usual.length, 5);
  setLanguage('en');
  try {
    assert.deepEqual(await requests(), usual);
  } finally {
    setLanguage('ja');
  }
});
