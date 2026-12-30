import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WithdrawalsNote } from '@/features/actions/review-notes';
import { TaskDetail } from '@/features/detail';
import { Withdrawals } from '@/features/detail/cautions';
import { initiallyOpen, MAX_LINES, parsePatch } from '@/features/detail/diff';
import {
  attention,
  behaviorStatus,
  checkStatus,
  citedRef,
  creatorLabel,
  currentOperation,
  followUpFacts,
  githubLink,
  issueAuthorLabel,
  latestRequest,
  observations,
  outputRows,
  pastDecisions,
  pipeline,
  reportGroups,
  sampleText,
  tabsFor,
  taskStatus,
} from '@/features/detail/model';
import { NavigationProvider } from '@/features/detail/parts';
import type { Api } from '@/lib/api';
import type {
  BehaviorRun,
  Candidate,
  Catalog,
  Check,
  DecisionRecord,
  Detail,
  Finding,
  Judgment,
  OutputKind,
  Report,
  Task,
  Withdrawal,
} from '@/lib/types';

const candidate: Candidate = {
  id: 'v1',
  digest: 'digest-1',
  paths: ['src/stock.mjs'],
  added: 1,
  deleted: 1,
  summary: '下限を設けました。',
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '0123456789abcdef',
    revision: 5,
    state: 'ready',
    stage: 'decide',
    input: {
      project: 'sample',
      title: '残数の表示を直す',
      request: '',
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
    context_digest: 'c'.repeat(64),
    reworks: 0,
    max_reworks: 2,
    retries: 0,
    runs: 1,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...overrides,
  };
}

function detail(overrides: Partial<Detail> = {}): Detail {
  return { task: task(), history: [], actions: [], decision: { verdict: 'pending' }, ...overrides };
}

const check = (exit: number): Check => ({
  command: ['node', '--test'],
  exit,
  output: '',
  truncated: false,
  duration_ms: 10,
});

const report = (lens: Report['lens'], signals: Report['signals'] = {}): Report => ({
  lens,
  digest: candidate.digest,
  summary: `${lens} の報告`,
  signals,
});

const judgment = (overrides: Partial<Judgment> = {}): Judgment => ({
  verdict: 'pass',
  action: '承認できます。',
  responses: [],
  ...overrides,
});

test('差分の行番号を数え、本文の「--- 」を見出しと取り違えない', () => {
  const [file] = parsePatch(
    [
      'diff --git a/src/stock.mjs b/src/stock.mjs',
      'index 1111111..2222222 100644',
      '--- a/src/stock.mjs',
      '+++ b/src/stock.mjs',
      '@@ -10,3 +20,3 @@ export',
      ' first',
      '--- old comment',
      '+++ new comment',
      ' last',
      '\\ No newline at end of file',
      '',
    ].join('\n'),
  );
  assert.equal(file.path, 'src/stock.mjs');
  assert.deepEqual([file.change, file.added, file.deleted], ['modified', 1, 1]);
  assert.deepEqual(
    file.lines.map(({ kind, before, after }) => [kind, before, after]),
    [
      ['hunk', undefined, undefined],
      ['context', 10, 20],
      ['delete', 11, undefined],
      ['add', undefined, 21],
      ['context', 12, 22],
      ['meta', undefined, undefined],
    ],
  );
});

test('追加、削除、名前変更を区別し、変更前の名前も残す', () => {
  const files = parsePatch(
    [
      'diff --git a/new file.txt b/new file.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new file.txt\t',
      '@@ -0,0 +1 @@',
      '+text',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-text',
      'diff --git a/old.txt b/moved.txt',
      'similarity index 100%',
      'rename from old.txt',
      'rename to moved.txt',
      '',
    ].join('\n'),
  );
  assert.deepEqual(
    files.map(({ path, previous, change }) => [path, previous, change]),
    [
      ['new file.txt', undefined, 'added'],
      ['gone.txt', undefined, 'deleted'],
      ['moved.txt', 'old.txt', 'renamed'],
    ],
  );
});

test('見出しから読めない名前は、件数が一致するときだけ一覧から補う', () => {
  const header = 'diff --git "a/\\001.txt" "b/\\001.txt"';
  const patch = `${header}\nBinary files differ\n`;
  assert.equal(parsePatch(patch, ['control.txt'])[0].path, 'control.txt');
  assert.equal(parsePatch(patch, ['other.txt', 'control.txt'])[0].path, header);
  assert.deepEqual(parsePatch(''), []);
});

