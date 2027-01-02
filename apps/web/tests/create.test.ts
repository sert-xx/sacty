import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewTask } from '@/features/create';
import { intakeOptions } from '@/features/create/variants';
import {
  backendLabel,
  blank,
  changeProject,
  check,
  continuedMode,
  demoNote,
  describeRef,
  type Draft,
  draftNote,
  droppedNote,
  environmentOptions,
  isOutdated,
  isRefused,
  keepLost,
  type LostChoice,
  lostChoice,
  modeNote,
  needsReread,
  rememberTarget,
  sample,
  scopeNote,
  selectable,
  sendNote,
  settle,
  surveyPath,
  surveyTarget,
  targetField,
  titleFrom,
  toInput,
} from '@/features/create/draft';
import { ProjectSurvey, SurveyResult } from '@/features/create/preview';
import { MissingOrigin, ProjectBrief, ProjectUpdate } from '@/features/create/project-brief';
import { changesBetween, githubName, readIssueUrl, targetPlace } from '@/features/create/registered';
import { checkNote, follow, type ProjectLook, replacement } from '@/features/create/use-project';
import { type Api, ApiError } from '@/lib/api';
import { projectLabel, projectNames } from '@/lib/projects';
import type {
  Catalog,
  CatalogBackend,
  CatalogProject,
  ProjectPreview,
  RegisteredProject,
  TargetDefinition,
  TaskRow,
} from '@/lib/types';

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base', 'shared'],
  backends: ['docker', 'trial'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});

const catalog: Catalog = {
  projects: {
    stock: project({ github: 'example/stock' }),
    memo: project({ source: 'notes', backends: ['trial'] }),
    warehouse: project({ environments: ['node'], backends: ['docker'], allowed_paths: ['src'], max_files: 8 }),
  },
  backends: { docker: { kind: 'docker', demo: false }, trial: { kind: 'docker', demo: true } },
  context: 'shared',
  backend: 'docker',
  concurrency: 2,
  max_reworks: 2,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
/** GitHub につながる stock で、どの実行先でも sample だけがデモ応答を返す設定。 */
const simulating = (environments: string[], change: Partial<Catalog> = {}): Catalog => ({
  ...catalog,
  projects: { stock: project({ github: 'example/stock', pr_first: true, environments }) },
  backends: {
    docker: { kind: 'docker', demo: false, demo_environments: ['sample'] },
    trial: { kind: 'docker', demo: true, demo_environments: ['sample'] },
  },
  ...change,
});
const direct: Catalog = { ...catalog, orchestrator: '' };
const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const input = (change: Partial<Draft>, settings = catalog) => {
  const value = draft(change);
  return toInput(settings, value, settle(settings, value));
};
const problemField = (change: Partial<Draft>) => {
  const value = draft(change);
  return check(value, settle(catalog, value))?.field;
};

test('タイトルが空なら、依頼文の最初の意味のある行から補う', () => {
  assert.equal(titleFrom('\n---\n## 通知が遅れる条件を調べて。\n詳細'), '通知が遅れる条件を調べて');
  assert.equal(titleFrom('- [ ] 残数の\t表示を直す'), '残数の 表示を直す');
  assert.equal(titleFrom('#42 を直す'), '#42 を直す');
  assert.equal(titleFrom(`一覧を速くする。${'あ'.repeat(80)}`), '一覧を速くする');
  assert.equal(titleFrom('😀'.repeat(80)), '新しい依頼');
  assert.equal(titleFrom('在'.repeat(80)), `${'在'.repeat(59)}…`);
  assert.equal(titleFrom(' \n '), '');
  assert.equal(input({ request: '調べて', title: ' 指定 ' }).title, '指定');
});

test('種類の候補は、総合判断・資料のみ・作業環境・参照元の有無に従う', () => {
  const modes = (name: string, settings = catalog, fixed?: string) =>
    settle(settings, draft({ project: name }), fixed).modes;
  assert.equal(settle(catalog, draft()).mode, 'ask');
  assert.ok(modes('stock').includes('quick') && !modes('stock').includes('prepare'));
  assert.ok(modes('memo').includes('epic') && !modes('memo').includes('plan'));
  assert.ok(modes('warehouse').includes('prepare'));
  assert.ok(!modes('warehouse', catalog, 'warehouse').includes('prepare'));
  assert.deepEqual(modes('stock', direct), ['auto', 'plan', 'quick']);
});

test('候補にない種類は送らず、未知の実行先は設定の値のまま示す', () => {
  assert.equal(settle(catalog, draft({ mode: 'removed' })).mode, 'ask');
  assert.equal(settle(direct, draft({ mode: 'research' })).mode, 'auto');
  const label = (kind: string) =>
    backendLabel(
      { ...catalog, backends: { edge: { kind: kind as CatalogBackend['kind'], demo: false } } },
      'edge',
    );
  assert.equal(label('kubernetes'), 'edge · Kubernetes');
  assert.equal(label('microvm'), 'edge · microvm');
  assert.equal(label('constructor'), 'edge · constructor');
});

test('既定の規約と実行先を使い、作業環境があれば規約を自動で選ぶ', () => {
  const plan = settle(catalog, draft());
  assert.deepEqual([plan.context, plan.backend], ['shared', 'docker']);
  assert.equal(settle(catalog, draft({ project: 'memo' })).backend, 'trial');
  assert.equal(settle(catalog, draft({ project: 'warehouse' })).context, '');
  assert.equal(settle(catalog, draft({ project: 'warehouse', context: 'base' })).context, 'base');
});

test('設定から消えたプロジェクトや確認中の参照元を、別のプロジェクトで代用しない', () => {
  assert.equal(problemField({ project: 'removed', request: '調べて' }), 'project');
  assert.equal(settle(catalog, draft(), '').project, '');
  assert.equal(settle(catalog, draft(), 'warehouse').project, 'warehouse');
});

test('候補が複数なら本人が選ぶまで送らず、直接設定した 1 件だけのときは選ばせない', () => {
  const value = { ...blank(), request: '調べて' };
  const problem = check(value, settle(catalog, value));
  assert.deepEqual([problem?.field, problem?.message], ['project', '依頼するプロジェクトを選んでください。']);
  // 引き継ぐ成果を確かめている間は、選べない欄を選ばせない。
  const child = { ...value, refs: ['a@1'] };
  assert.doesNotMatch(check(child, settle(catalog, child, ''))?.message ?? '', /選んで/);

  const only: Catalog = { ...catalog, projects: { stock: project() } };
  assert.equal(settle(only, value).project, 'stock');
  // Git で登録したものは、1 件だけでも、ほかの 1 件と並んでいても、黙って選ばない。
  const shopOnly = { shop: { url: 'https://github.com/example/shop' } };
  assert.equal(settle({ ...only, registered: shopOnly }, value).project, '');
  assert.equal(settle({ ...only, projects: {}, registered: shopOnly }, value).project, '');
});

test('プロジェクトを替えても文章を残し、固有の選択と参照を戻す', () => {
  const next = changeProject(draft({ request: '本文', context: 'base', refs: ['a@1'] }), 'memo');
  assert.deepEqual([next.request, next.context, next.refs], ['本文', '', []]);
});

test('Issue 番号と変更パスを別のプロジェクトへ引き継がず、消したことを知らせる', () => {
  const writing = draft({ request: '本文', source: 'issue', issue: '42', paths: 'src' });
  const moved = changeProject(writing, 'warehouse');
  assert.deepEqual([moved.request, moved.issue, moved.paths], ['本文', '', '']);
  assert.match(droppedNote(writing, moved), /Issue 番号、変更可能なパスは引き継いでいません/);
  // 設定から消えたプロジェクトから選び直すときも、前のリポジトリの指定は使わない。
  assert.equal(changeProject({ ...writing, project: 'removed' }, 'stock').paths, '');

  // URL はリポジトリも表す。最初に選ぶときは、前のリポジトリがない。
  const linked = draft({ source: 'issue', issue: 'https://github.com/example/shop-api/issues/7' });
  assert.equal(changeProject(linked, 'shop').issue, linked.issue);
  const first = { ...blank(), paths: 'src' };
  assert.equal(changeProject(first, 'stock').paths, 'src');
  assert.equal(droppedNote(first, changeProject(first, 'stock')), '');
});

test('手入力の依頼は、条件・範囲・参照した版をそのまま送る', () => {
  assert.deepEqual(
    input({ request: ' 表示を直す ', criteria: ' 一つ \n\n二つ', paths: 'src\n', refs: ['a@2'] }),
    {
      project: 'stock',
      mode: 'ask',
      context: 'shared',
      backend: 'docker',
      from: ['a@2'],
      allowed_paths: ['src'],
      title: '表示を直す',
      request: '表示を直す',
      criteria: ['一つ', '二つ'],
    },
  );
  assert.deepEqual(input({ request: '直す', lenses: ['scope'] }, direct).lenses, ['acceptance', 'scope']);
  assert.ok(!('allowed_paths' in input({ project: 'memo', request: '整理', paths: 'src' })));
});

test('Issue と作業環境の確認には、書きかけの本文を混ぜない', () => {
  const text = { request: '書きかけ', title: '題', criteria: '条件', refs: ['a@1'] };
  const issue = input({ ...text, source: 'issue', issue: ' 42 ' });
  assert.equal(issue.issue, 42);
  assert.ok(!('title' in issue) && !('request' in issue) && !('criteria' in issue));
  const prepare = input({ ...text, project: 'warehouse', mode: 'prepare', environment: 'node' });
  assert.deepEqual(prepare, {
    project: 'warehouse',
    mode: 'prepare',
    context: '',
    backend: 'docker',
    environment: 'node',
    title: '実装前の作業環境を確認',
  });
  assert.equal(settle(catalog, draft({ project: 'memo', source: 'issue' })).issue, false);
});

test('送る前に分かる不足を、直す欄と一緒に返す', () => {
  assert.equal(problemField({}), 'request');
  assert.equal(problemField({ title: '題だけ' }), undefined);
  assert.equal(problemField({ request: 'あ'.repeat(16001) }), 'request');
  assert.equal(problemField({ title: '😀'.repeat(180) }), undefined);
  assert.equal(problemField({ title: '題'.repeat(181) }), 'title');
  assert.equal(problemField({ request: '直す', mode: 'quick' }), 'criteria');
  assert.equal(problemField({ request: '直す', criteria: '同じ\n同じ' }), 'criteria');
  assert.equal(problemField({ request: '直す', criteria: '1\n2\n3\n4\n5\n6' }), 'criteria');
  assert.equal(problemField({ source: 'issue', issue: '0' }), 'issue');
  assert.equal(problemField({ source: 'issue', issue: '7', mode: 'quick' }), undefined);
  assert.equal(problemField({ project: 'warehouse', mode: 'prepare' }), undefined);
});

test('変更範囲の説明に、上限と対象を含める', () => {
  const note = scopeNote(catalog, settle(catalog, draft({ project: 'warehouse' })));
  assert.match(note, /8 ファイル/);
  assert.match(note, /変更範囲は src/);
});

test('参照の候補は、同じプロジェクトの停止していない版を新しい順に並べる', () => {
  const row = (id: string, name: string, outputs: TaskRow['outputs']): TaskRow => ({
    id,
    title: `${id} の調査`,
    project: name,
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
    outputs,
  });
  const rows = [
    row('a', 'stock', [
      { ref: 'a@1', kind: 'research' },
      { ref: 'a@2', kind: 'research', withdrawn: true },
      { ref: 'a@3', kind: 'epic' },
    ]),
    row('b', 'memo', [{ ref: 'b@1', kind: 'research' }]),
    row('c', 'stock', undefined),
  ];
  assert.deepEqual(selectable(rows, 'stock', []), ['a@3', 'a@1']);
  assert.deepEqual(selectable(rows, 'stock', ['a@3']), ['a@1']);
  assert.equal(describeRef(rows, 'a@3'), 'a の調査 · a · r3');
  assert.equal(describeRef(rows, '0123456789@4'), '参照資料 · 01234567 · r4');
});

test('デモは、開発を依頼できるデモ用の実行先があるときだけ用意する', () => {
  const demo = sample(catalog);
  assert.ok(demo);
  assert.deepEqual([demo.project, demo.backend, demo.mode], ['stock', 'trial', 'quick']);
  assert.equal(check(demo, settle(catalog, demo)), null);
  assert.equal(sample({ ...catalog, backends: { docker: { kind: 'docker', demo: false } } }), null);
  // デモ用の実行先でも、作業環境が実際の AI を使うなら、デモとして始めさせない。
  assert.equal(sample(simulating(['node'])), null);
  assert.equal(sample(simulating(['sample']))?.backend, 'docker');
});

const codex = { provider: 'codex', auth: 'subscription' } as const;
const claude = { provider: 'claude', auth: 'api-key' } as const;
const sending = (recipients: Catalog['recipients'], change: Partial<Draft> = {}, fixed?: string) => {
  const settings = { ...catalog, recipients };
  return sendNote(settings, settle(settings, draft(change), fixed));
};

test('依頼を受け取る AI を送る前に示し、両方の登録があれば引き継ぎ先も示す', () => {
  assert.equal(sending([codex]), 'AI の送信先は Codex（OpenAI、定額契約）です。');
  assert.equal(sending([claude]), 'AI の送信先は Claude Code（Anthropic、API キー）です。');
  const other = { provider: 'codex', auth: 'openai-compatible' } as const;
  // OpenAI への直接の送信と取り違えないように、相手を決めた人を添える。
  assert.equal(sending([other]), 'AI の送信先は Codex（運用者が指定した OpenAI 互換の接続先）です。');
  const both = sending([codex, claude]);
  assert.match(
    both,
    /まず Codex（OpenAI、定額契約）です。.*自動で Claude Code（Anthropic、API キー）に引き継ぐ/,
  );
  assert.match(both, /依頼やコードは両方に渡り得ます。$/);
  // 成果から続ける依頼も、元の依頼の担当ではなく、今の登録に従う。
  assert.equal(sending([codex, claude], {}, 'stock'), both);
  // 接続先の登録がない設定と、送信先を返さない前の版のサーバー。
  assert.deepEqual([sending([]), sending(undefined)], ['', '']);
});

test('AI を呼び出さない種類とデモ応答では、実際の AI に送るように見せない', () => {
  assert.equal(sending([codex], { mode: 'inspect' }), '');
  assert.equal(sending([codex], { project: 'warehouse', mode: 'prepare' }), '');
  assert.equal(sending([codex], { backend: 'trial' }), '');
  // 作業環境のイメージに代わると、デモ用の実行先でも実際の AI に送る。
  const replaced = sending([codex], { project: 'warehouse', backend: 'trial' });
  assert.match(replaced, /^AI の送信先は Codex/);

  const mixed = simulating(['node', 'sample'], { recipients: [codex] });
  const note = (change: Partial<Draft>) => sendNote(mixed, settle(mixed, draft(change)));
  assert.match(note({}), /^デモ応答で動く場合を除き、AI の送信先は Codex/);
  assert.match(note({ environment: 'node' }), /^AI の送信先は Codex/);
  assert.equal(note({ environment: 'sample' }), '');
});

test('運用設定のプロジェクトへは、見せた送信先を添え、AI を呼び出さない依頼には付けない', () => {
  const send = (recipients: Catalog['recipients'], change: Partial<Draft> = {}) =>
    input({ request: '調べて', ...change }, { ...catalog, recipients });
  assert.deepEqual(send([codex, claude]).recipients, [codex, claude]);
  assert.deepEqual(send([codex], { source: 'issue', issue: '7' }).recipients, [codex]);
  // 送信先がないと見せた後に接続されても、気付かないまま送らない。
  assert.deepEqual(send([]).recipients, []);
  assert.ok(!('recipients' in send(undefined)));
  assert.ok(!('recipients' in send([codex], { mode: 'inspect' })));
  assert.ok(!('recipients' in send([codex], { project: 'warehouse', mode: 'prepare' })));
});

test('応答がないときとサーバー側の失敗を、断られたとはみなさない', () => {
  const refused = [0, 400, 403, 409, 412, 413, 500, 503, 504].filter((status) =>
    isRefused(new ApiError(status, '理由')),
  );
  assert.deepEqual(refused, [400, 403, 409, 412, 413]);
  assert.equal(isRefused(new Error('不明')), false);
});

const targets: Record<string, TargetDefinition> = {
  api: {
    repository: 'https://github.com/example/shop-api',
    allowed_paths: ['src'],
    environments: ['node'],
  },
  web: { repository: 'git@github.com:Example/shop-web.git' },
  docs: { repository: 'https://git.example.com/shop/docs.git' },
};
const shop = (names: string[], change: Partial<ProjectPreview> = {}): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: Object.fromEntries(names.map((name) => [name, targets[name]])),
  },
  ...change,
});
const fault = { code: 'invalid', message: 'repositories.yaml を直してください' } as const;
const registered: Catalog = {
  ...catalog,
  registered: {
    shop: { url: 'https://github.com/example/shop', checked: { at: 0, title: '店舗' } },
    broken: { fault },
  },
};
const settleShop = (change: Partial<Draft>, preview?: ProjectPreview) => {
  const value = draft({ project: 'shop', ...change });
  const plan = settle(registered, value, undefined, preview);
  return { plan, problem: check(value, plan), field: targetField(value, plan), value };
};
const issueUrl = 'https://github.com/example/shop-api/issues/7';

