// 概要と送信先の案内で、統括のない構成では動かない基本のイメージを数えないこと。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProjectOverview } from '@/features/contexts/overview';
import { demoNote, previewDemo, projectDemo } from '@/features/contexts/overview-model';
import { blank, type Draft, sendNote, settle } from '@/features/create/draft';
import { setLanguage } from '@/lib/locale';
import type { Catalog, CatalogProject, ProjectPreview } from '@/lib/types';

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: 'example/stock',
  pr_first: true,
  contexts: ['base'],
  backends: ['docker'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});

/** demo は、基本のイメージがデモ応答を返すか。sample と mock は、いつもデモ応答を返す。 */
const catalogOf = (demo: boolean, orchestrator: string, stock = project()): Catalog => ({
  projects: { stock },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo, demo_environments: ['sample', 'mock'] } },
  recipients: [{ provider: 'codex', auth: 'subscription' }],
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator,
  manage: false,
  git_profiles: [],
});

const previewOf = (environments: string[]): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p',
  recipients: [{ provider: 'codex', auth: 'subscription' }],
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: { api: { repository: 'https://github.com/example/shop-api' } },
  },
  environments: { api: environments },
  pr_first: { api: 'example/shop-api' },
});

const show = (catalog: Catalog, name: string, preview?: ProjectPreview) =>
  renderToStaticMarkup(
    createElement(ProjectOverview, {
      catalog,
      project: name,
      look: { loading: false, reload: () => {}, preview },
    }),
  );

test('統括がなければ、候補が複数でも基本のイメージを数えない', () => {
  const demo = (base: boolean, orchestrator: string, environments: string[]) =>
    projectDemo(catalogOf(base, orchestrator), project({ environments }));
  assert.equal(demo(true, '', ['node', 'go']), 'none');
  assert.equal(demo(false, '', ['sample', 'mock']), 'all');
  assert.equal(demo(false, '', ['node', 'sample']), 'some');
  // 統括があれば、候補から選ぶ工程が基本のイメージで動き得る。
  assert.equal(demo(true, 'lead', ['node', 'go']), 'some');
  assert.equal(demo(false, 'lead', ['sample', 'mock']), 'some');
  // 作業環境のないプロジェクトは、統括の有無によらず基本のイメージで動く。
  for (const orchestrator of ['', 'lead']) assert.equal(demo(true, orchestrator, []), 'all');
});

test('実行先で使えない作業環境は、候補にも、選ぶ工程があるかにも数えない', () => {
  const runs = {
    docker: { preview: 'r', environments: { node: { preview: 'n' } }, missing: { sample: '未登録' } },
  };
  const environments = ['node', 'sample'];
  assert.equal(projectDemo(catalogOf(true, 'lead'), project({ environments, runs })), 'none');
  // 使えるものがなければ依頼は断られる。デモ応答だけで動くとは言わない。
  const none = { docker: { preview: 'r', environments: {} } };
  assert.equal(projectDemo(catalogOf(true, 'lead'), project({ environments, runs: none })), 'none');
});

test('登録したプロジェクトでも、統括がなければ基本の作業環境を数えない', () => {
  assert.equal(previewDemo(catalogOf(true, 'lead'), previewOf(['node'])), 'some');
  assert.equal(previewDemo(catalogOf(true, ''), previewOf(['node'])), 'none');
  assert.equal(previewDemo(catalogOf(false, ''), previewOf(['node', 'sample'])), 'some');
});

test('概要は、動かない基本のイメージを理由に、送信や PR の扱いが変わるとは書かない', () => {
  const direct = (base: boolean, orchestrator: string, environments: string[], change = {}) =>
    show(catalogOf(base, orchestrator, project({ environments, ...change })), 'stock');
  const actual = direct(true, '', ['node', 'go']);
  assert.match(actual, /Codex/);
  assert.doesNotMatch(actual, /デモ応答/);
  assert.match(direct(false, '', ['sample', 'mock']), /AI には送りません/);
  assert.doesNotMatch(show(catalogOf(true, ''), 'shop', previewOf(['node'])), /デモ応答/);

  // どの作業環境に決まるかで変わる間は、PR を作るとも作らないとも言い切らない。
  const hedged = /デモ応答になり得る依頼では、PR を自動で作らないことがあります/;
  assert.match(direct(false, '', ['node', 'sample']), hedged);
  assert.match(show(catalogOf(true, 'lead'), 'shop', previewOf(['node'])), hedged);
  // 自動で作らない設定では、作ることがあると読める文を出さない。
  const manual = direct(false, '', ['node', 'sample'], { github: '', pr_first: undefined });
  assert.match(manual, /デモ応答で動く工程は AI に送りません。/);
  assert.doesNotMatch(manual, hedged);
});

test('デモ応答の案内は、英語でも PR の扱いを言い切らない', () => {
  setLanguage('en');
  try {
    assert.equal(demoNote(false), 'Stages that run on demo responses send nothing to an AI.');
    assert.match(demoNote(true), /an AI\. For tasks that may use demo responses, a PR may not be/);
  } finally {
    setLanguage('ja');
  }
});

test('登録したプロジェクトへの依頼では、基本の作業環境が動き得るときだけ送信先を添える', () => {
  const note = (orchestrator: string, environments: string[], change: Partial<Draft> = {}) => {
    // 基本のイメージもデモ用だが、登録した基本の作業環境は実際の AI を使うことがある。
    const catalog = catalogOf(true, orchestrator);
    const draft: Draft = { ...blank(), project: 'shop', target: 'api', mode: 'plan', ...change };
    const plan = settle(catalog, draft, undefined, previewOf(environments));
    assert.equal(plan.demo, 'all');
    return sendNote(catalog, plan);
  };
  const conditional = /^デモ応答で動く場合を除き、AI の送信先は Codex/;
  assert.equal(note('', ['sample', 'mock']), '');
  assert.match(note('lead', ['sample', 'mock']), conditional);
  // 候補が 1 件なら、統括があっても選ぶ工程はない。
  for (const orchestrator of ['', 'lead']) assert.equal(note(orchestrator, ['sample']), '');
  assert.equal(note('lead', ['sample', 'mock'], { environment: 'mock' }), '');
  // コードを変えない相談は、基本の作業環境で動く。
  assert.match(note('lead', ['sample'], { mode: 'research', target: '' }), conditional);
});
