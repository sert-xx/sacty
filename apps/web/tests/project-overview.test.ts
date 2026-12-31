import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Api, RequestOptions } from '@/lib/api';
import type { Catalog, CatalogProject, CatalogRecipient, ProjectPreview } from '@/lib/types';
import { ProjectPanel } from '../src/features/contexts';
import { ProjectOverview } from '../src/features/contexts/overview';
import {
  narrowed,
  previewDemo,
  projectDemo,
  projectUse,
  pullNote,
  receiverNote,
  shownProject,
  sourcePlace,
  targetViews,
} from '../src/features/contexts/overview-model';
import { readPreview } from '../src/features/contexts/requests';
import { judgePreview, type PreviewLook } from '../src/features/contexts/use-preview';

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

const claude: CatalogRecipient = { provider: 'claude', auth: 'subscription' };
const codex: CatalogRecipient = { provider: 'codex', auth: 'api-key' };
const url = 'https://github.com/example/shop.git';
const fault = { code: 'forbidden', message: '運用者が許可を追加してください' } as const;

const catalog: Catalog = {
  projects: {
    stock: project({ github: 'example/stock', pr_first: true, source_paths: ['src', 'tests'] }),
    memo: project({ source: 'notes', branch: '' }),
  },
  registered: { shop: { url }, closed: { url: 'https://github.com/example/closed.git', fault } },
  backends: { docker: { kind: 'docker', demo: false } },
  recipients: [claude],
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
  recipients: [claude],
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: {
      api: { repository: 'https://github.com/example/shop-api.git', source_paths: ['src', 'tests'] },
      docs: { repository: 'https://git.example.org/shop/docs.git' },
      secret: { repository: 'https://github.com/example/unpermitted.git' },
    },
  },
  environments: { api: ['node'] },
  faults: { secret: fault },
  read_only: { docs: { code: 'forbidden', message: '合う作業環境がありません' } },
  pr_first: { api: 'example/shop-api', docs: 'example/docs', secret: 'example/unpermitted' },
  ...change,
});

const idle: PreviewLook = { loading: false, reload: () => {} };
const show = (name: string, look: Partial<PreviewLook> = {}, settings = catalog) =>
  renderToStaticMarkup(
    createElement(ProjectOverview, { catalog: settings, project: name, look: { ...idle, ...look } }),
  );

test('アプリで選んだものを開き、今の設定になければ別のものに替えない', () => {
  assert.deepEqual(shownProject(catalog, 'shop'), { project: 'shop', missing: '' });
  assert.deepEqual(shownProject(catalog, 'renamed'), { project: '', missing: 'renamed' });
  // 選んでいない間は、Git を読む登録を代わりに選ばない。
  assert.deepEqual(shownProject(catalog, ''), { project: 'memo', missing: '' });
  assert.deepEqual(shownProject({ ...catalog, projects: {} }, ''), { project: '', missing: '' });
});

test('GitHub への接続だけで、読む場所や PR の自動作成を決めつけない', () => {
  const local = project({ github: 'example/stock' });
  assert.equal(sourcePlace(local), 'サービス側のローカル Git · main');
  assert.equal(sourcePlace({ ...local, source: 'github' }), 'GitHub の example/stock · main');
  assert.match(pullNote(local), /自動で作りません/);
  assert.match(pullNote({ ...local, pr_first: true }), /example\/stock のドラフト PR/);
  assert.match(pullNote(project()), /パッチで受け取ります/);
});

test('頼めることは、実行先、資料だけの設定、統括の有無に従う', () => {
  assert.match(projectUse(project(), true), /調査.*コードの変更/);
  assert.equal(projectUse(project(), false), 'コードの変更');
  assert.match(projectUse(project({ source: 'notes' }), true), /変更もしません/);
  assert.match(projectUse(project({ backends: [] }), true), /今は依頼できません/);
});

test('AI の送信先が分からないときとデモ応答を、送らないことと混同しない', () => {
  assert.match(receiverNote([claude], 'none'), /Claude Code（Anthropic/);
  assert.match(receiverNote([claude, codex], 'some'), /Claude Code.*Codex.*引き継ぐ/);
  assert.match(receiverNote(undefined, 'none'), /確認できません/);
  assert.match(receiverNote([], 'none'), /送信先はありません/);
  assert.match(receiverNote([claude], 'all'), /AI には送りません/);
});

test('デモ応答かどうかは、使う作業環境のイメージで決める', () => {
  const backends: Catalog['backends'] = {
    docker: { kind: 'docker', demo: true, demo_environments: ['sample'] },
  };
  const settings = { ...catalog, backends };
  const demo = (environments: string[]) => projectDemo(settings, project({ environments }));
  assert.deepEqual([demo([]), demo(['sample']), demo(['node'])], ['all', 'all', 'none']);
  assert.equal(demo(['node', 'sample']), 'some');
  assert.equal(projectDemo(catalog, project()), 'none');
  // 登録したプロジェクトの基本の作業環境は、実際の AI を使うことがある。
  assert.equal(previewDemo(settings, preview()), 'some');
  assert.equal(previewDemo(catalog, preview()), 'none');
});

test('使えない対象の宛先を示さず、読むだけの対象に変更先を付けない', () => {
  const [api, docs, secret] = targetViews(preview(), true);
  assert.deepEqual([api.use, docs.use, secret.use], ['調査・開発', '相談・調査だけ', '今は使えません']);
  assert.deepEqual(api.place?.change, { allowed: [], environments: ['node'], pull: 'example/shop-api' });
  assert.equal(docs.place?.change, undefined);
  assert.equal(secret.place, undefined);

  const html = show('shop', { preview: preview() });
  assert.match(html, /example\/shop-api のドラフト PR/);
  assert.match(html, /コードは変更できません/);
  assert.ok(html.includes(fault.message));
  assert.doesNotMatch(html, /example\/unpermitted|example\/docs/);
});