test('チケットと予定は対象の未選択を省略し、選んだ対象や種類が失われたら選び直しを待つ', () => {
  for (const kind of ['ticket', 'schedule'] as const) {
    for (const names of [[], ['api'], ['api', 'web']]) {
      const { value, plan } = settleShop({ mode: 'ask' }, shop(names));
      assert.equal(JSON.stringify(intakeOptions(kind, value, plan)), '{}');
    }
    const chosen = settleShop({ mode: 'ask', target: 'web' }, shop(['api', 'web']));
    assert.deepEqual(intakeOptions(kind, chosen.value, chosen.plan), { target: 'web' });
    const missing = settleShop({ mode: 'ask', target: 'web' }, shop(['api']));
    assert.equal(intakeOptions(kind, missing.value, missing.plan), null);
  }
  const changed = draft({ project: 'memo', mode: 'plan' });
  const plan = settle(catalog, changed);
  assert.equal(plan.mode, 'ask');
  assert.equal(intakeOptions('schedule', changed, plan), null);
  assert.ok(intakeOptions('schedule', { ...changed, mode: 'ask' }, plan));
});

test('Git で登録したプロジェクトを、選ばれる前に選ばず、使えないものも名前で見分けられる', () => {
  assert.deepEqual(projectNames(registered), ['memo', 'stock', 'warehouse', 'broken', 'shop']);
  assert.equal(projectLabel(registered, 'shop'), '店舗（shop）');
  assert.match(projectLabel(registered, 'broken'), /今は使えません/);
  assert.equal(settle(registered, blank()).project, '');
  assert.equal(settle({ ...registered, projects: {} }, blank()).project, '');
  assert.equal(settle(registered, draft({ project: 'shop' })).registered?.preview, '');
});