test('大きな差分は表示行数を抑え、省いた行数を示す', () => {
  const body = Array.from({ length: MAX_LINES + 5 }, () => '+line').join('\n');
  const one = `diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -0,0 +1 @@\n${body}\n`;
  const files = parsePatch(one + one);
  assert.equal(files[0].lines.length, MAX_LINES);
  assert.equal(files[0].omitted, 6);
  assert.equal(files[0].added, MAX_LINES + 5);
  assert.deepEqual(initiallyOpen(files), [true, false]);
});

test('GitHub の Issue と PR 以外はリンクにしない', () => {
  const url = 'https://github.com/example/sample/pull/12';
  assert.equal(githubLink(url), url);
  for (const other of [
    undefined,
    'javascript:alert(1)',
    'https://github.com.example.com/example/sample/pull/12',
    'https://github.com/example/sample/pull/12?next=1',
    'http://github.com/example/sample/pull/12',
  ])
    assert.equal(githubLink(other), null);
});

test('検証の未実施、失敗、成功と、今の差分の結果か分からない場合を分ける', () => {
  const label = (overrides: Partial<Task>) => checkStatus(task({ candidate, ...overrides })).label;
  assert.equal(label({}), '未実施');
  assert.equal(label({ checks: [check(0), check(1)], checked: candidate.digest }), '失敗');
  assert.equal(label({ checks: [check(0)], checked: candidate.digest }), '成功');
  assert.equal(label({ checks: [check(0)], checked: 'digest-0' }), '未確定');
});

test('指摘の撤回、保留、解消、未判断を取り違えない', () => {
  const signal = { file: 'src/stock.mjs', line: 3, fact: '事実', impact: '影響', uncertainty: '' };
  const earlier = { ...signal, file: 'decision-2', line: 1 };
  const reports = {
    acceptance: report('acceptance', { 'acceptance-1': signal, 'acceptance-2': signal }),
    comparison: report('comparison', { 'comparison-1': { ...signal, file: '', line: 0 } }),
    earlier: report('earlier', { 'earlier-1': earlier, 'earlier-2': earlier }),
  };
  const ruling = judgment({
    responses: [
      { ref: 'acceptance-1', use: 'ask', reason: '依頼者に確認' },
      { ref: 'comparison-1', use: 'dismiss', reason: '意図した変化' },
      { ref: 'earlier-1', use: 'dismiss', reason: '対象外と合意' },
      { ref: 'earlier-2', use: 'keep', reason: '修正済み' },
    ],
  });
  const groups = reportGroups(reports, ruling, false);
  assert.deepEqual(
    groups.flatMap(({ rows }) => rows.map((row) => [row.ref, row.label, row.tone, row.settled])),
    [
      ['acceptance-1', '保留・人に確認', 'hold', false],
      ['acceptance-2', '未判断', 'idle', false],
      ['comparison-1', '追加修正なし', 'idle', true],
      ['earlier-1', '撤回', 'withdrawn', false],
      ['earlier-2', '解消と判断', 'good', true],
    ],
  );
  assert.equal(groups.at(-1)?.rows[0].place, '判断 2 の修正 1');
  assert.deepEqual(
    groups.filter((group) => !group.received).map((group) => group.lens),
    ['scope', 'maintenance'],
  );
  assert.ok(!reportGroups(reports, ruling, true).some((group) => group.lens === 'comparison'));
  assert.deepEqual(observations(task({ reports })), { received: 1, total: 3 });
});

test('修正依頼への返答がない間は、以前の合格を今の判断として示さない', () => {
  const event = (revision: number, kind: string) => ({ revision, at: 0, kind, detail: `${kind} の内容` });
  const history = [event(1, 'revise'), event(2, 'candidate'), event(4, 'revise')];
  const waiting = detail({ task: task({ candidate }), history, decision: { verdict: 'pass' } });
  assert.equal(latestRequest(waiting).asked?.revision, 4);
  assert.deepEqual(followUpFacts(waiting, latestRequest(waiting)).at(-1), ['AI の判断', '未判定']);

  const answered = { ...waiting, history: [...history, event(6, 'revise_unchanged')] };
  assert.equal(latestRequest(answered).reply?.revision, 6);
  assert.deepEqual(followUpFacts(answered, latestRequest(answered)).at(-1), ['AI の判断', '合格']);
  assert.deepEqual(latestRequest(detail({ history: [event(1, 'revise')] })), {});

  // 質問への回答ではない修正指示に、指摘時の質問があったように見せない。
  const questionOf = (question: string) => {
    const answers = { 'direction-00000003': { question, answer: '単位も表示する', revision: 4 } };
    const view = { ...waiting, task: task({ candidate, answers }) };
    return new Map(followUpFacts(view, latestRequest(view))).get('指摘時の質問');
  };
  assert.equal(questionOf('修正指示'), undefined);
  assert.equal(questionOf('単位は必要ですか'), '単位は必要ですか');
});

