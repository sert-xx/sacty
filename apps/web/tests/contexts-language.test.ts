import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Api } from '@/lib/api';
import { type Locale, read, setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, ProjectPreview } from '@/lib/types';
import { ProjectPanel } from '../src/features/contexts';
import { ContextEditor } from '../src/features/contexts/editor';
import { initialEditor, reduceEditor } from '../src/features/contexts/editor-state';
import { closeWarning, type Guard } from '../src/features/contexts/guard';
import {
  type ContextMaterial,
  draftProblem,
  type EditorData,
  stageViews,
} from '../src/features/contexts/model';
import { ProjectOverview } from '../src/features/contexts/overview';
import { Diff } from '../src/features/contexts/parts';
import { describeFailure, sentence, tokenFault } from '../src/features/contexts/requests';

const japanese = /[ぁ-んァ-ヶ一-龠、。（）]/;
const admin = 'synthetic-operator-token-for-test';

function speaking<T>(language: Locale, work: () => T): T {
  setLanguage(language);
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

/** 原文のまま出る値を確かめて除く。残りに日本語があれば、訳していない製品の文。 */
function withoutData(html: string, data: string[]): string {
  return data.reduce((rest, value) => {
    assert.ok(rest.includes(value), `${value} がありません`);
    return rest.replaceAll(value, '');
  }, html);
}

const stock: CatalogProject = {
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: 'example/stock',
  pr_first: true,
  contexts: ['base'],
  backends: ['docker'],
  source_paths: ['src', 'tests'],
  allowed_paths: [],
  max_files: 1,
  max_lines: 200,
};

const url = 'https://github.com/example/shop.git';
const catalog: Catalog = {
  projects: { 在庫: stock },
  registered: { shop: { url } },
  backends: { docker: { kind: 'docker', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: true,
  git_profiles: ['base'],
};

const preview = (change: Partial<ProjectPreview> = {}): ProjectPreview => ({
  url,
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p',
  recipients: [],
  definition: {
    name: 'Shop',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: {
      api: { repository: 'https://github.com/example/shop-api.git' },
      docs: { repository: 'https://git.example.org/shop/docs.git', branch: 'main' },
      secret: { repository: 'https://github.com/example/unpermitted.git' },
    },
  },
  local: ['api'],
  faults: { secret: { code: 'forbidden', message: '運用者が許可を追加してください' } },
  read_only: { docs: { code: 'forbidden', message: '合う作業環境がありません' } },
  pr_first: { api: 'example/shop-api' },
  ...change,
});

const overview = (value: ProjectPreview) =>
  renderToStaticMarkup(
    createElement(ProjectOverview, {
      catalog,
      project: 'shop',
      look: { preview: value, loading: false, reload: () => {} },
    }),
  );

test('英語でも、プロジェクトの名前とパスを変えず、通信も管理トークンの入力欄も増やさない', () => {
  const calls: string[] = [];
  const refuse = async (path: string): Promise<never> => {
    calls.push(path);
    throw new Error('通信しません');
  };
  const api: Api = { get: refuse, post: refuse, text: refuse };
  const html = speaking('en', () =>
    renderToStaticMarkup(
      createElement(ProjectPanel, {
        api,
        catalog,
        notify: () => {},
        refresh: () => {},
        onGuard: () => {},
      }),
    ),
  );
  assert.match(html, /Overview.*Current rules.*For operators.*Edit Git rules.*Project settings/);
  assert.match(html, /<option value="在庫" selected="">在庫<\/option>/);
  assert.match(html, /Local Git on the server · main/);
  assert.match(html, /src, tests/);
  assert.match(html, /1 file, 200 lines added and deleted in total/);
  assert.match(html, /draft PR in example\/stock/);
  assert.doesNotMatch(withoutData(html, ['在庫']), japanese);
  assert.doesNotMatch(html, /type="password"|Admin token/);
  assert.deepEqual(calls, []);
});

test('英語でも、サーバーの説明は原文のまま示し、使えない対象を使えるとは書かない', () => {
  const faults = ['運用者が許可を追加してください', '合う作業環境がありません'];
  const html = speaking('en', () => overview(preview()));
  assert.match(html, /Research and development.*Consultation and research only.*Currently unavailable/);
  assert.match(html, /<summary[^>]*>Local Git on the server · default branch<\/summary>/);
  assert.match(html, /shop-api\.git \(not fetched directly from here\)/);
  assert.match(html, /Code cannot be changed/);
  assert.doesNotMatch(html, /example\/unpermitted/);
  assert.doesNotMatch(withoutData(html, faults), japanese);

  const stops = [{ message: 'AI の接続先がありません', reasons: ['認証が必要です'] }];
  const stopped = speaking('en', () => overview(preview({ stops, warnings: ['古い形式です'] })));
  assert.match(stopped, /Some tasks are not accepted right now/);
  assert.match(stopped, /1 thing to know/);
  assert.doesNotMatch(stopped, /Research and development/);
  const messages = ['AI の接続先がありません', '認証が必要です', '古い形式です'];
  assert.doesNotMatch(withoutData(stopped, [...faults, ...messages]), japanese);
});

test('規約の編集を開く画面を英語で示す', () => {
  const refuse = async (): Promise<never> => {
    throw new Error('通信しません');
  };
  const html = speaking('en', () =>
    renderToStaticMarkup(
      createElement(ContextEditor, {
        api: { get: refuse, post: refuse },
        profiles: ['base'],
        notify: () => {},
        refresh: () => {},
        onGuard: () => {},
        onGit: () => {},
      }),
    ),
  );
  assert.match(html, /Open rules to edit.*Admin token.*separate from the connection token.*Open rules/);
  assert.doesNotMatch(html, japanese);
});

test('言語を替えても、編集中の本文と最新の本文を変えず、残した案内だけを読み替える', () => {
  const data = (body: string): EditorData => ({
    layers: [{ name: 'team', ref: 'refs/heads/main', write: 'direct' }],
    documents: [
      {
        version: { name: 'team', ref: 'refs/heads/main', commit: 'b'.repeat(40), digest: 'd' },
        files: { 'README.md': body },
      },
    ],
  });
  let state = reduceEditor(initialEditor('team'), { type: 'opened', data: data('旧') });
  state = reduceEditor(state, { type: 'text', text: '自分の変更' });
  state = reduceEditor(state, { type: 'reread', data: data('ほかの変更') });
  assert.match(read(state.notice), /ほかの変更が入っています/);
  assert.match(
    speaking('en', () => read(state.notice)),
    /Compare your content with the latest version/,
  );
  assert.deepEqual([state.text, state.latest], ['自分の変更', 'ほかの変更']);
});

test('失敗を残したまま言語を替えると案内だけが替わり、サーバーの文は原文のまま残る', () => {
  const failure = (status: number, message: string) => Object.assign(new Error(message), { status });
  const denied = describeFailure(failure(403, '許可がありません'), 'check');
  assert.equal(denied.message, '許可がありません。管理トークンを入力し直してください。');
  assert.equal(
    speaking('en', () => denied.message),
    '許可がありません。 Enter the admin token again.',
  );
  const lost = describeFailure(new TypeError(`invalid header ${admin}`), 'save');
  const message = speaking('en', () => lost.message);
  assert.match(message, /Could not confirm whether your changes were saved/);
  assert.ok(!message.includes(admin));
  assert.deepEqual([lost.stale, lost.denied], [true, false]);

  assert.equal(sentence('Refused.'), 'Refused.');
  assert.equal(
    speaking('en', () => sentence('Refused')),
    'Refused.',
  );
});

test('入力の誤りと閉じる前の警告を英語で伝え、入力した値を含めない', () => {
  const english = (value: Parameters<typeof read>[0]) => speaking('en', () => read(value));
  assert.match(english(tokenFault('short-token')), /at least 24 characters/);
  assert.match(english(tokenFault(`${admin}あ`)), /cannot be used/);
  assert.ok(!english(tokenFault(`${admin}あ`)).includes(admin));
  assert.equal(tokenFault(admin), '');
  assert.match(english(draftProblem(undefined, '', '本文', true)), /Enter the file path/);

  const warn = (rules: Guard, settings: Guard) => speaking('en', () => closeWarning({ rules, settings }));
  assert.equal(warn('idle', 'idle'), '');
  assert.match(warn('dirty', 'dirty'), /unsaved rule changes and settings changes/);
  assert.match(warn('dirty', 'unsettled'), /has not been confirmed.*You also have unsaved rule changes/);
  assert.doesNotMatch(warn('idle', 'unsettled'), /unsaved rule changes/);
});

test('工程の名前と読み上げ用の名前だけを訳し、規約と差分の本文は訳さない', () => {
  const view: ContextMaterial = {
    digest: 'd',
    versions: [],
    stages: {
      implement: { rules: [{ source: 'team/rules.md', text: '用語をそろえる' }], skills: {} },
      review: { rules: [], skills: {} },
    },
  };
  const labels = (orchestrated: boolean) =>
    speaking('en', () => stageViews(view, orchestrated).map(({ label }) => label));
  assert.deepEqual(labels(false), ['Implementation', 'Review']);
  assert.deepEqual(labels(true), ['Implementation', 'Observation']);
  assert.equal(
    speaking('en', () => stageViews(view, false)[0]?.rules[0]?.text),
    '用語をそろえる',
  );

  const diff = '@@ -1 +1 @@\n-旧い文\n+新しい文';
  const html = speaking('en', () => renderToStaticMarkup(createElement(Diff, { children: diff })));
  assert.match(html, /aria-label="Diff of the changes"/);
  assert.doesNotMatch(withoutData(html, ['-旧い文', '+新しい文']), japanese);
});