test('確認が済むまで登録したプロジェクトへ送らず、書きかけの選択を消さない', () => {
  const writing = { source: 'issue', issue: issueUrl, mode: 'prepare', target: 'api' } as const;
  const waiting = settleShop(writing);
  assert.equal(waiting.plan.mode, 'prepare');
  assert.equal(waiting.problem?.field, 'project');
  assert.deepEqual(waiting.field, { value: 'api', options: [['api', 'api']] });
  assert.equal(settleShop({ ...writing, mode: 'plan' }).plan.issue, true);
  const unread = settleShop({ request: '調べて' }, shop(['api'], { context_fault: fault }));
  assert.match(unread.problem?.message ?? '', /規約を読めない.*repositories\.yaml/);
});

test('コードを読まない依頼では対象が 1 つでも選ばず、開発では 1 つに決まるときだけ使う', () => {
  const ask = settleShop({ request: '調べて' }, shop(['api']));
  assert.deepEqual([ask.plan.notes, ask.plan.registered?.target, ask.problem], [true, '', null]);
  assert.match(ask.field?.options[0][1] ?? '', /作業先なし/);

  const plan = settleShop({ request: '直す', mode: 'plan' }, shop(['api']));
  assert.deepEqual([plan.plan.registered?.target, plan.plan.environments], ['api', ['node']]);
  // 変更範囲だけを絞った対象では、取得範囲は全体のまま。
  assert.match(scopeNote(registered, plan.plan), /取得範囲はリポジトリ全体です。変更範囲は src です/);

  const several = settleShop({ request: '直す', mode: 'plan' }, shop(['api', 'web']));
  assert.deepEqual([several.plan.registered?.target, several.problem?.field], ['', 'target']);
  assert.deepEqual(several.field?.options[0], ['', '選んでください']);
});

test('登録したプロジェクトの自動選択では、開発と決めている人が選ぶ種類を、送る前に示す', () => {
  const guidance =
    /「開発 · 提案を先に承認」を選んでください。.*同じ依頼で作業条件を確認して提案を承認できます。$/;
  const ready = shop(['api', 'web']);
  // 対象の有無、Issue、内容の確認中を問わず、作業条件の確認よりも前に実装できるとは言わない。
  const asks = [
    settleShop({ request: '直す', target: 'api' }, ready),
    settleShop({ request: '直す' }, ready),
    settleShop({ source: 'issue', issue: issueUrl }, ready),
    settleShop({ request: '直す' }),
  ];
  for (const { plan } of asks) {
    assert.equal(plan.mode, 'ask');
    assert.match(modeNote(plan), guidance);
    assert.doesNotMatch(modeNote(plan), /承認後/);
  }
  assert.doesNotMatch(modeNote(asks[0].plan), /コードは取得しません/);
  assert.match(modeNote(asks[1].plan), /^依頼文・規約・資料だけを使い、コードは取得しません。/);

  // 案内した種類は候補にあり、対象が 1 つなら、選び直すだけでそのまま送れる。
  assert.ok(asks[0].plan.modes.includes('plan'));
  const chosen = settleShop({ request: '直す', mode: 'plan' }, shop(['api']));
  assert.deepEqual([chosen.plan.registered?.target, chosen.problem], ['api', null]);
  assert.equal(modeNote(chosen.plan), '要件と設計を確認してから実装を始めます。');

  // 開発を選べない間は、候補にない種類を選ばせない。
  const reading = shop(['api'], { read_only: { api: fault } });
  for (const preview of [shop([]), reading]) {
    const note = modeNote(settleShop({ request: '直す' }, preview).plan);
    assert.match(note, /今は開発に使える作業対象がありません。$/);
    assert.doesNotMatch(note, /提案を先に承認/);
  }
  // ほかの種類と従来のプロジェクトの案内は変えない。
  assert.match(modeNote(settleShop({ mode: 'research' }, ready).plan), /できた成果から作業対象を選んで/);
  assert.match(modeNote(settleShop({ mode: 'research', target: 'api' }, ready).plan), /^根拠と未確認事項/);
  assert.match(modeNote(settle(catalog, draft())), /開発は提案への承認後に始まります。$/);
  assert.match(modeNote(settle(catalog, draft({ project: 'memo' }))), /コードは変更できません。$/);
});

test('不備のある対象も候補に数え、残った 1 つを黙って選ばない', () => {
  const base = shop(['api']);
  const definition = { ...base.definition, faults: { web: fault } };
  const partial = settleShop({ request: '直す', mode: 'plan' }, { ...base, definition });
  assert.deepEqual([partial.plan.registered?.target, partial.problem?.field], ['', 'target']);
  // 名前が定義にあっても、今は使えない対象は選択肢に出さない。
  const held = settleShop({ request: '直す', mode: 'plan' }, shop(['api', 'web'], { faults: { web: fault } }));
  assert.deepEqual(held.plan.registered?.usable, ['api']);
  assert.equal(held.problem?.field, 'target');
});

const limited = { code: 'forbidden', message: '使える作業環境がありません' } as const;

test('作業環境だけが足りない対象は、相談や調査では選べ、開発と点検では選べない', () => {
  const only = shop(['api'], { read_only: { api: limited } });
  const free = settleShop({ request: '調べて', mode: 'research' }, only);
  assert.deepEqual([free.plan.notes, free.plan.registered?.target, free.problem], [true, '', null]);
  assert.deepEqual(
    free.field?.options.map(([name]) => name),
    ['', 'api'],
  );
  assert.ok(!free.plan.modes.some((mode) => ['inspect', 'plan', 'quick', 'auto', 'prepare'].includes(mode)));

  const read = settleShop({ request: '調べて', mode: 'research', target: 'api' }, only);
  assert.equal(read.problem, null);
  const sent = toInput(registered, read.value, read.plan);
  assert.deepEqual([sent.mode, sent.target], ['research', 'api']);
  // 構成の調査は作業環境も照らすので、サーバーが断る。
  assert.equal(surveyTarget(read.plan), null);
  const issue = settleShop({ source: 'issue', issue: issueUrl }, only);
  assert.deepEqual([issue.plan.registered?.target, issue.problem], ['api', null]);

  const both = shop(['api', 'web'], { read_only: { web: limited } });
  const open = settleShop({ request: '直す', mode: 'plan' }, both);
  assert.deepEqual([open.plan.registered?.usable, open.problem?.field], [['api'], 'target']);
  const held = settleShop({ request: '直す', mode: 'plan', target: 'web' }, both);
  assert.equal(held.problem?.field, 'target');
  assert.match(held.problem?.message ?? '', /web は、今は相談や調査だけに使えます.*作業環境がありません/);
  assert.equal(settleShop({ request: '調べて', target: 'web' }, both).problem, null);
});

test('選んでいた対象が使えなくなったら、別の対象や作業先なしに置き換えない', () => {
  for (const mode of ['ask', 'plan']) {
    const lost = settleShop({ request: '直す', mode, target: 'web' }, shop(['api']));
    assert.deepEqual([lost.plan.registered?.lost, lost.problem?.field], ['web', 'target']);
    assert.equal(lost.field?.value, 'web');
    assert.ok(lost.field?.options.some(([, label]) => label === 'web（今は使えません）'));
  }
});

test('構成の調査は、選んだ対象か 1 つに決まる対象だけを調べ、決まらなければ始めない', () => {
  const surveyed = (change: Partial<Draft>, names: string[]) =>
    surveyTarget(settleShop(change, shop(names)).plan);
  assert.equal(surveyed({ mode: 'plan', target: 'web' }, ['api', 'web']), 'web');
  assert.equal(surveyed({ target: 'web' }, ['api', 'web']), 'web');
  assert.equal(surveyed({ mode: 'plan' }, ['api']), 'api');
  assert.equal(surveyed({ mode: 'plan' }, ['api', 'web']), null);
  assert.equal(surveyed({}, ['api']), null);
  // 選んでいた対象が使えなくなっても、残った対象を代わりに調べない。
  assert.equal(surveyed({ mode: 'plan', target: 'web' }, ['api']), null);
  assert.equal(surveyTarget(settleShop({ mode: 'plan', target: 'web' }).plan), null);
  // 従来の案件に対象を付けると、サーバーが断る。
  assert.equal(surveyTarget(settle(catalog, draft())), '');
  assert.equal(surveyTarget(settle(catalog, draft({ project: 'memo' }))), null);

  assert.equal(surveyPath('stock', '', ''), '/api/projects/stock/survey');
  assert.equal(surveyPath('shop', 'web&x', ''), '/api/projects/shop/survey?target=web%26x');

  const unused = () => Promise.reject(new Error('ボタンを押すまで通信しない'));
  const shown = (target: string, backend = '') =>
    renderToStaticMarkup(
      createElement(ProjectSurvey, {
        api: { get: unused, post: unused, text: unused },
        project: 'shop',
        target,
        backend,
        environments: true,
      }),
    );
  assert.match(shown('web'), /作業対象 web の基準ブランチを読み取る/);
  assert.doesNotMatch(shown(''), /作業対象|実行先/);
  assert.match(shown('', 'trial'), /実行先 trial で使える作業環境も分かります/);
});