test('止まった理由に応じて、確認する内容と根拠への入口を示す', () => {
  const blocked = (code: string, overrides: Partial<Detail> = {}) =>
    attention(
      detail({ task: task({ state: 'blocked', problem: { code, message: '停止しました。' } }), ...overrides }),
    );
  const finding: Finding = { severity: 'must', criterion: 2, file: 'a', line: 1, detail: '', evidence: '' };
  assert.equal(blocked('unsure', { judgment: judgment({ action: '下限は？' }) })?.body, '下限は？');
  assert.equal(
    blocked('rework_limit', { decision: { verdict: 'change', blockers: [finding, finding] } })?.title,
    '条件 2 に修正が必要です',
  );
  assert.equal(blocked('timeout')?.title, '次の操作を確認してください');
  assert.equal(attention(detail()), null);
});

test('公開の結果が不明なときだけ、作り直さず照合する理由と対象の差分を示す', () => {
  const problem = { code: 'publish_unconfirmed', message: '公開できたかを確認できません' };
  const running = task({ state: 'publishing', candidate });
  const open = { ...running, problem };
  const notice = attention(detail({ task: open, actions: ['reconcile'] }));
  assert.match(notice?.body ?? '', /届いている可能性.*承認済みの差分 digest-1 だけ.*「公開の結果を照合」/);
  // サーバーが照合を許可しない間は、その操作へ案内しない。
  assert.doesNotMatch(attention(detail({ task: open }))?.body ?? '', /選んでください/);
  assert.deepEqual(taskStatus(open), { label: '公開の結果が未確認', tone: 'attention' });

  assert.equal(attention(detail({ task: running, actions: ['reconcile'] })), null);
  assert.equal(taskStatus(running).label, 'PR 作成中');
});

test('工程と状態は、納品の停止や見直し中の段階も反映する', () => {
  const steps = (overrides: Partial<Task>) => pipeline(task(overrides)).map((step) => step.status);
  assert.deepEqual(steps({ state: 'running', stage: 'verify' }), ['done', 'current', 'todo', 'todo', 'todo']);
  assert.deepEqual(steps({ state: 'ready' }), ['done', 'done', 'done', 'done', 'current']);
  assert.ok(steps({ state: 'approved' }).every((status) => status === 'done'));
  assert.equal(pipeline({ ...task({ state: 'running' }), stage: 'replan' })[0].status, 'current');

  const trial = { ref: 'a@3', kind: 'trial' as const, digest: 'd', title: '試作', withdrawn: true };
  assert.equal(taskStatus(task({ outputs: [trial] })).label, '納品停止中');
  assert.equal(taskStatus(task({ state: 'published', outputs: [trial] })).label, 'PR 作成済み');
});

test('過去の判断と成果は新しい順に並べ、保存時の番号を保つ', () => {
  const record = (id: string): DecisionRecord => ({
    id,
    candidate_id: 'v1',
    digest: 'd',
    inputs: '',
    reports: {},
    judgment: judgment(),
  });
  const decisions = ['one', 'two', 'three'].map(record);
  const numbers = (view: Detail) => pastDecisions(view).map(({ number }) => number);
  assert.deepEqual(numbers(detail({ task: task({ decisions }), judgment: judgment() })), [2, 1]);
  assert.deepEqual(numbers(detail({ task: task({ decisions }) })), [3, 2, 1]);

  const outputs = [
    { ref: 'a@2', kind: 'plan' as const, digest: 'd', title: '提案' },
    { ref: 'a@9', kind: 'trial' as const, digest: 'd', title: '試作' },
  ];
  assert.deepEqual(
    outputRows(task({ outputs })).map(({ output, kind, latest }) => [output.ref, kind, latest]),
    [
      ['a@9', '試作', true],
      ['a@2', '開発の提案', false],
    ],
  );
});

test('根拠の出典は記録された対応を優先し、依頼文やファイルを成果とみなさない', () => {
  const citation = (source: string) => ({ source, quote: '', fact: '' });
  const source = { cited: { '@1': 'b@4' }, from: ['a@1', 'c@2'] };
  assert.equal(citedRef(source, citation('@1')), 'b@4');
  assert.equal(citedRef(source, citation('@2')), 'c@2');
  assert.equal(citedRef(source, citation('@request')), undefined);
  assert.equal(citedRef(source, citation('src/stock.mjs')), undefined);
});

