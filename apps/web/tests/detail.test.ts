import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pullEntry } from '@/features/actions/available';
import { WithdrawalsNote } from '@/features/actions/review-notes';
import { TaskDetail } from '@/features/detail';
import {
  workConditions,
  workTargets,
  previewHint,
  restrictionSummary,
  changesForReview,
  changedConditions,
} from '@/features/detail/development-model';
import { setLanguage } from '@/lib/locale';
import { Withdrawals } from '@/features/detail/cautions';
import { initiallyOpen, MAX_LINES, parsePatch } from '@/features/detail/diff';
import { attention, decisionLead, outcomes } from '@/features/detail/focus';
import { History } from '@/features/detail/history';
import {
  answerRows,
  behaviorStatus,
  checkStatus,
  citedRef,
  creatorLabel,
  currentOperation,
  eventText,
  fixedFacts,
  followUpFacts,
  githubLink,
  issueAuthorLabel,
  observations,
  operatorLabel,
  outputRows,
  pastDecisions,
  pipeline,
  preparationNote,
  reportGroups,
  sampleText,
  selectionFacts,
  selectionMethod,
  tabsFor,
  taskStatus,
  unmetAnswers,
} from '@/features/detail/model';
import { NavigationProvider } from '@/features/detail/parts';
import { pullNotice } from '@/features/detail/pull-notice';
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
  // 公開後のレビューで採用した問題も、内部の参照名では示さない。
  const pulled = { earlier: report('earlier', { 'earlier-1': { ...earlier, file: 'pull-1', line: 3 } }) };
  assert.equal(reportGroups(pulled, ruling, false).at(-1)?.rows[0].place, '公開後レビュー 1 の修正 3');
  assert.deepEqual(
    groups.filter((group) => !group.received).map((group) => group.lens),
    ['scope', 'maintenance'],
  );
  assert.ok(!reportGroups(reports, ruling, true).some((group) => group.lens === 'comparison'));
  assert.deepEqual(observations(task({ reports })), { received: 1, total: 3 });
});