test('構成の調査は、依頼で送るものと同じ実行先で行い、どの実行先の結果かを示す', () => {
  for (const change of [{ backend: 'trial' }, {}]) {
    const { plan, value } = settleShop({ request: '直す', mode: 'plan', ...change }, shop(['api']));
    const { backend = '' } = toInput(registered, value, plan);
    assert.equal(backend, change.backend ?? 'docker');
    const path = surveyPath(plan.project, surveyTarget(plan) ?? '', plan.backend);
    assert.equal(path, `/api/projects/shop/survey?target=api&backend=${backend}`);
  }
  // 従来の案件でも、表示中の実行先を渡す。対象は付けない。
  const { project: name, backend } = settle(catalog, draft({ backend: 'trial' }));
  assert.equal(surveyPath(name, '', backend), '/api/projects/stock/survey?backend=trial');

  const survey = {
    commit: 'c'.repeat(40),
    files: 1,
    bytes: 1,
    tests: 0,
    backend: 'trial',
    candidates: ['node'],
  };
  const result = (environments: boolean) =>
    renderToStaticMarkup(createElement(SurveyResult, { survey, environments }));
  assert.match(result(true), /実行先 trial に適合する作業環境 · node/);
  // 作業環境を使わないプロジェクトの結果は、実行先で変わらない。
  assert.doesNotMatch(result(false), /実行先|作業環境/);
});

test('定義で作業環境を省いた対象でも、許可された名前から指定でき、指定しなければ自動のまま送る', () => {
  const permitted = shop(['web', 'api'], { environments: { web: ['node', 'go'], api: ['node'] } });
  const writing = { request: '直す', mode: 'plan', target: 'web' };
  const automatic = settleShop(writing, permitted);
  assert.deepEqual([automatic.plan.environments, automatic.problem], [['node', 'go'], null]);
  assert.ok(!('environment' in toInput(registered, automatic.value, automatic.plan)));

  const chosen = settleShop({ ...writing, environment: 'go' }, permitted);
  assert.equal(chosen.problem, null);
  assert.equal(toInput(registered, chosen.value, chosen.plan).environment, 'go');
  // 対象ごとの許可に照らし、ほかの対象で選べる名前を送らない。
  const other = settleShop({ ...writing, target: 'api', environment: 'go' }, permitted);
  assert.equal(other.problem?.field, 'environment');

  // 定義に書かれていても、運用者が用意していない名前は選択肢に出さない。
  const both = { api: { ...targets.api, environments: ['gone', 'node'] } };
  const base = shop([], { environments: { api: ['node'] } });
  const narrowed = { ...base, definition: { ...base.definition, targets: both } };
  assert.deepEqual(settleShop({ request: '直す', mode: 'plan' }, narrowed).plan.environments, ['node']);

  // 相談は基本の環境で動くので、対象があっても選ばせない。読むだけの対象にも候補はない。
  assert.deepEqual(settleShop({ ...writing, mode: 'ask' }, permitted).plan.environments, []);
  const reading = shop(['web'], { read_only: { web: limited } });
  assert.deepEqual(settleShop({ ...writing, mode: 'ask' }, reading).plan.environments, []);
});

test('対象の定義がないプロジェクトでは、コードを使わない種類だけを選べる', () => {
  const { modes } = settleShop({}, shop([])).plan;
  assert.ok(modes.includes('research') && !modes.includes('plan') && !modes.includes('prepare'));
  assert.equal(settleShop({}, shop([])).field, null);
  const directed = settle({ ...registered, orchestrator: '' }, draft({ project: 'shop' }), undefined, shop([]));
  assert.equal(check(draft({ project: 'shop', request: '直す' }), directed)?.field, 'mode');
});

test('Issue の URL から対象を 1 つに絞り、別のリポジトリとの組み合わせを送らない', () => {
  const issue = { source: 'issue', issue: issueUrl } as const;
  const names = ['api', 'web', 'docs'];
  assert.equal(settleShop(issue, shop(names)).plan.registered?.target, 'api');
  assert.equal(settleShop(issue, shop(names)).problem, null);
  assert.equal(settleShop({ ...issue, target: 'web' }, shop(names)).problem?.field, 'target');
  assert.equal(settleShop(issue, shop(['web'])).problem?.field, 'issue');
  assert.equal(settleShop({ ...issue, issue: `${issueUrl}#note` }, shop(names)).problem?.field, 'issue');
  // GitHub にない対象だけなら、Issue の入力に切り替えない。
  assert.equal(settleShop(issue, shop(['docs'])).plan.issue, false);

  assert.equal(githubName('ssh://git@github.com/Example/Shop.git'), 'example/shop');
  assert.equal(githubName('https://github.com.example.com/example/shop'), '');
  assert.deepEqual(readIssueUrl(` ${issueUrl} `), { github: 'example/shop-api', number: 7 });
  assert.equal(readIssueUrl('https://github.com/example/shop-api/issues/0'), null);
});

test('登録したプロジェクトへは確認した内容の識別値を添え、規約の名前を送らない', () => {
  const send = (change: Partial<Draft>, preview: ProjectPreview) => {
    const { plan, value } = settleShop(change, preview);
    return toInput(registered, value, plan);
  };
  const common = { project: 'shop', backend: 'docker', preview: 'p1' };
  const text = { title: '調べて', request: '調べて', criteria: [] };
  assert.deepEqual(send({ request: '調べて' }, shop(['api'])), { ...common, mode: 'ask', ...text });
  assert.deepEqual(send({ request: '調べて', mode: 'plan', target: 'web' }, shop(['api', 'web'])), {
    ...common,
    mode: 'plan',
    target: 'web',
    allowed_paths: [],
    ...text,
  });
  assert.deepEqual(send({ source: 'issue', issue: issueUrl, request: '書きかけ' }, shop(['api', 'web'])), {
    ...common,
    mode: 'ask',
    target: 'api',
    allowed_paths: [],
    issue_url: issueUrl,
  });
});

test('登録したプロジェクトの送信先は、識別値と同じ時に読んだものを見せ、二重に送らない', () => {
  // 一覧を読んだ後に接続先が増えた。識別値は、後から読んだ内容を指す。
  const settings: Catalog = { ...registered, recipients: [codex] };
  const value = draft({ project: 'shop', request: '調べて' });
  const plan = settle(settings, value, undefined, shop(['api'], { recipients: [codex, claude] }));
  assert.match(sendNote(settings, plan), /まず Codex.*Claude Code（Anthropic、API キー）に引き継ぐ/);
  const sent = toInput(settings, value, plan);
  assert.equal(sent.preview, 'p1');
  assert.ok(!('recipients' in sent));
  // 確認が済むまでは、一覧の送信先をこのプロジェクトのものとして見せない。
  assert.equal(sendNote(settings, settle(settings, value)), '');
});

test('読み直した内容の変更点だけを示し、別のプロジェクトとは比べない', () => {
  const first = follow(null, { key: 'shop#0', project: 'shop', preview: shop(['api']) });
  assert.deepEqual(first.changes, []);
  const failed = follow(first, { key: 'shop#1', project: 'shop', error: '接続できません' });
  const next = { key: 'shop#2', project: 'shop', preview: shop(['web'], { preview: 'p2' }) };
  assert.deepEqual(follow(failed, next).changes, [
    '作業対象 web が加わりました',
    '作業対象 api がなくなりました',
  ]);
  assert.deepEqual(follow(first, { ...next, preview: shop(['api']) }).changes, []);
  assert.deepEqual(follow(first, { ...next, project: 'other' }).changes, []);
});

test('確認の前に送ろうとした案内は、確認が進むと替わり、済んだ後まで残らない', () => {
  const early = settleShop({ request: '調べて' }).problem;
  assert.deepEqual([early?.field, early?.unchecked], ['project', true]);
  const unread = shop(['api'], { context_fault: fault });
  assert.equal(settleShop({ request: '調べて' }, unread).problem?.unchecked, true);
  // 入力の不足は、確認が済んでも消さない。
  assert.equal(settleShop({}, shop(['api'])).problem?.unchecked, undefined);

  const note = (change: Partial<ProjectLook>) =>
    checkNote({ loading: false, changes: [], reload: () => {}, ...change });
  assert.match(note({ loading: true }) ?? '', /確認しています.*残っています/);
  // プロジェクトか規約を読めなければ、止まっている理由を残す。
  assert.equal(note({ error: '接続できません' }), null);
  assert.equal(note({ preview: unread }), null);
  assert.match(note({ preview: shop(['api']) }) ?? '', /確認できました.*もう一度「依頼する」/);
  // 変更点の案内にも次の操作があるので、同じことを 2 か所で示さない。
  assert.equal(note({ preview: shop(['api']), changes: ['規約の内容が変わりました'] }), '');
});

test('更新で断られた後は、同じ入力のまま、読み直した版だけを送る', () => {
  const send = (preview: ProjectPreview) => {
    const { plan, problem, value } = settleShop({ request: '調べて' }, preview);
    assert.equal(problem, null);
    return toInput(registered, value, plan);
  };
  const before = send(shop(['api']));
  assert.deepEqual(send(shop(['api'], { preview: 'p2' })), { ...before, preview: 'p2' });
});

/** 前の内容で依頼を断られ、控えを取って読み直した後の状態。change は、その後に人が変えた欄。 */
const reread = (
  before: Partial<Draft>,
  preview: ProjectPreview,
  after: ProjectPreview,
  change: Partial<Draft> = {},
) => {
  const { plan, value } = settleShop(before, preview);
  return settleShop({ ...rememberTarget(value, plan), ...change }, after);
};

test('古い内容で断られた可能性がある 400 と 409 だけ、今の内容を読み直す', () => {
  const statuses = [0, 400, 401, 403, 404, 409, 500, 503, 504];
  assert.deepEqual(
    statuses.filter((status) => needsReread(new ApiError(status, '理由'))),
    [400, 409],
  );
});