test('操作の比較は、測定中、空の値、失敗した測定を区別する', () => {
  const run = { candidate_id: 'v1', digest: 'd', scope: '' };
  const measuring = task({ measuring: { ...run, input: '3', before: { key: 'k', status: 'ok' } } });
  assert.equal(currentOperation(detail({ task: measuring }))?.text, '候補の結果を確認中です');
  assert.equal(currentOperation(detail()), null);
  assert.equal(sampleText(undefined), '未測定');
  assert.equal(sampleText({ key: 'k', status: 'ok', value: '' }), '');
  assert.equal(sampleText({ key: 'k', status: 'timeout' }), '時間切れ');
});

test('相談では差分と検証のタブを出さず、差分がなければ選べない', () => {
  const ids = (view: Detail) => tabsFor(view).map((tab) => tab.id);
  assert.deepEqual(ids(detail({ task: task({ stage: 'respond' }) })), ['overview', 'history', 'resources']);
  assert.equal(tabsFor(detail()).find((tab) => tab.id === 'diff')?.disabled, true);
});

test('同名の作成者を識別子で見分け、ローカルと共有トークンには添えない', () => {
  const person = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  assert.equal(creatorLabel(person), '作成者 山田（01234567）');
  assert.equal(creatorLabel({ ...person, id: 'fedcba9876543210' }), '作成者 山田（fedcba98）');
  const local = { id: 'local', name: 'ローカル利用者', source: 'local' };
  assert.equal(creatorLabel(local), '作成者 ローカル利用者');
  const shared = { id: 'shared-token', name: '共有トークン', source: 'service' };
  assert.equal(creatorLabel(shared), '作成者 共有トークン');
  // ログインした人が紛らわしい表示名を使っても、識別子で共有トークンと見分けられる。
  assert.equal(creatorLabel({ ...person, name: shared.name }), '作成者 共有トークン（01234567）');
  assert.equal(creatorLabel(undefined), '作成者の記録なし');
});

test('Issue の著者は、分かっていて作成者と別の識別子のときだけ示す', () => {
  const author = { id: '2', name: 'octo', source: 'github' };
  const label = 'Issue の著者 octo';
  const person = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  assert.equal(issueAuthorLabel({ created_by: person, issue_author: author }), label);
  assert.equal(issueAuthorLabel({ created_by: person }), null);
  assert.equal(issueAuthorLabel({ issue_author: { ...author, name: '' } }), null);
  // 作成者の記録がなくても、著者を作成者の代わりにはしない。
  assert.equal(issueAuthorLabel({ issue_author: author }), label);

  // 同じ人かどうかは、変わることのある名前ではなく、発行元と識別子の組で決める。
  assert.equal(issueAuthorLabel({ created_by: { ...author, name: '旧名' }, issue_author: author }), null);
  for (const other of [
    { ...author, id: '3' },
    { ...author, source: 'oidc' },
  ])
    assert.equal(issueAuthorLabel({ created_by: other, issue_author: author }), label);
});

test('未知の状態、工程、種類を、知っている値に見せない', () => {
  const status = (state: string) => taskStatus(task({ state: state as Task['state'] }));
  assert.deepEqual(status('archived'), { label: 'archived', tone: 'idle' });
  assert.deepEqual(status('constructor'), { label: 'constructor', tone: 'idle' });

  const steps = pipeline(task({ state: 'running', stage: 'audit' as Task['stage'] }));
  assert.ok(steps.every((step) => step.status === 'todo'));

  const run = { candidate_id: 'v1', digest: 'd', scope: '' };
  for (const value of ['partial', 'constructor'])
    assert.equal(behaviorStatus({ ...run, status: value as BehaviorRun['status'] }).label, '未完了');

  const outputs = [{ ref: 'a@2', kind: 'memo' as OutputKind, digest: 'd', title: '控え' }];
  assert.equal(outputRows(task({ outputs }))[0].kind, '成果');
});

function render(view: Detail): string {
  const unused = () => Promise.reject(new Error('概要の表示では通信しません'));
  const api: Api = { get: unused, post: unused, text: unused };
  const catalog: Catalog = {
    projects: {},
    backends: { local: { kind: 'docker', demo: false } },
    context: 'shared',
    backend: 'local',
    concurrency: 1,
    max_reworks: 2,
    orchestrator: 'judge',
    manage: false,
    git_profiles: [],
  };
  const nothing = () => undefined;
  return renderToStaticMarkup(
    createElement(TaskDetail, {
      api,
      detail: view,
      catalog,
      notify: nothing,
      refresh: nothing,
      select: nothing,
      onNew: nothing,
    }),
  );
}