test('修正依頼への返答がない間は、以前の合格を今の判断として示さない', () => {
  const event = (revision: number, kind: string) => ({ revision, at: 0, kind, detail: `${kind} の内容` });
  const exchange = { asked: event(4, 'revise') };
  const waiting = detail({ task: task({ candidate }), exchange, decision: { verdict: 'pass' } });
  assert.deepEqual(followUpFacts(waiting).at(-1), ['AI の判断', '未判定']);

  const answered = { ...waiting, exchange: { ...exchange, latest: event(6, 'revise_unchanged') } };
  assert.deepEqual(followUpFacts(answered).at(-1), ['AI の判断', '合格']);
  // サーバーが選ばなければ、履歴に依頼があっても画面では補わない。
  assert.deepEqual(followUpFacts(detail({ history: [event(1, 'revise')] })), []);

  // 質問への回答ではない修正の依頼に、指摘時の質問があったように見せない。
  const questionOf = (question: string) => {
    const answers = { 'direction-00000003': { question, answer: '単位も表示する', revision: 4 } };
    const view = { ...waiting, task: task({ candidate, answers }) };
    return new Map(followUpFacts(view)).get('指摘時の質問');
  };
  for (const heading of ['修正の依頼', '修正指示']) assert.equal(questionOf(heading), undefined);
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

const definition = { url: 'https://github.com/example/shop', commit: 'd'.repeat(40), digest: 'e' };

test('許可や登録が変わった保留は、理由と、戻した後の進め方を示す', () => {
  const held = (code: string, stage: Task['stage'] = 'implement') => {
    const stopped = task({ state: 'blocked', stage, problem: { code, message: '登録を戻す' } });
    return attention(detail({ task: stopped, actions: ['retry', 'cancel'] }));
  };
  const titles = ['revoked', 'unregistered', 'moved', 'forbidden'].map((code) => held(code)?.title);
  assert.equal(new Set(titles).size, 4);
  assert.match(held('moved')?.body ?? '', /^登録を戻す。.*「この工程を再試行」.*受付時に固定した内容/);
  assert.equal(held('environment', 'choose')?.title, '作業環境を決められません');
  assert.equal(held('environment')?.title, '作業環境の確認が必要です');
});

test('未実施の作業は、理由と残りを全件示し、途中の結果を未検証として畳む', () => {
  const items = ['在庫システム', '決済の試験環境'].map((feature) => ({
    feature,
    reason: `${feature}の結果が条件に必要`,
    done: `${feature}の仕様を読んだ`,
    remaining: `${feature}で確かめる`,
  }));
  const problem = { code: 'unmet', message: '短くした文' };
  const unmet = { id: 'attempt-a', stage: 'respond' as const, items };
  const stopped = task({ state: 'blocked', stage: 'respond', problem, unmet });
  const html = render(detail({ task: stopped, actions: ['answer', 'cancel'] }));
  for (const { feature, reason, remaining } of items)
    for (const part of [feature, reason, remaining]) assert.ok(html.includes(part), part);
  assert.match(html, /残る作業.*在庫システムで確かめる.*必要な理由.*在庫システムの結果が条件に必要/);
  assert.match(html, /「回答する」から/);
  assert.match(html, /<details class="[^"]*"><summary.*?ここまでに分かったこと（未検証）/);
  assert.doesNotMatch(html, /短くした文|attempt-a/);
  // 再開した後は、答え終えた作業を残っているように見せない。
  assert.doesNotMatch(render(detail({ task: { ...stopped, state: 'running' } })), /未実施の作業/);
});

test('未実施の作業への回答を、判断への回答と分け、相談の成果の画面でも読める', () => {
  const answers = {
    'unmet-00000006': { question: '棚の場所は？', answer: '確認は不要', revision: 7 },
    'unmet-00000003': { question: '在庫は？', answer: '12 個', revision: 4 },
    'decision-00000004': { question: '下限は？', answer: '0 にする', revision: 5 },
  };
  const labels = (rows: { label: string }[]) => rows.map(({ label }) => label);
  assert.deepEqual(labels(answerRows(task({ answers }))), ['判断への回答 · r5']);
  assert.deepEqual(labels(unmetAnswers(task({ answers }))), ['1 回目 · r4', '2 回目 · r7']);

  const developed = render(detail({ task: task({ answers }) }));
  assert.match(developed, /確認事項と回答 · 1 件.*0 にする.*未実施の作業への回答 · 2 件.*12 個.*確認は不要/);

  const artifact = {
    ref: '0123456789abcdef@8',
    base: 'a'.repeat(40),
    title: '在庫の調査',
    request: '',
    content: { reason: '', answer: '足りています', evidence: [], assumptions: [], unknowns: [] },
  };
  const consulted = render(detail({ task: task({ answers, stage: 'respond', state: 'delivered' }), artifact }));
  assert.match(consulted, /足りています.*未実施の作業への回答 · 2 件.*在庫は？.*12 個/);
});

test('受付時に固定した内容は、登録したプロジェクトの版と作業先を示し、記録のない固定を補わない', () => {
  assert.deepEqual(fixedFacts(task()), []);
  const base = task({ definition });
  const facts = new Map(fixedFacts(base));
  assert.match(facts.get('プロジェクトの定義') ?? '', /example\/shop · dddddddd$/);
  assert.match(facts.get('作業対象') ?? '', /作業先なし/);
  assert.match(facts.get('基本の作業環境') ?? '', /記録はありません/);

  const image = { reference: 'sacty-base:1', id: `sha256:${'f'.repeat(64)}` };
  const coded = { ...base, base_image: image, input: { ...base.input, target: 'api' } };
  assert.match(new Map(fixedFacts(coded)).get('作業対象') ?? '', /^api · main · aaaaaaaa$/);
  const html = render(detail({ task: coded }));
  assert.ok(html.includes('sacty-base:1') && !html.includes(image.id));
});

test('作業環境は、決めた方法と、ほかの候補を外した理由と不明点を分けて示す', () => {
  const survey = {
    commit: 'c',
    files: 3,
    bytes: 9,
    tests: 1,
    candidates: ['node'],
    needs: [{ tool: 'node', version: '>=24', source: 'package.json' }],
    missing: { python: ['node がない'] },
    unknown: { node: ['make の版が不明'] },
  };
  const environment = { name: 'node', image: 'node:24', reason: '版が合う', method: 'rule' as const, survey };
  assert.equal(selectionMethod(environment), '登録した情報と優先順から決定');
  assert.equal(
    selectionMethod({ ...environment, method: undefined, chosen_by_orchestrator: true }),
    'AI が候補から選択',
  );
  assert.equal(selectionMethod({ ...environment, method: undefined }), '');
  assert.deepEqual(selectionFacts(environment), [
    ['必要な道具', 'node >=24（package.json）'],
    ['python を外した理由', 'node がない'],
    ['node の不明点', 'make の版が不明'],
  ]);
  assert.deepEqual(selectionFacts({ ...environment, name: '' })[0], ['候補', 'node']);
});

test('同じ依頼で準備できるときは、対象選択と、選択済みの提案の承認を混同しない', () => {
  const proposed = task({ state: 'proposal', stage: 'respond', definition, notes_only: true });
  const view = detail({ task: proposed, develop: 'plan', actions: ['redirect', 'cancel'] });
  assert.equal(attention(view), null);
  assert.match(decisionLead(view)?.body ?? '', /コードを読む前/);
  assert.match(render(view), /作業対象と環境を選ぶ/);
  assert.doesNotMatch(render(view), /新しい依頼で開発/);
  const conditions = {
    kind: 'plan' as const,
    target: 'web',
    repository: 'https://github.com/example/shop',
    branch: 'main',
    base: 'a'.repeat(40),
    context_commit: 'b'.repeat(40),
    allowed_paths: ['src'],
    backend: 'docker',
    image: 'node:24',
    environment: 'node',
    checks: ['npm test'],
    conditional: 2,
    comparison: true,
    draft: 'example/shop',
    recipients: [],
  };
  const bound = detail({
    ...view,
    actions: ['approve', 'revise', 'cancel'],
    task: {
      ...proposed,
      notes_only: undefined,
      development: { revision: 5, base_revision: 0, proof: 'a', conditions, origins: [], changed: ['target'] },
    },
  });
  const diagnostic = 'team/agents/claude/settings.json: この工程に必要な道具（Glob、Edit）が禁止されています。';
  const blocked = { ...conditions, implementation_stop: diagnostic };
  assert.match(restrictionSummary(diagnostic), /Glob、Edit.*作業条件を再確認/);
  const lifted = {
    kind: 'preview' as const,
    revision: 6,
    preview: 'token',
    changed: ['context' as const],
    conditions,
    previous: blocked,
    reread: true,
  };
  assert.match(previewHint(lifted, false), /保留は解消.*読み直し/);
  assert.match(previewHint({ ...lifted, conditions: blocked }, false), /承認はできません/);
  assert.match(render(bound), /作業条件を再確認/);
  assert.match(render(bound), /example\/shop でドラフト PR/);
  setLanguage('en');
  try {
    assert.match(render(view), /Choose repository and environment/);
    assert.match(render(bound), /Recheck conditions/);
    assert.match(previewHint(lifted, false), /will be lifted.*read the code/);
    assert.match(previewHint({ ...lifted, conditions: blocked }, false), /cannot approve/);
    assert.match(restrictionSummary(diagnostic), /Claude Code needs Glob, Edit.*recheck/);
    assert.doesNotMatch(restrictionSummary(diagnostic), /[ぁ-んァ-ン一-龠]/u);
    assert.match(restrictionSummary('other'), /Review the rules in Git/);
    assert.match(render(bound), /Draft PR in example\/shop/);
    assert.deepEqual(changesForReview(['context', 'base']), 'Project definition or guidance, Base code');
    assert.deepEqual(changedConditions(conditions, conditions), []);
    assert.deepEqual(
      changedConditions(conditions, { ...conditions, base: 'c'.repeat(40), allowed_paths: ['src/stock.mjs'] }),
      [
        ['Base revision', 'main · aaaaaaaaaaaa → main · cccccccccccc'],
        ['Edit scope', 'src → src/stock.mjs'],
      ],
    );
    const inspection = workConditions({ ...conditions, kind: 'inspect', draft: undefined });
    assert.match(JSON.stringify(inspection), /No external publishing/);
  } finally {
    setLanguage('ja');
  }
});

test('作業対象の選択肢は、実行できない理由と変更範囲を対象別に示す', () => {
  const view = detail({ develop: 'plan' });
  const project = {
    ...definition,
    preview: 'abc',
    definition: {
      version: 1,
      name: 'sample',
      base_environment: 'base',
      context: { format: 'sacty-v1' as const, path: '.' },
      targets: {
        web: { repository: 'https://example.test/web', allowed_paths: ['src'] },
        docs: { repository: 'https://example.test/docs' },
      },
    },
    read_only: { docs: { code: 'forbidden' as const, message: '検証の登録なし' } },
  };
  const choices = workTargets(view, project);
  assert.match(choices[0].reason, /src/);
  assert.equal(choices[1].unavailable, '検証の登録なし');
  assert.match(workTargets({ ...view, develop: 'inspect' }, project)[0].unavailable ?? '', /点検/);
});

test('承認できない相談の提案では、新しい依頼で開発に進む手順を示す', () => {
  const proposed = task({ state: 'proposal', stage: 'respond', definition });
  assert.match(attention(detail({ task: proposed }))?.body ?? '', /「この成果から依頼」/);
  assert.equal(attention(detail({ task: proposed, actions: ['approve', 'cancel'] })), null);
  assert.equal(attention(detail({ task: { ...proposed, definition: undefined } })), null);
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

const pullUrl = 'https://github.com/example/shop/pull/7';
const pullTask = (overrides: Partial<Task> = {}): Task =>
  task({ pr_first: true, github: 'example/shop', candidate, ...overrides });

test('PR で承認する依頼では、差分ができる前から承認先を示し、提案の承認と分ける', () => {
  const running = render(detail({ task: pullTask({ state: 'running', candidate: undefined }) }));
  assert.match(running, /差分の承認は GitHub の PR で行います.*example\/shop.*この画面では承認しません.*main/);
  assert.doesNotMatch(running, /実装を始めるための承認/);
  const proposal = pullTask({ state: 'proposal', stage: 'plan', candidate: undefined });
  const proposed = pullNotice(detail({ task: proposal, actions: ['approve', 'revise', 'cancel'] }));
  assert.match(proposed?.body ?? '', /「提案を承認」は実装を始めるための承認で、差分の承認とは別です/);

  // PR ができない依頼と、ほかの方式の依頼には示さない。
  const { input } = task();
  for (const other of [
    task({ github: 'example/shop', candidate }),
    pullTask({ state: 'canceled' }),
    pullTask({ state: 'delivered', stage: 'respond' }),
    pullTask({ state: 'running', stage: 'respond' }),
    pullTask({ state: 'running', input: { ...input, mode: 'prepare' } }),
    pullTask({ state: 'proposal', stage: 'respond', definition }),
  ])
    assert.equal(pullNotice(detail({ task: other })), null);
});

test('PR の自動作成では、待つ間、止めている間、失敗、結果の不明を分け、使える操作だけを案内する', () => {
  const body = (overrides: Partial<Task>, rest: Partial<Detail> = {}) => {
    const view = detail({ task: pullTask(overrides), ...rest });
    // 同じ問題を、承認先のない別の欄に重ねて示さない。
    assert.equal(attention(view), null);
    return pullNotice(view)?.body ?? '';
  };
  assert.match(body({}, { actions: ['publish'] }), /承認する必要はありません。.*「ドラフト PR を作成」/);
  assert.doesNotMatch(body({}), /選んでください/);
  assert.match(body({}, { actions: ['publish'], source_warning: '停止中' }), /解消するまで PR は作成しません/);

  const refused = { code: 'publish', message: '公開先の許可がありません' };
  assert.equal(
    body({ problem: refused }, { actions: ['publish'] }),
    '公開先の許可がありません。「ドラフト PR を作成」で再試行できます。',
  );
  assert.equal(body({ problem: refused }), '公開先の許可がありません。');

  const problem = { code: 'publish_unconfirmed', message: '確認できません' };
  const unsure = body({ state: 'publishing', problem }, { actions: ['reconcile'] });
  assert.match(unsure, /検証済みの差分 digest-1 だけ.*「公開の結果を照合」/);
  assert.doesNotMatch(unsure, /承認済み/);
});

test('PR を作っただけでは完了とせず、発行した版のマージを確かめたときだけ完了にする', () => {
  const published = (pr_status?: Task['pr_status']) =>
    pullTask({ state: 'published', published_url: pullUrl, pr_head: 'feedc0de'.repeat(5), pr_status });
  const unknown = 'draft' as Task['pr_status'];
  const labels = [undefined, 'open', 'changed', 'closed', unknown, 'merged'] as const;
  assert.deepEqual(
    labels.map((status) => taskStatus(published(status)).label),
    [
      'PR の確認待ち',
      'PR の確認待ち',
      'PR の変更を確認',
      'PR は未マージで終了',
      'PR の状態を確認',
      'マージ済み',
    ],
  );
  for (const status of labels) {
    const last = pipeline(published(status)).at(-1);
    assert.deepEqual([last?.label, last?.status], ['PR で承認', status === 'merged' ? 'done' : 'current']);
    const view = detail({ task: published(status), actions: status === 'merged' ? [] : ['reconcile'] });
    const html = render(view);
    // PR を開くリンクは操作の欄に 1 つだけ置く。
    assert.ok(pullEntry(view) && !html.includes(`href="${pullUrl}"`), status);
    assert.ok(html.includes('>feedc0de<'), status);
    assert.equal(html.includes('この依頼は完了です'), status === 'merged', status);
    assert.equal(html.includes('「マージ状態を確認」'), status !== 'merged', status);
    assert.doesNotMatch(html, /ドラフト PR を作成しました/);
  }
  assert.match(pullNotice(detail({ task: published('changed') }))?.body ?? '', /完了とは扱いません/);

  // ほかの方式では、PR の作成で完了とする今までの表示を変えない。
  const former = task({ state: 'published', published_url: pullUrl, candidate });
  assert.ok(pipeline(former).every(({ status }) => status === 'done'));
  assert.deepEqual([pipeline(former).at(-1)?.label, taskStatus(former).label], ['受け取り', 'PR 作成済み']);
  assert.match(render(detail({ task: former })), /ドラフト PR を作成しました.*変更の確認とマージは GitHub/);
});

test('使えない版の PR は、マージを勧めず、続ける条件とやめ方を示し、確かめた事実は変えない', () => {
  const stop = (holds?: string[]): Task['outputs'] => [
    { ref: 'a@3', kind: 'trial', digest: 'd', title: '試作', withdrawn: true, holds },
  ];
  const published = (overrides: Partial<Task>) =>
    pullTask({
      state: 'published',
      published_url: pullUrl,
      pr_head: 'feed',
      pr_status: 'open',
      ...overrides,
    });
  const notice = (overrides: Partial<Task>, source_warning?: string) =>
    pullNotice(detail({ task: published(overrides), actions: ['reconcile', 'revise'], source_warning }));

  const resume = '「関連情報」の「成果の引き継ぎ」で再開し';
  const clear = '「関連情報」で不採用などの追記を解除し';
  const solve = '「参照元を要確認」に示した問題を解消し';
  const cases: [Partial<Task>, string | undefined, string[]][] = [
    [{ outputs: stop() }, undefined, [resume]],
    [{ outputs: stop(['decision-1']) }, undefined, [clear, resume]],
    [{}, '参照元を確認できません', [solve]],
    [{ outputs: stop(['decision-1']) }, '参照元を確認できません', [clear, resume, solve]],
  ];
  for (const [overrides, warning, steps] of cases) {
    const { title, tone, body, more } = notice(overrides, warning) ?? assert.fail('案内がない');
    assert.deepEqual([title, tone], ['この PR はマージしないでください', 'hold']);
    // 危険と続ける条件は開かなくても読め、やめ方は開いて読む。
    assert.ok(body.includes(`続けるときは、${steps.join('、')}てから、「修正を依頼」で直すか、`), body);
    assert.match(body, /マージを防ぐには PR を閉じて/);
    assert.match(more, /新しい自動レビューと自動修正も行いません/);
    assert.match(more, /この版をやめるときは、GitHub で PR を閉じ、必要な変更を新しい依頼に/);
    assert.doesNotMatch(body + more, /マージすると完了|同じドラフト PR を更新/);
  }

  const outputs = stop();
  const changed = notice({ outputs, pr_status: 'changed' });
  assert.equal(changed?.title, 'PR が、発行した版と違います');
  assert.match(changed?.body ?? '', /マージしないでください.*完了とは扱いません.*発行した版に戻します/);
  const closed = notice({ outputs, pr_status: 'closed' });
  assert.equal(closed?.title, 'PR はマージされずに閉じられました');
  assert.match(closed?.body ?? '', /再開してから、GitHub で PR を開き直します/);
  assert.match(closed?.more ?? '', /PR の操作は要りません/);
  const merged = notice({ outputs, pr_status: 'merged' });
  assert.match(merged?.body ?? '', /この依頼は完了です。.*マージは取り消されません.*新しい依頼に/);
  const names = (['open', 'closed', 'merged'] as const).map(
    (pr_status) => taskStatus(published({ outputs, pr_status })).label,
  );
  assert.deepEqual(names, ['引き継ぎ停止中', 'PR は未マージで終了', 'マージ済み']);

  // 以前の方式で作った PR でも、止めた版のマージは勧めない。
  const former = task({ state: 'published', published_url: pullUrl, candidate, outputs });
  const html = render(detail({ task: former }));
  assert.match(html, /ドラフト PR を作成しました.*解消するまで、PR をマージしないでください/);
  assert.doesNotMatch(html, /マージは GitHub で行えます/);
});

test('開いた PR は、サーバーが示すときだけ、同じ PR への修正の依頼と、その間の注意を示す', () => {
  const open = pullTask({ state: 'published', published_url: pullUrl, pr_head: 'feed', pr_status: 'open' });
  const actions: Detail['actions'] = ['reconcile', 'revise'];
  const standing = { group: 'attention', code: 'pull_ready' } as const;
  const offered = pullNotice(detail({ task: open, actions, standing }));
  assert.match(offered?.body ?? '', /PR をマージすると完了です。.*自動ではマージしません。$/);
  // レビュー済みだとサーバーが示さなければ、同じ操作が使えても、マージを勧めない。
  const unreviewed = pullNotice(detail({ task: open, actions })) ?? assert.fail('案内がない');
  assert.doesNotMatch(unreviewed.body + unreviewed.more, /マージすると完了/);
  assert.match(offered?.more ?? '', /「修正を依頼」を選ぶと、同じドラフト PR を更新.*今の版をマージしないで/);
  assert.match(offered?.more ?? '', /下書きを解除した PR は更新できません/);
  const closed = pullNotice(detail({ task: open, actions: ['reconcile'] })) ?? assert.fail('案内がない');
  assert.doesNotMatch(closed.body + closed.more, /修正を依頼/);
});

test('PR の更新中は、どの段階でも前の PR が残ることを示し、別の PR を作るように見せない', () => {
  const previous = 'beadfeed'.repeat(5);
  const revised = (overrides: Partial<Task> = {}) =>
    pullTask({ published_url: pullUrl, pr_previous: previous, ...overrides });
  const refused = { code: 'publish', message: 'PR を更新できませんでした。' };
  const lost = { code: 'publish_unconfirmed', message: '確認できません' };
  const cases: [Partial<Task>, Detail['actions'], RegExp][] = [
    [{ state: 'running', stage: 'verify' }, ['pause'], /合格すると、自動で更新します/],
    [{}, ['publish'], /「ドラフト PR を更新」を選んで/],
    [{ problem: refused }, ['publish'], /^PR を更新できませんでした。前に.*確かめ.*「ドラフト PR を更新」/],
    [{ state: 'publishing' }, [], /検証済みの差分 digest-1 を反映しています/],
    [{ state: 'publishing', problem: lost }, ['reconcile'], /別の PR は作らずに照合.*「公開の結果を照合」/],
  ];
  for (const [overrides, actions, expected] of cases) {
    const view = detail({ task: revised(overrides), actions });
    const notice = pullNotice(view);
    assert.match(notice?.body ?? '', expected);
    assert.match(notice?.body ?? '', /前に発行した PR は残っています/);
    assert.ok(notice?.facts.some(([name, value]) => name === '前に発行した版' && value === 'beadfeed'));
    const html = render(view);
    assert.ok(html.includes(`href="${pullUrl}"`));
    assert.doesNotMatch(html, /ドラフト PR を(自動で)?作成/);
  }
  const held = pullNotice(detail({ task: revised(), source_warning: '停止中' }));
  assert.equal(held?.title, 'PR の更新を止めています');

  // 更新を終えたら、新しい版の確認を待ってから、通常の確認待ちに戻る。
  const updated = revised({ state: 'published', pr_head: 'feedc0de'.repeat(5) });
  const waiting = { group: 'active', code: 'pull_created' } as const;
  const checked = pullNotice(detail({ task: updated, standing: waiting }));
  assert.equal(checked?.title, 'PR に反映しました。自動の確認を待っています');
  const ready = { group: 'attention', code: 'pull_ready' } as const;
  const done = pullNotice(detail({ task: updated, standing: ready }));
  assert.equal(done?.title, 'GitHub の PR で差分を確認してください');
  assert.ok(!done?.facts.some(([name]) => name === '前に発行した版'));

  const canceled = render(detail({ task: revised({ state: 'canceled' }) }));
  assert.match(canceled, /前に発行した PR は残っています.*PR は閉じていません/);
  assert.doesNotMatch(canceled, /ドラフト PR を作成しました/);
});

test('修正前の版がマージされたら、修正版の未反映を示し、完了にも再公開にも見せない', () => {
  const problem = { code: 'previous_merged', message: '前に発行した版の PR がマージ済みです' };
  const held = (overrides: Partial<Task> = {}) =>
    pullTask({ published_url: pullUrl, pr_previous: 'beadfeed'.repeat(5), problem, ...overrides });
  const view = detail({ task: held(), actions: ['cancel'] });
  assert.equal(attention(view), null);
  const notice = pullNotice(view);
  assert.equal(notice?.title, '修正を反映する前に、前の版がマージされました');
  assert.match(notice?.body ?? '', /検証済みの差分 digest-1.*含まれず、承認も納品もされていません/);
  assert.match(notice?.body ?? '', /続きは、マージ後の基準ブランチで新しい依頼に/);
  assert.match(notice?.more ?? '', /Issue を指定せず.*「パッチを保存」.*そのまま適用せず/);
  assert.ok(notice?.facts.some(([name, value]) => name === '前に発行した版' && value === 'beadfeed'));
  assert.deepEqual(taskStatus(held()), { label: '修正前の版がマージ済み', tone: 'attention' });
  assert.equal(pipeline(held()).at(-1)?.status, 'current');
  const html = render(view);
  assert.ok(pullEntry(view) && !html.includes(`href="${pullUrl}"`));
  assert.doesNotMatch(html, /この依頼は完了です|ドラフト PR を(自動で)?(作成|更新)/);

  // 受け取れないときは、保存へ案内しない。
  const warned = pullNotice({ ...view, source_warning: '停止中' }) ?? assert.fail('案内がない');
  assert.doesNotMatch(warned.body + warned.more, /パッチを保存/);
  const canceled = pullNotice(detail({ task: held({ state: 'canceled' }) }));
  assert.match(`${canceled?.title}${canceled?.body}`, /マージ済みです.*修正版は PR に反映されていません/);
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

const node = {
  name: 'node',
  image: 'node:24',
  reason: '版が合う',
  survey: { commit: 'c', files: 3, bytes: 9, tests: 1 },
};
const baseline = (exit: number) => ({
  owner: '0123456789abcdef',
  key: 'k',
  checks: [check(exit)],
  passed: exit === 0,
});

test('準備だけの依頼では、行わない工程を並べず、得たものと行わないことを示す', () => {
  const base = task({ state: 'delivered', stage: 'verify' });
  const prepare = (environment: Task['environment']): Task => ({
    ...base,
    input: { ...base.input, mode: 'prepare', title: '実装前の作業環境を確認' },
    environment,
  });
  const failed = render(detail({ task: prepare({ ...node, baseline: baseline(1) }) }));
  assert.match(
    failed,
    /作業環境の確認.*変更前の検証には失敗があります。コードの実装と.*この依頼では行いません/,
  );
  assert.match(failed, /変更前の検証に失敗あり · node/);
  // 工程の一覧と、この依頼では結果が入らないタブを出さない。
  assert.doesNotMatch(failed, /aria-label="進行状況"|総合判断|変更差分|検証・判断/);

  assert.match(preparationNote(prepare({ ...node, baseline: baseline(0) })), /変更前の検証に合格しました/);
  assert.match(preparationNote(prepare({ ...node, checking: true })), /結果は、まだありません/);
});

test('開発でも、変更前の検証の間は実装を終えたように見せない', () => {
  const checking = task({ state: 'running', stage: 'verify', environment: { ...node, checking: true } });
  const steps = (value: Task) => pipeline(value).map(({ label, status }) => [label, status]);
  assert.deepEqual(steps(checking).slice(0, 3), [
    ['変更前の検証', 'current'],
    ['実装', 'todo'],
    ['検証', 'todo'],
  ]);
  const brief = { goal: '', criteria: [], approach: [], excludes: [], question: '' };
  assert.deepEqual(steps({ ...checking, brief }).slice(0, 3), [
    ['要件・設計', 'done'],
    ['変更前の検証', 'current'],
    ['実装', 'todo'],
  ]);
  // 差分ができた後の検証では、今までどおり実装を完了にする。
  assert.deepEqual(steps({ ...checking, candidate, environment: node }).slice(0, 2), [
    ['実装', 'done'],
    ['検証', 'current'],
  ]);
});

test('相談のために作業環境を選ぶ間は、実装の工程を予定として並べない', () => {
  const choosing = task({ state: 'running', stage: 'choose' });
  const ids = (value: Task) => pipeline(value).map(({ id }) => id);
  const agents = { ...choosing.agent_names, respond: 'judge' };
  assert.deepEqual(ids({ ...choosing, agent_names: agents }), ['choose', 'respond']);
  assert.deepEqual(ids(choosing).slice(0, 2), ['choose', 'implement']);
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

test('履歴には操作した人だけを示し、記録がない操作を作成者で補わない', () => {
  const person = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  assert.equal(operatorLabel({ by: person }), '操作した人 山田（01234567）');
  const shared = { id: 'shared-token', name: '共有トークン', source: 'service' };
  assert.equal(operatorLabel({ by: shared }), '操作した人 共有トークン');
  assert.equal(operatorLabel({ by: null }), '操作した人の記録なし');
  assert.equal(operatorLabel({}), null);

  const creator = { ...person, id: 'fedcba9876543210', name: '佐藤' };
  const view = detail({
    task: task({ created_by: creator }),
    history: [
      { revision: 1, at: 0, kind: 'created', detail: '依頼を受け付けました' },
      { revision: 2, at: 0, kind: 'pause', detail: '停止しました', by: null },
      { revision: 3, at: 0, kind: 'accept', detail: '差分を承認しました', by: person },
    ],
  });
  const html = renderHistory(view);
  // 主な出来事と、すべての実行記録の両方に出る。
  assert.equal(html.match(/操作した人 山田（01234567）/g)?.length, 2);
  assert.equal(html.match(/操作した人の記録なし/g)?.length, 2);
  assert.doesNotMatch(html, /佐藤/);
});

const unchangedReply = (summary: string) =>
  `差分は同じです。記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「${summary}」`;

test('主な出来事は定型の内部処理だけを省き、判断、指摘と返答、担当の切替、保留、警告を残す', () => {
  const person = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const routine: [kind: string, detail: string][] = [
    ['workspace', '基準版 aaaaaaaaaaaa の 12 ファイルを実行環境に固定しました'],
    ['retained', '試行を確定し、同じ実行環境を次の担当に引き継ぎました'],
  ];
  const kept: [kind: string, detail: string, title: string][] = [
    ['approve', '提案を承認しました', '提案を承認'],
    ['observed', 'scope · 依頼の範囲に収まっています', '観測を受領'],
    ['handover', '上限に達したため、もう一方の AI に替えます', '担当を切り替え'],
    ['rotate', '担当の AI を替えるため、環境を作り直します', '作業環境を作り直し'],
    ['reconnecting', '実行先と通信できません。再照合 1/3', '再接続'],
    ['unsure', '下限を確認してください', '判断を保留'],
    ['revise', '修正を依頼しました。残数が空欄です', '修正を依頼'],
    ['revise_unchanged', unchangedReply('元から 0 と表示します'), '指摘に返答（差分は変更なし）'],
    ['published', 'PR は発行した版のままです', 'PR に反映'],
    ['pr_checked', 'PR はマージされずに閉じられています', 'PR の状態を照合'],
    ['pr_watch_failed', 'PR の自動確認を完了できませんでした', 'PR の自動確認に失敗'],
    ['pr_watch_recovered', '自動確認が最後まで完了しました', 'PR の自動確認が回復'],
    ['merged', '発行した版のマージを確認しました', 'PR のマージを確認'],
    // 後の版で増えた種類は、重要かどうか分からないので隠さない。
    ['archived', '保管しました', 'archived'],
  ];
  const history = [...kept, ...routine].map(([kind, text], index) => ({
    revision: index + 1,
    at: 0,
    kind,
    detail: text,
    ...(kind === 'revise' && { by: person }),
  }));
  const html = renderHistory(detail({ history }));
  const [main, records] = html.slice(html.indexOf('主な出来事')).split('技術情報 · すべての実行記録 16 件');

  for (const [, , title] of kept) assert.ok(main.includes(`>${title}</h3>`), title);
  for (const [kind, text] of routine) {
    assert.ok(!main.includes(kind) && !main.includes(text), kind);
    assert.ok(records.includes(kind) && records.includes(text), kind);
  }
  assert.match(main, /定型の処理 2 件は省いています/);
  assert.match(main, /修正を依頼<\/h3><p[^>]*>操作した人 山田（01234567）<\/p>.*?残数が空欄です/);
  assert.match(main, /委任範囲 · 依頼の範囲に収まっています/);
  assert.match(main, /差分は同じです。<\/p>.*実装担当の説明「元から 0 と表示します」/);
  assert.doesNotMatch(main, /やり直します/);
  // 技術情報では、保存した文を書き換えずに読める。
  assert.ok(records.includes(unchangedReply('元から 0 と表示します')));
  assert.ok(records.includes('scope · 依頼の範囲に収まっています'));

  assert.doesNotMatch(renderHistory(detail({ history: history.slice(0, 1) })), /省いています/);
});

test('差分を変えない返答では、済んだ予定を除いて担当の説明を分け、形の違う文は変えない', () => {
  const text = (kind: string, value: string) => eventText({ kind, detail: value });
  const summary = '「0」は仕様です。\n変更しません。';
  const split = { text: '差分は同じです。', report: summary };
  assert.deepEqual(text('revise_unchanged', unchangedReply(summary)), split);
  assert.deepEqual(text('amend_unchanged', `差分は同じです。訂正後の条件で確認します。${summary}`), split);
  // 人や AI が同じ文を書いても、別の種類の出来事では削らない。
  for (const kind of ['revise', 'candidate', 'needs_check'])
    assert.deepEqual(text(kind, unchangedReply(summary)), { text: unchangedReply(summary) });
  assert.deepEqual(text('revise_unchanged', '以前の形の返答'), { text: '以前の形の返答' });
  assert.equal(text('review', 'scope · 範囲内です').text, '変更範囲 · 範囲内です');
  assert.equal(text('candidate', 'constructor · を直しました').text, 'constructor · を直しました');
});

test('修正の確認では、指摘した人、返答、担当の説明、今の判断を別の行に示す', () => {
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const asked = { revision: 4, at: 0, kind: 'revise', detail: '残数が空欄です' };
  const latest = { revision: 6, at: 0, kind: 'revise_unchanged', detail: unchangedReply('仕様どおりです') };
  const facts = (asker: typeof by | null) => {
    const exchange = { asked: { ...asked, by: asker }, latest };
    return followUpFacts(detail({ task: task({ candidate }), exchange, decision: { verdict: 'pass' } }));
  };
  assert.deepEqual(facts(by), [
    ['指摘した人', '山田（01234567）'],
    ['最新の指摘', 'r4　残数が空欄です'],
    ['今回の返答', '差分は同じです。'],
    ['実装担当の説明', '「仕様どおりです」'],
    ['AI の判断', '合格'],
  ]);
  assert.deepEqual(facts(null)[0], ['指摘した人', '記録なし']);
});

test('指摘の後に自動修正が続いても、最初の返答を途中版での返答として残す', () => {
  const event = (revision: number, kind: string, text: string) => ({ revision, at: 0, kind, detail: text });
  const viewOf = (first: Detail['history'][number]) =>
    detail({
      task: task({ candidate }),
      exchange: {
        asked: event(4, 'revise', '9時から17時の間だけです'),
        first,
        latest: event(9, 'candidate', '検証を直しました'),
      },
      decision: { verdict: 'pass' },
    });

  const repaired = viewOf(event(6, 'candidate', '9:00〜17:00 に制限しました'));
  assert.deepEqual(followUpFacts(repaired), [
    ['最新の指摘', 'r4　9時から17時の間だけです'],
    ['最初の返答', 'r6（途中版での返答）　9:00〜17:00 に制限しました'],
    ['最新の報告', 'r9　検証を直しました'],
    ['AI の判断', '合格'],
  ]);
  assert.match(
    render(repaired),
    /修正の確認.*履歴でこれまでのやり取りを見る.*確定した条件を示すものではありません。最初の返答の後にも報告/,
  );
  const explained = viewOf(event(6, 'revise_unchanged', unchangedReply('対象外です')));
  assert.deepEqual(followUpFacts(explained)[1], [
    '最初の返答',
    'r6（途中版での返答）　差分は同じです。「対象外です」',
  ]);
});

test('止まった修正を短い指示で続けても、起点の指摘を末尾まで、指摘した人と一緒に残す', () => {
  const event = (revision: number, kind: string, text: string) => ({ revision, at: 0, kind, detail: text });
  const by = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const limits = `${'受付の不具合です。'.repeat(20)}午前9時から午後5時の間。\n土曜は除く`;
  const exchange = {
    origin: { ...event(4, 'revise', limits), by },
    asked: { ...event(9, 'revise', '検証の結果に従って修正してください'), by: null },
    latest: event(11, 'candidate', '検証を直しました'),
  };
  const view = detail({ task: task({ candidate }), exchange, decision: { verdict: 'pass' } });
  assert.deepEqual(followUpFacts(view), [
    ['起点の指摘', `r4　指摘した人 山田（01234567）　${limits}`],
    ['最新の指摘', 'r9　指摘した人 記録なし　検証の結果に従って修正してください'],
    ['今回の返答', '検証を直しました'],
    ['AI の判断', '合格'],
  ]);
  assert.match(
    render(view),
    /土曜は除く.*確定した条件を示すものではありません。起点の指摘の修正が止まり、.*差分全体で確かめて/,
  );
  // 間の指摘は本文を並べず、件数と読む場所だけを示す。
  const longer = followUpFacts({ ...view, exchange: { ...exchange, between: 2 } });
  assert.deepEqual(longer[1], ['間の指摘', '2 件。履歴で読めます。']);
});

test('済んだ修正の後に条件を変えたら、指摘と並べず、条件の変更と履歴への入口を示す', () => {
  const amendments = [{ revision: 7, number: 1, before: '秒まで表示する', after: 'ミリ秒まで表示する' }];
  const revised = { summary: '修正依頼（r3）時の版から変わったファイル 1 件' };
  const view = detail({ task: task({ candidate, amendments }), criteria: ['ミリ秒まで表示する'], revised });
  const html = render(view);
  assert.match(
    html,
    /変更の概要.*履歴でこれまでのやり取りを見る.*受け入れ条件.*条件の変更履歴 · 1 件.*r7.*秒まで表示する/,
  );
  assert.doesNotMatch(html, /修正の確認|最新の指摘|今回の返答/);
  // 修正を頼んでいなければ、履歴への入口も足さない。
  assert.doesNotMatch(render({ ...view, revised: undefined }), /これまでのやり取り/);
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

function renderHistory(view: Detail): string {
  const nothing = () => undefined;
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  return renderToStaticMarkup(
    createElement(NavigationProvider, { value: navigation }, createElement(History, { view })),
  );
}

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

test('撤回の誤りには、不採用にしても直せる段階でだけ不採用を勧める', () => {
  const nothing = () => undefined;
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  const record = { id: 'one', candidate_id: 'v1', digest: 'd', inputs: '', reports: {}, judgment: judgment() };
  const row = { decision: 1, digest: 'd', item: 1, example: '-1', expected: '0', reason: '対象外' };
  const stopped: Task['outputs'] = [
    { ref: 'task@4', kind: 'trial', digest: 'd', title: '試作', withdrawn: true },
  ];
  const show = (overrides: Partial<Task>, actions: Detail['actions'] = [], rejected?: true) => {
    const view = detail({
      task: task({ decisions: [record], ...overrides }),
      actions,
      judgment: record.judgment,
      withdrawn: [{ ...row, rejected }],
    });
    return renderToStaticMarkup(
      createElement(NavigationProvider, { value: navigation }, createElement(Withdrawals, { view })),
    );
  };
  const reject = /判断を不採用にする/;
  const open = { pr_first: true, state: 'published', pr_head: 'feed', pr_status: 'open' } as const;

  // PR を作る前は、不採用にした後も修正を依頼できる。
  for (const before of [{}, { pr_first: true } as const]) {
    assert.match(show(before, ['revise']), reject);
    assert.match(show(before, ['revise'], true), /この撤回は無効です。再開後の判断で改めて確認します/);
  }

  const revisable = show(open, ['reconcile', 'revise']);
  assert.match(revisable, /不採用にせず、問題例と必要な結果を「修正を依頼」に書いてください/);
  assert.match(revisable, /判断の原文を開く/);
  assert.doesNotMatch(revisable, reject);

  // 照合の前、PR の変更後、レビューの途中は、修正を依頼できるまで待つ。
  const review = { head: 'feed', phase: 'observing' } as Task['pr_review'];
  for (const waiting of [
    { ...open, pr_status: undefined },
    { ...open, pr_status: 'changed' },
    { ...open, state: 'running', pr_review: review },
  ] as const) {
    const html = show(waiting, ['reconcile']);
    assert.match(html, /不採用にしないでください.*「修正を依頼」を選べるようになったら/);
    assert.doesNotMatch(html, reject);
  }

  // 不採用にした後は、直せる状態に戻す順序と、撤回が有効に戻ることを示す。
  const halted = show({ ...open, outputs: stopped }, ['reconcile'], true);
  assert.match(halted, /追記を解除し、「成果の引き継ぎ」で再開してから.*撤回は有効に戻ります/);
  assert.match(halted, /「関連情報」を開く/);
  assert.match(halted, /この撤回は無効です。</);

  // 修正を反映できない依頼では、新しい依頼を案内する。
  const overtaken = { code: 'previous_merged', message: 'マージ済み' };
  for (const ended of [
    { ...open, pr_status: 'merged' },
    { state: 'published' },
    { pr_first: true, problem: overtaken },
  ] as const) {
    const html = show(ended);
    assert.match(html, /新しい依頼に書いてください/);
    assert.doesNotMatch(html, /修正を依頼|不採用/);
  }
});

test('検証に成功した承認待ちでも、確かめていない版を概要に示す', () => {
  const note = '環境 web に登録した版が合いません。src/stock.mjs: node 20 に対して登録は 22.14.0。';
  const ready = task({ candidate, checks: [check(0)], checked: candidate.digest });
  const html = render(detail({ task: { ...ready, check_notes: [note] }, actions: ['accept'] }));
  assert.match(html, /検証時の注意/);
  assert.ok(html.includes(note));
  assert.doesNotMatch(render(detail({ task: ready, actions: ['accept'] })), /検証時の注意/);
});

/** 読む順を確かめる。並びが違うか、欠けていれば、その部分の文字を示して失敗する。 */
function assertOrder(html: string, parts: readonly string[]): void {
  let from = 0;
  for (const part of parts) {
    const at = html.indexOf(part, from);
    assert.ok(at >= 0, part);
    from = at + part.length;
  }
}

const later = ['経緯と資料', '進み方と実行条件', 'aria-label="進行状況"'];

test('質問では、原文、依頼の前提、答えた後の進み先を、経緯と工程より先に示す', () => {
  const base = task();
  const input = { ...base.input, request: '棚ごとの残数を表示する' };
  const problem = { code: 'planning_question', message: '単位は個ですか、箱ですか？' };
  const asked = task({ state: 'blocked', stage: 'implement', input, problem, environment: node });
  const view = detail({ task: asked, actions: ['revise', 'cancel'] });
  assert.deepEqual(outcomes(view), [['回答する', '回答を実装担当に渡し、実装を再開します。']]);
  const html = render(view);
  assertOrder(html, [
    '確認したいこと',
    problem.message,
    input.request,
    '選んだ後に進む先',
    '回答する',
    ...later,
  ]);
  assert.equal(html.split(input.request).length - 1, 1);

  // 長い依頼は冒頭だけを開き、全文を続きに残す。
  const long = `${'前提。'.repeat(200)}末尾の条件`;
  const folded = render(detail({ task: { ...asked, input: { ...input, request: long } } }));
  assertOrder(folded, ['依頼の前提', '…', '依頼の全文', '末尾の条件']);
});

test('選んだ後の進み先は、サーバーが示した操作だけを、始まる工程の違いと一緒に示す', () => {
  const problem = { code: 'unsure', message: '確認が必要です' };
  const unsure = task({ state: 'blocked', candidate, problem });
  const rows = (value: Task, actions: Detail['actions']) =>
    outcomes(detail({ task: value, actions, judgment: judgment({ verdict: 'unsure' }) }));
  const facts = new Map(rows(unsure, ['answer', 'revise', 'amend', 'cancel']));
  assert.deepEqual([...facts.keys()], ['回答する', '修正を依頼', '条件を変更']);
  assert.match(facts.get('回答する') ?? '', /^同じ差分のまま、総合判断だけ/);
  assert.match(facts.get('修正を依頼') ?? '', /実装から直します.*検証からやり直します/);
  assert.match(facts.get('条件を変更') ?? '', /検証コマンドは変わりません/);
  assert.deepEqual(rows(unsure, []), []);
  // 自動で進む間と、PR に発行した後は、ここでは選ばせない。
  assert.deepEqual(rows({ ...unsure, state: 'running' }, ['pause']), []);
  const published = pullTask({ state: 'published', published_url: pullUrl, pr_head: 'feed' });
  assert.deepEqual(rows(published, ['reconcile', 'revise']), []);
});

test('提案では、変えること、変えないこと、確かめることを、進み先と工程より先に示す', () => {
  const brief = {
    goal: '残数を棚ごとに示す',
    criteria: ['0 は 0 と表示する'],
    approach: ['集計を分ける'],
    excludes: ['発注の画面'],
    question: '単位は個ですか？',
  };
  const proposed = task({ state: 'proposal', stage: 'plan', brief });
  const view = detail({ task: proposed, actions: ['approve', 'revise', 'cancel'] });
  assertOrder(render(view), [
    'この提案で実装を始めるかを決めてください',
    '承認するまで、実装は始まりません',
    brief.question,
    '変えること',
    brief.goal,
    ...brief.approach,
    '変えないこと',
    ...brief.excludes,
    '確かめること',
    ...brief.criteria,
    '選んだ後に進む先',
    '提案を承認',
    ...later,
  ]);
  assert.match(new Map(outcomes(view)).get('修正を依頼') ?? '', /提案を作り直します。実装は始まりません/);
  const open = render(detail({ task: { ...proposed, brief: { ...brief, excludes: [] } } }));
  assert.match(open, /対象外の記載はありません/);

  // 承認できない間は、決められるように見せず、承認の進み先も出さない。
  assert.equal(decisionLead(detail({ task: proposed })), null);
  const held = { ...view, source_warning: '参照元を確認できません' };
  assert.deepEqual([decisionLead(held)?.title, decisionLead(held)?.held], ['今は提案を承認できません', true]);
  assert.ok(!outcomes(held).some(([name]) => name === '提案を承認'));
});

test('差分の承認は、この画面で承認する依頼だけに求め、公開やマージと分ける', () => {
  const ready = detail({ task: task({ candidate }), actions: ['accept', 'revise'] });
  assert.match(decisionLead(ready)?.title ?? '', /差分を承認するか/);
  assert.match(decisionLead(ready)?.body ?? '', /PR の作成とマージは始まりません/);
  assert.equal(decisionLead(detail({ task: pullTask(), actions: ['accept', 'publish'] })), null);
  const stopped = { ref: 'a@3', kind: 'trial' as const, digest: 'd', title: '試作', withdrawn: true };
  const halted = detail({ task: task({ candidate, outputs: [stopped] }), actions: ['accept'] });
  assert.equal(decisionLead(halted)?.title, '納品を止めています');
});

test('実行中は今の作業を先に示し、全体の工程は下で開けるようにする', () => {
  const html = render(detail({ task: task({ state: 'running', stage: 'verify', candidate }) }));
  assertOrder(html, ['検証を進めています', '工程 2 / 5（検証）', '変更の概要', '進み方と実行条件', '進行状況']);
  assert.doesNotMatch(render(detail()), /画面を閉じても処理は続きます/);
});

test('届いた成果は本文、未確認、根拠の順に示し、開発への入口は使える版だけに出す', () => {
  const ref = '0123456789abcdef@8';
  const content = {
    reason: '',
    answer: '在庫は足りています',
    evidence: [{ source: '@request', quote: '在庫', fact: '依頼に在庫の記載がある' }],
    assumptions: ['入荷は毎週'],
    unknowns: ['倉庫の棚卸し日'],
  };
  const artifact = { ref, base: 'a'.repeat(40), title: '在庫の調査', request: '', content };
  const output = { ref, kind: 'research' as OutputKind, digest: 'd', title: '在庫の調査' };
  const delivered = (overrides: Partial<Task> = {}, rest: Partial<Detail> = {}) =>
    render(
      detail({
        task: task({ state: 'delivered', stage: 'respond', outputs: [output], ...overrides }),
        artifact,
        ...rest,
      }),
    );
  const html = delivered();
  assertOrder(html, [
    '調査 · r',
    '開発の依頼を用意',
    '送信するまで何も始まりません',
    content.answer,
    '倉庫の棚卸し日',
    '入荷は毎週',
    '依頼に在庫の記載がある',
    '進み方と実行条件',
  ]);
  assert.doesNotMatch(html, /ほかの版の成果|aria-label="進行状況"/);

  const entry = /開発の依頼を用意/;
  assert.match(delivered({ outputs: [{ ...output, withdrawn: true }] }), /引き継ぎ停止中/);
  for (const refused of [
    delivered({ outputs: [{ ...output, withdrawn: true }] }),
    delivered({ outputs: [{ ...output, kind: 'page' }] }),
    delivered({ notes_only: true }),
    delivered({ study: { ref: 'decision-1', fingerprint: '' } }),
    delivered({}, { source_warning: '参照元を確認できません' }),
  ])
    assert.doesNotMatch(refused, entry);

  const earlier = { ...output, ref: '0123456789abcdef@3', title: '前の調査' };
  assertOrder(delivered({ outputs: [earlier, output] }), [content.answer, 'ほかの版の成果', '前の調査']);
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