test('自動で決まっていた対象が改名されたら、残った 1 つへ替えず、選び直した対象と版だけを送る', () => {
  const renamed = shop(['web'], { preview: 'p2' });
  const writing = { request: '直す', mode: 'plan', criteria: '条件', paths: 'src' };
  assert.equal(settleShop(writing, shop(['api'])).plan.registered?.automatic, true);

  const stopped = reread(writing, shop(['api']), renamed);
  assert.deepEqual([stopped.plan.registered?.target, stopped.plan.registered?.lost], ['', 'api']);
  assert.equal(stopped.problem?.field, 'target');
  // 「未選択」へ戻すと 1 つに決まってしまうので、候補に出さない。
  assert.deepEqual(stopped.field, {
    value: 'api',
    options: [
      ['api', 'api（今は使えません）'],
      ['web', 'web'],
    ],
  });
  // 読み直しに続けて失敗しても、控えた対象を忘れない。
  const again = rememberTarget(stopped.value, stopped.plan);
  assert.equal(settleShop(again, renamed).problem?.field, 'target');

  const { plan, problem, value } = settleShop({ ...again, target: 'web', shown: '' }, renamed);
  assert.equal(problem, null);
  assert.deepEqual(toInput(registered, value, plan), {
    project: 'shop',
    mode: 'plan',
    backend: 'docker',
    preview: 'p2',
    target: 'web',
    allowed_paths: ['src'],
    title: '直す',
    request: '直す',
    criteria: ['条件'],
  });
});

test('読み直しても同じ対象なら続けられ、候補が増えたときと対象が要らないときは普段と同じにする', () => {
  const writing = { request: '直す', mode: 'plan' };
  const same = reread(writing, shop(['api']), shop(['api'], { preview: 'p2' }));
  assert.deepEqual([same.plan.registered?.target, same.problem], ['api', null]);
  const more = reread(writing, shop(['api']), shop(['api', 'web']));
  assert.deepEqual([more.field?.value, more.problem?.field], ['', 'target']);
  assert.match(more.problem?.message ?? '', /複数の候補/);
  const ask = reread(writing, shop(['api']), shop(['web']), { mode: 'ask' });
  assert.deepEqual([ask.plan.notes, ask.problem], [true, null]);
  assert.equal(changeProject(draft({ shown: 'api' }), 'memo').shown, '');
});

test('対象がすべて使えなくなっても、開発の依頼を黙って相談に替えない', () => {
  const writing = { request: '直す', mode: 'plan' };
  const gone = [shop([], { preview: 'p2' }), shop(['api'], { faults: { api: fault } })];
  for (const after of gone) {
    const stopped = reread(writing, shop(['api']), after);
    assert.deepEqual([stopped.plan.registered?.lost, stopped.problem?.field], ['api', 'target']);
    assert.match(stopped.field?.options[0][1] ?? '', /作業先なし/);
    // 本人が「作業先なし」を選んだときだけ、コードを読まない相談として送れる。
    const chosen = settleShop({ ...stopped.value, target: '', shown: '' }, after);
    assert.deepEqual([chosen.plan.mode, chosen.plan.notes, chosen.problem], ['ask', true, null]);
  }
});

test('開発の途中で対象が読むだけになっても、本人が選び直すまで相談に替えない', () => {
  const after = shop(['api'], { read_only: { api: limited } });
  for (const target of ['', 'api']) {
    const stopped = reread({ request: '直す', mode: 'plan', target }, shop(['api']), after);
    assert.deepEqual([stopped.plan.registered?.lost, stopped.problem?.field], ['api', 'target']);
    const cleared = settleShop({ ...stopped.value, target: '', shown: '' }, after);
    assert.ok(cleared.field?.options.some(([name]) => name === 'api'));
    const asked = settleShop({ ...cleared.value, target: 'api' }, after);
    assert.deepEqual([asked.plan.mode, asked.plan.registered?.target, asked.problem], ['ask', 'api', null]);
  }
});

test('Issue で決まっていた対象が替わるときも、本人が選ぶまで送らない', () => {
  const issue = { source: 'issue', issue: issueUrl } as const;
  const moved = (names: Record<string, TargetDefinition>) => {
    const base = shop([], { preview: 'p2' });
    return { ...base, definition: { ...base.definition, targets: names } };
  };
  const renamed = moved({ server: targets.api });
  const stopped = reread(issue, shop(['api', 'web']), renamed);
  assert.deepEqual([stopped.plan.registered?.lost, stopped.problem?.field], ['api', 'target']);
  assert.equal(stopped.value.issue, issueUrl);
  const followed = settleShop({ ...stopped.value, target: '', shown: '' }, renamed);
  assert.deepEqual([followed.plan.registered?.target, followed.problem], ['server', null]);

  // 前の対象が別のリポジトリになり、Issue に合う対象がほかにできた。
  const swapped = reread(issue, shop(['api']), moved({ api: targets.web, server: targets.api }));
  assert.deepEqual([swapped.plan.registered?.target, swapped.problem?.field], ['api', 'target']);
  assert.match(swapped.problem?.message ?? '', /別のリポジトリ/);
});

test('変更点に、許可の変更と、同じ名前のまま替わった場所も示す', () => {
  const between = (before: ProjectPreview, after: ProjectPreview) => {
    const first = follow(null, { key: 'shop#0', project: 'shop', preview: before });
    return follow(first, { key: 'shop#1', project: 'shop', preview: after }).changes;
  };
  // 許可は定義の外で変わるので、確認値は同じままになる。
  const refused = shop(['api'], { faults: { api: fault } });
  assert.deepEqual(between(shop(['api']), refused), ['作業対象 api が使えなくなりました']);
  assert.deepEqual(between(refused, shop(['api'])), ['作業対象 api が使えるようになりました']);
  const readable = shop(['api'], { read_only: { api: limited } });
  assert.deepEqual(between(refused, readable), ['作業対象 api が使えるようになりました（相談や調査だけ）']);
  assert.deepEqual(between(shop(['api']), readable), [
    '作業対象 api は、相談や調査だけに使えるようになりました',
  ]);
  assert.deepEqual(between(readable, shop(['api'])), [
    '作業対象 api を、コードを変える依頼にも使えるようになりました',
  ]);

  const base = shop(['api'], { preview: 'p2' });
  const swapped = { ...base, definition: { ...base.definition, targets: { api: targets.docs } } };
  // 移動と同時に変更範囲の指定が消えたら、移動先では全体を変更できることまで示す。
  assert.deepEqual(between(shop(['api']), swapped), [
    '作業対象 api のリポジトリが https://git.example.com/shop/docs.git に変わりました。今の取得範囲はリポジトリ全体です。今の変更範囲はリポジトリ全体です',
  ]);
  const elsewhere = shop(['api'], { preview: 'p2', url: 'https://git.example.com/shop/new.git' });
  assert.deepEqual(between(shop(['api']), elsewhere), [
    '登録した Git の場所が https://git.example.com/shop/new.git に変わりました',
  ]);

  // 件数が多いと後ろは畳まれるので、送信先の変更は先頭に出す。
  const alone = shop(['api'], { recipients: [codex] });
  const joined = shop(['api', 'web'], { preview: 'p2', recipients: [codex, claude] });
  assert.deepEqual(between(alone, joined), [
    'AI の送信先が Codex（OpenAI、定額契約）、Claude Code（Anthropic、API キー）に変わりました',
    '作業対象 web が加わりました',
  ]);
  const closed = shop(['api'], { preview: 'p2', recipients: [] });
  assert.deepEqual(between(alone, closed), ['AI の送信先がなくなりました']);
});

test('更新で断られた理由は、変更点の案内が出たら重ねず、ほかのエラーと入力欄のエラーは隠さない', () => {
  const look = (change: Partial<ProjectLook>): ProjectLook => ({
    loading: false,
    changes: [],
    reload: () => {},
    ...change,
  });
  const updated = look({ preview: shop(['api']), changes: ['規約の内容が変わりました'] });
  const refused = (status: number, message: string) => ({
    message,
    outdated: isOutdated(new ApiError(status, message)),
  });
  for (const problem of [
    refused(
      409,
      'プロジェクトの定義か規約、または AI の送信先が、確認した後に更新されました。内容を確認し直してから依頼してください',
    ),
    refused(400, '指定した対象は repositories.yaml にありません。選べる対象: shop'),
  ]) {
    assert.equal(replacement(problem, updated), '');
    // 変更点を示せない間は、断られた理由がほかのどこにも出ない。
    for (const other of [{ loading: true }, { error: '接続できません' }, { preview: shop(['api']) }])
      assert.equal(replacement(problem, look(other)), null);
  }
  for (const problem of [
    refused(409, '同じ依頼キーで異なる依頼が登録されています'),
    refused(400, '作業環境 node は使えません（未登録）。別の作業環境を選ぶか、運用者に登録を確認してください'),
    refused(503, '連携先の結果を確認できません。接続先、認証、権限を確認してください'),
    { field: 'target', message: '選び直してください。' } as const,
  ])
    assert.equal(replacement(problem, updated), null);
  assert.equal(replacement(null, updated), null);
});

test('選んでいた作業環境が更新で使えなくなったら、自動選択に替えず、入力を残して選び直してもらう', () => {
  const writing = { request: '直す', mode: 'plan', criteria: '条件', target: 'api', environment: 'node' };
  const redefined = (api: TargetDefinition) => {
    const base = shop([], { preview: 'p2' });
    return { ...base, definition: { ...base.definition, targets: { api } } };
  };
  const python = redefined({ ...targets.api, environments: ['python'] });
  const unlisted = redefined({ repository: targets.api.repository });
  for (const after of [python, unlisted]) {
    const stopped = reread(writing, shop(['api']), after);
    assert.equal(stopped.problem?.field, 'environment');
    assert.match(stopped.problem?.message ?? '', /作業環境 node は、今は使えません.*選び直して/);
    assert.equal(stopped.plan.environment, 'node');
    assert.deepEqual(stopped.value, draft({ project: 'shop', ...writing, shown: 'api' }));

    // 自動選択で送るのは、本人が選び直したときだけ。
    const automatic = settleShop({ ...stopped.value, environment: '' }, after);
    assert.equal(automatic.problem, null);
    assert.ok(!('environment' in toInput(registered, automatic.value, automatic.plan)));
  }
  const chosen = settleShop({ ...writing, environment: 'python' }, python);
  assert.equal(chosen.problem, null);
  assert.equal(toInput(registered, chosen.value, chosen.plan).environment, 'python');

  const options: [string, string][] = [
    ['', '自動選択'],
    ['python', 'python'],
  ];
  assert.deepEqual(keepLost('node', options), [['node', 'node（今は使えません）'], ...options]);
  assert.deepEqual([keepLost('', options), keepLost('python', options)], [options, options]);
});