test('長い名称と、ログインした作成者の長い表示名を、省かずに表示する', () => {
  const name = '名'.repeat(200);
  const base = task({ created_by: { id: 'f'.repeat(64), name, source: 'oidc' } });
  const input = { ...base.input, title: '題'.repeat(180), project: 'p'.repeat(63), context: 'c'.repeat(63) };
  const html = render(detail({ task: { ...base, input } }));
  for (const part of [`作成者 ${name}（ffffffff）`, input.title, input.project, input.context])
    assert.ok(html.includes(part), part);
  assert.ok(!html.includes(base.created_by?.id ?? ''));
});

test('Issue からの依頼では作成者と著者を別々に示し、著者が不明なら欄を出さない', () => {
  const base = task({ created_by: { id: '0123456789abcdef', name: '山田', source: 'oidc' } });
  const imported = { ...base, input: { ...base.input, issue: 4 } };
  const known = render(
    detail({ task: { ...imported, issue_author: { id: '2', name: 'octo', source: 'github' } } }),
  );
  for (const part of ['作成者 山田（01234567）', 'Issue の著者 octo', 'Issue #4'])
    assert.ok(known.includes(part), part);

  const unknown = render(detail({ task: imported }));
  assert.ok(unknown.includes('作成者 山田（01234567）'));
  assert.doesNotMatch(unknown, /著者/);
});

test('撤回は概要と承認の画面で、3 件まで開いて示し、残りを折りたたむ', () => {
  const nothing = () => undefined;
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  const overview = (view: Detail) =>
    renderToStaticMarkup(
      createElement(NavigationProvider, { value: navigation }, createElement(Withdrawals, { view })),
    );
  const approval = (view: Detail) => renderToStaticMarkup(createElement(WithdrawalsNote, { detail: view }));
  const withdrawal = (item: number): Withdrawal => ({
    decision: 2,
    digest: candidate.digest,
    from: 1,
    item,
    example: `問題例 ${item}`,
    expected: '注文を残す',
    reason: '対象外と合意',
  });
  const [first, ...others] = [1, 2, 3, 4, 5].map(withdrawal);
  const withdrawn = [{ ...first, rejected: true }, ...others];
  const count = (text: string, part: string) => text.split(part).length - 1;
  const record = { id: 'one', candidate_id: 'v1', digest: 'd', inputs: '', reports: {}, judgment: judgment() };
  const passed = { task: task({ decisions: [record] }), judgment: record.judgment };

  for (const show of [overview, approval]) {
    for (const none of [{}, { withdrawn: [] }]) assert.equal(show(detail(none)), '');
    assert.doesNotMatch(show(detail({ withdrawn: others.slice(0, 3) })), /<details/);

    const html = show(detail({ withdrawn }));
    const [shown, folded] = html.split('<details');
    assert.match(shown, /5 件撤回しています/);
    assert.deepEqual([count(shown, '問題例 '), count(folded, '問題例 ')], [3, 2]);
    assert.match(folded, /残り 2 件の撤回/);
    assert.doesNotMatch(folded, /^[^>]* open/);
    assert.equal(count(html, 'この撤回は無効です'), 1);

    // 不採用を勧めるのは、合格の判断に有効な撤回が残っているときだけ。
    assert.doesNotMatch(html, /誤りなら/);
    assert.match(show(detail({ ...passed, withdrawn })), /誤りなら/);
    assert.doesNotMatch(show(detail({ ...passed, withdrawn: withdrawn.slice(0, 1) })), /誤りなら/);
  }
});

test('詳細は依頼の文字列をそのまま表示し、作成者と未実施の検証を示す', () => {
  const base = task({ candidate, created_by: { id: 'u1', name: '山田', source: 'local' } });
  const html = render(
    detail({
      task: { ...base, input: { ...base.input, title: '<img src=x>の表示' } },
      criteria: ['<b>0</b> と表示する'],
    }),
  );
  for (const part of [
    '&lt;img src=x&gt;',
    '&lt;b&gt;0&lt;/b&gt;',
    '作成者 山田',
    'Docker',
    '未実施',
    '関連情報',
  ])
    assert.ok(html.includes(part), part);
  assert.doesNotMatch(html, /<img|<b>/);
});