test('サービス側のコピーを読む対象では、取得元、対象の URL、PR の作成先を分けて示す', () => {
  const html = show('shop', { preview: preview({ local: ['api'] }) });
  assert.match(html, /<summary[^>]*>サービス側のローカル Git · 既定のブランチ<\/summary>/);
  assert.match(
    html,
    /対象の URL.*shop-api\.git（ここから直接は取得しません）.*example\/shop-api のドラフト PR/,
  );
  // コピーを読まない対象と、伝えない前の版のサーバーでは、対象の URL だけを示す。
  assert.match(html, /<summary[^>]*>https:\/\/git\.example\.org\/shop\/docs\.git · /);
  assert.doesNotMatch(show('shop', { preview: preview() }), /ローカル Git|直接は取得しません/);
});

test('受付が止まっている間は、作業対象を使えるとは書かない', () => {
  const stopped = preview({ stops: [{ message: 'AI の接続先がありません', reasons: ['認証が必要'] }] });
  const unreadable = preview({ context_fault: { code: 'unreachable', message: 'Git に接続できません' } });
  for (const value of [stopped, unreadable])
    assert.deepEqual(
      targetViews(value, true).map(({ use }) => use),
      ['', '', '今は使えません'],
    );
  assert.match(show('shop', { preview: stopped }), /受け付けない依頼があります.*AI の接続先がありません/);
  assert.match(show('shop', { preview: unreadable }), /今は依頼できません.*Git に接続できません/);
});

test('登録しただけのものを、確認済みや使えるものとして見せない', () => {
  const loading = show('shop', { loading: true });
  assert.match(loading, /読み込んでいます/);
  assert.doesNotMatch(loading, /調査・開発|送信先/);
  assert.match(show('shop', { error: '接続できません。' }), /接続できません。.*読み直す/);
  const closed = show('closed');
  assert.ok(closed.includes(fault.message));
  assert.doesNotMatch(closed, /example\/closed/);
});

test('表示の行き来では Git を読まず、運用者の操作の後は古い内容を出さずに 1 度だけ読む', () => {
  const wish = { project: 'shop', active: true, version: 0, attempt: 0 };
  const read = (at: typeof wish) => ({ key: judgePreview(null, at).key, preview: preview() });
  assert.equal(judgePreview(null, wish).wanted, true);
  const first = read(wish);
  for (const active of [false, true]) {
    const { current, wanted } = judgePreview(first, { ...wish, active });
    assert.deepEqual([current, wanted], [first, false]);
  }

  // 開く、保存するなどを続けても、概要に戻るまでは読まない。
  const operated = { ...wish, version: 3 };
  const away = judgePreview(first, { ...operated, active: false });
  assert.deepEqual([away.current, away.wanted], [null, false]);
  const back = judgePreview(first, operated);
  assert.deepEqual([back.current, back.wanted], [null, true]);
  assert.equal(judgePreview(read(operated), operated).wanted, false);

  // 運用設定に直接書いたものと、選び直した後の別のもの。
  assert.equal(judgePreview(null, { ...operated, project: '' }).wanted, false);
  assert.equal(judgePreview(first, { ...wish, project: 'other' }).current, null);
});

test('提案中の変更を、今の内容に入ったものとして見せない', () => {
  const note = /提案中の変更は、マージされるまで含みません/;
  assert.match(show('shop', { preview: preview() }), note);
  // 読めていない間と、Git を読まないものには書かない。
  for (const html of [show('shop', { loading: true }), show('shop', { error: '失敗' }), show('stock')])
    assert.doesNotMatch(html, note);
});

test('変更範囲が同じなら、同じパスを 2 度は並べない', () => {
  assert.deepEqual(narrowed(['src'], ['src']), []);
  assert.deepEqual(narrowed(['src'], ['src', 'tests']), ['src']);
  assert.match(show('stock'), /src、tests/);
  assert.doesNotMatch(show('memo'), /変更の PR|読み取る範囲/);
});

test('概要を先に開き、管理トークンの入力欄は運用者向けの操作を選ぶまで出さない', () => {
  const calls: string[] = [];
  const refuse = async (path: string): Promise<never> => {
    calls.push(path);
    throw new Error('通信しません');
  };
  const api: Api = { get: refuse, post: refuse, text: refuse };
  const panel = (initialProject?: string) =>
    renderToStaticMarkup(
      createElement(ProjectPanel, {
        api,
        catalog,
        notify: () => {},
        refresh: () => {},
        initialProject,
        onGuard: () => {},
      }),
    );
  const html = panel('stock');
  assert.match(html, /概要.*現在の規約.*運用者向け.*Git の規約を編集.*プロジェクトの設定/);
  assert.match(html, /<option value="stock" selected="">/);
  assert.doesNotMatch(html, /管理トークン/);
  assert.match(panel('renamed'), /renamed は、今の設定にありません/);
  assert.match(panel(), /<option value="memo" selected="">/);
  assert.deepEqual(calls, []);
});

test('今の内容は選んだ 1 件だけを読み、管理トークンを使わない', async () => {
  const calls: [string, RequestOptions | undefined][] = [];
  const api: Pick<Api, 'get'> = {
    get: async <T>(path: string, options?: RequestOptions): Promise<T> => {
      calls.push([path, options]);
      return preview() as T;
    },
  };
  const { signal } = new AbortController();
  await readPreview(api, 'shop & co', signal);
  assert.deepEqual(calls, [['/api/projects/shop%20%26%20co/preview', { signal }]]);
});