test('作業環境は、対象を選び直した後の候補にもなければ止め、環境を使わない相談は止めない', () => {
  const writing = { request: '直す', mode: 'plan', target: 'api', environment: 'node' };
  // 対象がなくなった間は対象だけを直してもらい、環境の指定は控えておく。
  const gone = reread(writing, shop(['api']), shop(['web']));
  assert.deepEqual(
    [gone.problem?.field, gone.plan.environment, gone.value.environment],
    ['target', '', 'node'],
  );
  const moved = settleShop({ ...gone.value, target: 'web', shown: '' }, shop(['web']));
  assert.equal(moved.problem?.field, 'environment');

  const ask = settleShop({ ...writing, mode: 'ask' }, shop(['api']));
  assert.equal(ask.problem, null);
  assert.ok(!('environment' in toInput(registered, ask.value, ask.plan)));
});

test('従来のプロジェクトでも、設定から消えた作業環境と実行先を、既定のものに替えて送らない', () => {
  const value = draft({ project: 'warehouse', request: '直す', environment: 'node', backend: 'docker' });
  assert.equal(check(value, settle(catalog, value)), null);
  const warehouse = project({ environments: ['python'], backends: ['trial'] });
  const updated = { ...catalog, projects: { ...catalog.projects, warehouse } };
  const field = (change: Partial<Draft>) => {
    const next = { ...value, ...change };
    return check(next, settle(updated, next))?.field;
  };
  assert.equal(field({}), 'environment');
  assert.equal(field({ mode: 'prepare' }), 'environment');
  assert.equal(field({ environment: '' }), 'backend');
  assert.equal(field({ environment: 'python', backend: 'trial' }), undefined);
  // 選んでいなければ、今までどおり既定に従う。
  assert.equal(field({ environment: '', backend: '' }), undefined);
  assert.equal(lostChoice(settle(updated, draft({ ...value, project: 'removed' }))), null);
});

test('選んでいた規約が設定から消えたら、既定の規約に替えず、選び直すまで送らない', () => {
  const contexts = (names: string[], environments: string[] = []): Catalog => ({
    ...catalog,
    projects: { ...catalog.projects, stock: project({ contexts: names, environments }) },
  });
  const value = draft({ request: '調べて', context: 'base' });
  assert.equal(check(value, settle(catalog, value)), null);
  for (const settings of [contexts(['shared']), contexts(['shared'], ['node']), contexts([])]) {
    const plan = settle(settings, value);
    assert.equal(plan.context, 'base');
    assert.equal(check(value, plan)?.field, 'context');
  }
  const again = { ...value, context: 'shared' };
  assert.equal(check(again, settle(contexts(['shared']), again)), null);
  // 選んでいなければ、今までどおり既定に従う。
  assert.equal(settle(contexts(['base']), draft()).context, 'base');
});

test('依頼できるプロジェクトがなくなったら、運用者への確認と、入力が残ることを示す', () => {
  const value = draft({ project: 'shop', request: '書きかけ' });
  const empty = settle({ ...catalog, projects: {} }, value);
  assert.match(check(value, empty)?.message ?? '', /運用者に登録を確認.*残っています/);
  assert.equal(check(value, settle(catalog, value))?.message, '対象のプロジェクトを確認してください。');
});

test('承認していない開発の提案を引き継ぐときだけ、種類の初期値を開発の提案にする', () => {
  const outputs: TaskRow['outputs'] = [
    { ref: 'a@1', kind: 'research' },
    { ref: 'a@2', kind: 'plan' },
  ];
  assert.equal(continuedMode({ state: 'proposal', outputs }, 'a@2'), 'plan');
  assert.equal(continuedMode({ state: 'proposal', outputs }, 'a@1'), '');
  assert.equal(continuedMode({ state: 'delivered', outputs }, 'a@2'), '');
  assert.equal(continuedMode({ state: 'proposal' }, 'a@2'), '');

  // 対象が 1 つに決まれば、その対象の作業環境を使える依頼になる。
  const value = draft({ project: '', mode: 'plan', request: '進める', refs: ['a@2'] });
  const plan = settle(registered, value, 'shop', shop(['api']));
  assert.equal(check(value, plan), null);
  const sent = toInput(registered, value, plan);
  assert.deepEqual([sent.mode, sent.target, sent.from], ['plan', 'api', ['a@2']]);
  // 開発を選べないプロジェクトでは、選べる種類に戻る。
  assert.equal(settle(registered, value, 'shop', shop([])).mode, 'ask');
});

test('成果の元のプロジェクトが設定から消えたら、理由を示し、外した後も本人が選ぶまで決めない', () => {
  const value = draft({ project: '', request: '書きかけ', refs: ['a@1'] });
  assert.equal(settle(registered, value, 'old-shop').project, '');
  const html = renderToStaticMarkup(createElement(MissingOrigin, { project: 'old-shop', onRelease: () => {} }));
  assert.match(html, /role="alert".*old-shop.*今の設定にありません.*残ります.*成果を外してプロジェクトを選ぶ/);

  const released = changeProject(value, 'old-shop');
  assert.deepEqual([released.request, released.refs], ['書きかけ', []]);
  assert.equal(settle(registered, released).project, '');
  assert.equal(check(released, settle(registered, released))?.field, 'project');
  assert.equal(settle(registered, changeProject(released, 'stock')).project, 'stock');
});

const briefOf = (look: ProjectLook, entry: RegisteredProject = {}, unfit = ''): string =>
  renderToStaticMarkup(
    createElement(ProjectBrief, { entry, look, unfit, onChooseBackend: () => {}, orchestrated: true }),
  );

test('プロジェクトの状態は、止める理由と次の操作を示し、使えない対象の詳細は畳む', () => {
  const lookAt = (change: Partial<ProjectLook>): ProjectLook => ({
    loading: false,
    changes: [],
    reload: () => {},
    ...change,
  });
  const brief = (change: Partial<ProjectLook>, entry: RegisteredProject = {}) => briefOf(lookAt(change), entry);
  const update = (change: Partial<ProjectLook>, lost: LostChoice | null = null) =>
    renderToStaticMarkup(createElement(ProjectUpdate, { look: lookAt(change), lost }));
  assert.match(brief({}, { fault }), /role="alert".*repositories\.yaml.*ほかのプロジェクト/);
  assert.match(brief({ loading: true }), /role="status".*入力を続けられます/);
  assert.match(brief({ error: '認証を確認してください' }), /認証を確認してください.*もう一度確認する/);
  assert.match(brief({ preview: shop([]) }), /作業対象の定義がない/);
  const seen = {
    preview: shop(['api'], { faults: { web: fault }, warnings: ['AI の接続先がありません'] }),
    changes: ['規約の内容が変わりました'],
  };
  const partial = brief(seen);
  assert.match(partial, /AI の接続先がありません/);
  assert.match(partial, /<details(?![^>]* open="").*使えない作業対象 1 件.*repositories\.yaml/);
  const reading = brief({ preview: shop(['api'], { read_only: { api: limited } }) });
  assert.match(reading, /<details(?![^>]* open="").*相談や調査だけに使える作業対象 1 件.*作業環境がありません/);
  assert.doesNotMatch(reading, /使えない作業対象|定義がない/);
  // 更新の知らせは 1 か所だけに出し、送信への返事としてすぐに読み上げる。
  assert.doesNotMatch(partial, /規約の内容が変わりました|更新されました/);
  assert.match(
    update(seen),
    /role="alert".*更新されました.*規約の内容が変わりました.*入力は残しています.*使う規約を確認/,
  );
  // 選び直しが要るときは、送る前にそれを示す。どの版を見ているかも、受付後の記録と照らせる形で出す。
  const renamed = update(
    { preview: shop(['api']), changes: ['作業対象 web がなくなりました'] },
    { field: 'target', label: '作業対象', name: 'web' },
  );
  assert.match(renamed, /入力は残しています.*作業対象 web の代わり.*選び直して.*今の版は.*aaaaaaaa</);
  const refitted = update(
    { preview: shop(['api']), changes: ['作業対象 api の設定が変わりました'] },
    { field: 'environment', label: '作業環境', name: 'node' },
  );
  // 作業環境はいつも見える所で選ぶ。閉じた欄の中にある規約だけは、欄の名前も添える。
  assert.match(refitted, /作業環境 node の代わりに使うものを「作業環境」で選び直して/);
  const ruled = update(
    { preview: shop(['api']), changes: ['選べる規約が shared に変わりました'] },
    { field: 'context', label: '規約', name: 'base' },
  );
  assert.match(ruled, /規約 base の代わり.*「実行の設定・変更範囲」の「規約」で選び直して/);
  assert.equal(update({ preview: shop(['api']) }), '');
  // 問題がなければ、閉じた 1 行だけを出す。読みたい人は、どの Git から読んだかも確かめられる。
  const calm = brief({ preview: shop(['api']) });
  assert.doesNotMatch(calm, /role=|<details[^>]* open=""/);
  assert.match(calm, /<details.*使う規約を確認.*https:\/\/github\.com\/example\/shop.*sacty-base/);
});

/** 畳んだ部分を開かなくても見える文字。 */
const visible = (html: string): string =>
  html.replace(/<\/summary>.*?<\/details>/g, '').replace(/<[^>]*>/g, ' ');

test('長い注意と変更点は要点だけを見せ、全文は閉じた欄で読めるようにする', () => {
  const warnings = [1, 2, 3, 4, 5].map((n) => `要点 ${n} です。${'詳しい説明'.repeat(30)}${n}`);
  const look: ProjectLook = {
    loading: false,
    changes: ['甲', '乙', '丙', '丁', '戊'].map((name) => `作業対象 ${name} が加わりました`),
    reload: () => {},
    preview: shop(['api'], { warnings }),
  };
  const brief = briefOf(look);
  const shown = visible(brief);
  assert.match(shown, /知っておくこと 5 件.*要点 1 です.*要点 2 です.*全文を読む（5 件）/);
  assert.doesNotMatch(shown, /要点 3|詳しい説明/);
  for (const warning of warnings) assert.ok(brief.includes(warning));

  const update = renderToStaticMarkup(createElement(ProjectUpdate, { look, lost: null }));
  assert.match(visible(update), /甲.*乙.*丙.*ほかの変更点 2 件.*入力は残しています/);
  assert.doesNotMatch(visible(update), /丁|戊/);
  assert.match(update, /丁.*戊/);
  assert.doesNotMatch(brief + update, /<details[^>]* open=""/);
});

test('依頼を止める内容は、誰が何を直すかを注意より先に見せ、理由は畳む', () => {
  const message = '実装を始められません。規約の Git で禁止を見直してください';
  const stops = [{ message, reasons: ['team/a.rules: 使えない書き方です。'] }];
  const look = { loading: false, changes: [], reload: () => {} };
  const html = briefOf({ ...look, preview: shop(['api'], { stops, warnings: ['対象は使いません'] }) });
  const shown = visible(html);
  assert.match(shown, /受け付けない依頼.*実装を始められません。規約の Git.*もう一度確認する.*対象は使いません/);
  assert.doesNotMatch(shown, /a\.rules/);
  assert.match(html, /team\/a\.rules: 使えない書き方/);
  // 送信ボタンの近くの案内から、フォーカスを移せる。
  assert.match(html, /<div(?=[^>]* data-stops="")[^>]* tabindex="-1"[^>]*>.*受け付けない依頼/i);
});

test('補助ファイルを渡せない実行先では送る前に止め、本人が選び直すまで別の実行先に替えない', () => {
  const writing = { request: '調べて', criteria: '条件' };
  const packed = shop(['api'], { pack_backends: ['trial'] });
  const stopped = reread(writing, shop(['api']), packed);
  assert.deepEqual([stopped.problem?.field, stopped.plan.backend], ['backend', 'docker']);
  assert.match(stopped.problem?.message ?? '', /docker .*補助ファイル.*選んでください/);
  assert.deepEqual([stopped.value.request, stopped.value.criteria], ['調べて', '条件']);

  const { plan, problem, value } = settleShop({ ...stopped.value, backend: 'trial' }, packed);
  assert.equal(problem, null);
  const sent = toInput(registered, value, plan);
  assert.deepEqual([sent.backend, sent.preview, sent.request], ['trial', 'p1', '調べて']);
  // 実行先で変わらなければ、何も言わない。確認が済むまでは、使えないとも決めない。
  assert.equal(settleShop(writing, shop(['api'])).problem, null);
  assert.equal(settleShop(writing).plan.registered?.unfit, '');

  const look = { loading: false, changes: [], reload: () => {}, preview: packed };
  assert.match(
    visible(briefOf(look, {}, 'docker')),
    /実行先 docker では、相談も.*trial です.*実行先を選び直す/,
  );
  assert.doesNotMatch(briefOf(look), /補助ファイル/);
});

test('選んだ対象の Git とブランチを示し、決まらない間は何も示さない', () => {
  const preview = shop(['api', 'docs']);
  assert.equal(targetPlace(preview, 'api'), 'https://github.com/example/shop-api · 既定のブランチ');
  preview.definition.targets.docs = { ...targets.docs, branch: 'next' };
  assert.match(targetPlace(preview, 'docs'), / · next$/);
  for (const name of ['', 'constructor']) assert.equal(targetPlace(preview, name), '');
  assert.equal(targetPlace(undefined, 'api'), '');
});

test('取得範囲を変更範囲と分けて示し、変更範囲が省かれていれば取得範囲と同じにする', () => {
  const limited = (change: Partial<TargetDefinition>, preview = 'p1') => {
    const base = shop(['api'], { preview });
    const api = { repository: targets.api.repository, environments: ['node'], ...change };
    return { ...base, definition: { ...base.definition, targets: { api } } };
  };
  const planned = (preview: ProjectPreview) => settleShop({ request: '直す', mode: 'plan' }, preview).plan;
  const both = limited({ source_paths: ['src', 'test'], allowed_paths: ['src'] });
  assert.match(scopeNote(registered, planned(both)), /取得範囲は src、test です。変更範囲は src です/);
  const open = planned(limited({ source_paths: ['src', 'test'] }));
  assert.match(scopeNote(registered, open), /取得範囲は src、test です。変更範囲は src、test です/);
  assert.deepEqual(open.registered?.scope, ['src', 'test']);

  assert.match(targetPlace(both, 'api'), / · 既定のブランチ · 取得範囲 src、test$/);
  const many = limited({ source_paths: ['a', 'b', 'c', 'd'] });
  assert.match(targetPlace(many, 'api'), / · 取得範囲 a、b、c ほか 1 件$/);

  // 変更範囲が同じでも、確認した後に取得範囲が広がったことを知らせる。
  assert.deepEqual(changesBetween(both, limited({ allowed_paths: ['src'] }, 'p2')), [
    '作業対象 api の設定が変わりました。今の取得範囲はリポジトリ全体です',
  ]);
});

test('範囲が長くて省くときは、加わった指定と残りの件数を先に示し、取得と変更を分けて知らせる', () => {
  const changed = (before: Partial<TargetDefinition>, after: Partial<TargetDefinition>) => {
    const [old, now] = [before, after].map((change, index) => {
      const base = shop(['api'], { preview: `p${index}` });
      const api = { repository: targets.api.repository, ...change };
      return { ...base, definition: { ...base.definition, targets: { api } } };
    });
    const [text = '', ...others] = changesBetween(old, now);
    assert.deepEqual(others, []);
    return text.replace('作業対象 api の設定が変わりました', '');
  };
  const allowed_paths = ['a'];
  const fetched = (before: string[] | undefined, after: string[]) =>
    changed({ source_paths: before, allowed_paths }, { source_paths: after, allowed_paths });
  const whole = '（全件は、この対象の「実行の設定・変更範囲」）';

  // 先頭の 3 件と件数が同じでも、入れ替わった 4 件目が分かる。
  assert.equal(
    fetched(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'e']),
    `。取得範囲に加わった指定は e です。取得範囲からなくなった指定は d です。今の取得範囲は a、b、c ほか 1 件 です${whole}`,
  );
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assert.equal(
    fetched(['a', 'b', 'c'], many),
    `。取得範囲に加わった指定は d、e、f、g、h です。今の取得範囲は a、b、c ほか 5 件 です${whole}`,
  );
  // 一度に多く加わっても長くせず、残りの件数と全件を読める場所を示す。
  const dozens = Array.from({ length: 40 }, (_, index) => `n${index + 1}`);
  assert.equal(
    fetched(['a', 'b', 'c'], ['a', 'b', 'c', ...dozens]),
    `。取得範囲に加わった指定は n1、n2、n3、n4、n5 ほか 35 件 です。今の取得範囲は a、b、c ほか 40 件 です${whole}`,
  );
  assert.match(
    fetched(many, ['a', 'b', 'c', 'd']),
    /^。取得範囲からなくなった指定は e、f、g ほか 1 件 です。今の取得範囲は a、b、c ほか 1 件 です/,
  );
  assert.match(
    fetched(undefined, many),
    /^。前の取得範囲はリポジトリ全体でした。今の取得範囲は a、b、c ほか 5 件/,
  );
  assert.match(
    fetched(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c']),
    /^。取得範囲は並び順だけが変わりました。今の取得範囲は d、a、b ほか 1 件/,
  );
  // 親のパスに含まれる指定でも、書かれた違いとして示す。
  assert.match(
    fetched(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd', 'a/x']),
    /^。取得範囲に加わった指定は a\/x です。今の取得範囲は a、b、c ほか 2 件/,
  );
  // 全件を見せられる長さなら、今の範囲だけで足りる。
  assert.equal(fetched(many, ['a', 'b', 'h']), '。今の取得範囲は a、b、h です');

  const source_paths = many;
  assert.equal(
    changed({ source_paths, allowed_paths: ['a'] }, { source_paths, allowed_paths: ['a', 'b'] }),
    '。今の変更範囲は a、b です',
  );
  assert.match(
    changed(
      { source_paths, allowed_paths: ['a', 'b', 'c'] },
      { source_paths, allowed_paths: many.slice(0, 4) },
    ),
    /^。変更範囲に加わった指定は d です。今の変更範囲は a、b、c ほか 1 件 です（全件は、[^。]*）$/,
  );
  assert.equal(
    changed({ source_paths: ['a'] }, { source_paths: ['a', 'b'] }),
    '。今の取得範囲は a、b です。変更範囲も同じように変わりました',
  );
  // 範囲のほかの設定だけが変わったときは、範囲に触れない。
  assert.equal(changed({ source_paths }, { source_paths, branch: 'next' }), '');

  // リポジトリも替わったときは、変わらない側の範囲も添える。範囲が同じなら、場所の変更だけを示す。
  const { repository } = targets.docs;
  const moved = `作業対象 api のリポジトリが ${repository} に変わりました`;
  assert.equal(
    changed({ source_paths: ['a', 'b'], allowed_paths }, { repository, source_paths: ['a', 'b'] }),
    `${moved}。今の取得範囲は a、b です。今の変更範囲は a、b です`,
  );
  assert.equal(
    changed({ source_paths: ['a', 'b'], allowed_paths }, { repository, allowed_paths }),
    `${moved}。今の取得範囲はリポジトリ全体です。今の変更範囲は a です`,
  );
  assert.equal(changed({ source_paths, allowed_paths }, { repository, source_paths, allowed_paths }), moved);
});

test('承認の前に PR を自動で作る依頼では、作成先と承認の場所を送る前に示す', () => {
  const stock = project({ github: 'example/stock', pr_first: true });
  const connected = { ...catalog, projects: { ...catalog.projects, stock } };
  const note = (change: Partial<Draft>, settings: Catalog = connected) =>
    draftNote(settings, settle(settings, draft(change)));
  for (const mode of ['ask', 'plan', 'quick', 'auto']) {
    assert.match(note({ mode }), /承認を待たずに example\/stock にドラフト PR を自動で作成.*GitHub.*マージ/);
  }
  // コードを変えない種類と、サーバーが自動の作成を示さないプロジェクトでは、書き込むように見せない。
  assert.equal(note({ mode: 'research' }), '');
  assert.equal(note({ mode: 'inspect' }), '');
  assert.equal(note({ mode: 'plan' }, catalog), '');
  assert.equal(note({ project: 'removed', mode: 'plan' }), '');
});

const automatic = /ドラフト PR を自動で作成します/;
const conditional =
  /ドラフト PR を自動で作成します.*ただし、.*自動では作成しないことがあります。作業環境を指定すると/;
const never = /デモ応答を使います.*ドラフト PR は自動では作成しません。$/;

test('デモ応答で動くかは、実行先ではなく実際に使う作業環境で決め、PR を自動で作るかを示す', () => {
  const notes = (environments: string[], change: Partial<Draft> = {}) => {
    const settings = simulating(environments);
    const plan = settle(settings, draft({ mode: 'plan', ...change }));
    return [demoNote(plan), draftNote(settings, plan)];
  };
  const created = (values: string[]) => {
    assert.equal(values[0], '');
    assert.match(values[1], automatic);
    assert.doesNotMatch(values[1], /デモ応答/);
  };
  const simulated = (values: string[]) => {
    assert.match(values[0], never);
    assert.equal(values[1], '');
  };
  created(notes([]));
  simulated(notes([], { backend: 'trial' }));
  // 作業環境のイメージは、どちらの向きにも実行先のものに代わる。
  for (const backend of ['docker', 'trial']) {
    created(notes(['node'], { backend }));
    simulated(notes(['sample'], { backend }));
    // 自動選択では受付後に決まるので条件を添え、指定すればその作業環境の扱いだけを示す。
    const open = notes(['node', 'sample'], { backend });
    assert.equal(open[0], '');
    assert.match(open[1], conditional);
    created(notes(['node', 'sample'], { backend, environment: 'node' }));
    simulated(notes(['node', 'sample'], { backend, environment: 'sample' }));
  }
  // デモ用の実行先で作業環境を選ぶ間は、候補がどれも実際の AI を使っていても決まらない。
  assert.match(notes(['node', 'go'], { backend: 'trial' })[1], conditional);
  created(notes(['node', 'go']));
  // コードを変えない依頼では、PR に触れない。
  const asked = notes(['sample'], { mode: 'research' });
  assert.match(asked[0], /デモ応答を使います/);
  assert.doesNotMatch(asked.join(''), /PR/);
});

test('作業環境の選択肢で、今の実行先ではデモ応答を使うものを見分けられる', () => {
  const settings = simulating(['node', 'sample']);
  const options = (change: Partial<Draft>) => environmentOptions(settings, settle(settings, draft(change)));
  assert.deepEqual(options({}), [
    ['', '自動選択'],
    ['node', 'node'],
    ['sample', 'sample（デモ応答）'],
  ]);
  assert.deepEqual(options({ environment: 'gone' })[0], ['gone', 'gone（今は使えません）']);
});

test('登録したプロジェクトでも、今の実行先でデモ応答だけになる対象を、PR を作る対象に挙げない', () => {
  const { backends } = simulating([]);
  const settings: Catalog = { ...registered, backends };
  const preview = shop(['api', 'web'], {
    environments: { api: ['sample'], web: ['node', 'sample'] },
    pr_first: { api: 'example/shop-api', web: 'example/shop-web' },
  });
  const notes = (change: Partial<Draft>) => {
    const value = draft({ project: 'shop', request: '直す', mode: 'plan', ...change });
    const plan = settle(settings, value, undefined, preview);
    return [demoNote(plan), draftNote(settings, plan)];
  };
  const [, open] = notes({});
  assert.match(open, /GitHub の作業対象（web）に決まると/);
  assert.match(open, conditional);
  assert.match(notes({ target: 'web' })[1], conditional);
  for (const change of [{ target: 'api' }, { target: 'web', environment: 'sample' }]) {
    const [simulated, drafting] = notes(change);
    assert.match(simulated, never);
    assert.equal(drafting, '');
  }
  // デモ用の実行先でも、実際の AI を使う作業環境を指定すれば PR ができる。
  const [simulated, drafting] = notes({ target: 'web', environment: 'node', backend: 'trial' });
  assert.equal(simulated, '');
  assert.match(drafting, automatic);
  assert.doesNotMatch(drafting, /デモ応答/);
});

test('作業対象が決まらない間は PR を作る対象の名前を示し、決まればその対象の扱いだけを示す', () => {
  const preview = shop(['api', 'web'], { pr_first: { web: 'Example/shop-web' } });
  const note = (change: Partial<Draft>, shown: ProjectPreview | undefined = preview) =>
    draftNote(registered, settleShop({ request: '直す', mode: 'plan', ...change }, shown).plan);
  assert.match(note({}), /^作業対象が決まっていません。GitHub の作業対象（web）に決まると、.*PR を自動で作成/);
  assert.match(note({ target: 'web' }), /承認を待たずに Example\/shop-web にドラフト PR を自動で作成/);
  assert.doesNotMatch(note({ target: 'web' }), /決まっていません|決まると/);
  // 運用者の許可が別に要るようには示さない。
  for (const target of ['', 'web']) assert.doesNotMatch(note({ target }), /運用者|許可|デモ/);
  assert.equal(note({ target: 'api' }), '');
  // 登録したプロジェクトの相談は受付時に公開先を確定しない。書き込む対象を選べなければ、何も示さない。
  assert.equal(note({ mode: 'ask', target: 'web' }), '');
  assert.equal(note({}, shop(['api', 'web'])), '');
  const { pr_first } = preview;
  assert.equal(note({}, shop(['api', 'web', 'docs'], { pr_first, faults: { web: fault } })), '');
});

test('最初の画面に入力欄・送信・デモを出し、インラインのスタイルを使わない', () => {
  const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
  const api: Api = { get: unused, post: unused, text: unused };
  const render = (initialRefs: string[], settings = catalog) =>
    renderToStaticMarkup(
      createElement(NewTask, {
        api,
        catalog: settings,
        initialRefs,
        onCreated: () => {},
        notify: () => {},
        refresh: unused,
      }),
    );
  const only = render([], { ...registered, projects: {} });
  assert.match(only, /<option value="" selected="">選んでください<\/option>/);
  assert.doesNotMatch(only, /在庫表示のデモを試す|確認しています|style=/);
  const empty = render([], { ...catalog, projects: {} });
  assert.match(empty, /依頼できるプロジェクトがありません.*Git の URL を登録/);
  assert.doesNotMatch(empty, /<form/);
  const first = render([]);
  assert.match(first, /新しい依頼/);
  assert.match(first, /<textarea[^>]*name="request"/);
  assert.match(first, /type="submit"/);
  assert.match(first, /在庫表示のデモを試す/);
  assert.match(first, /<option value="" selected="">選んでください<\/option>/);
  assert.doesNotMatch(first, /<details[^>]* open=""|style=/);
  assert.doesNotMatch(first, /AI の送信先/);
  const told = render([], { ...catalog, projects: { stock: project() }, recipients: [codex, claude] });
  const [, note = ''] = /<p id="([^"]+)"[^>]*>AI の送信先は、まず Codex/.exec(told) ?? [];
  assert.ok(note && told.includes(`aria-describedby="${note}"`), told);
  assert.doesNotMatch(told, /ドラフト PR/);
  const drafting = project({ github: 'example/stock', pr_first: true });
  const warned = render([], { ...catalog, projects: { stock: drafting } });
  const [, warning = ''] = /<p id="([^"]+)"[^>]*>[^<]*example\/stock にドラフト PR/.exec(warned) ?? [];
  assert.ok(warning && warned.includes(`aria-describedby="${warning}"`), warned);
  // デモでは、PR が自動でできないことを同じ場所で伝える。
  const tried = render([], simulating(['sample']));
  const [, trial = ''] = /<p id="([^"]+)"[^>]*>実行先か作業環境がデモ応答を使います/.exec(tried) ?? [];
  assert.ok(trial && tried.includes(`aria-describedby="${trial}"`), tried);
  const child = render(['a@1']);
  assert.match(child, /この成果から依頼/);
  assert.match(child, /<select[^>]*name="project"[^>]* disabled=""/);
  assert.doesNotMatch(child, /在庫表示のデモを試す/);
});
