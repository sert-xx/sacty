import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactBody, Origins } from '@/features/detail/artifact';
import {
  checkNotes,
  Reconsideration,
  sharedCautions,
  TestEdits,
  Withdrawals,
} from '@/features/detail/cautions';
import { MAX_LINES, parsePatch } from '@/features/detail/diff';
import { DiffPanel, PatchFiles } from '@/features/detail/diff-view';
import { EvidencePanel, EvidenceSummary, Findings } from '@/features/detail/evidence';
import { NavigationProvider } from '@/features/detail/parts';
import { canDevelop, Outputs, PageRoute, ResultBar, SourceNotice } from '@/features/detail/sources';
import type { Api } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import type {
  Artifact,
  BehaviorRun,
  Candidate,
  Catalog,
  Check,
  DecisionRecord,
  Detail,
  Judgment,
  Output,
  Report,
  Task,
} from '@/lib/types';

const nothing = () => undefined;
const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
const api: Api = { get: unused, post: unused, text: unused };
const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };

const render = (element: ReactElement): string =>
  renderToStaticMarkup(createElement(NavigationProvider, { value: navigation }, element));

function inEnglish<T>(work: () => T): T {
  setLanguage('en');
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

/** 和文の文字と記号。入力をすべて英語にした表示に残っていれば、訳し忘れている。 */
const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff01-\uff60]+/;
function assertEnglish(shown: string, name = shown) {
  assert.notEqual(shown, '', name);
  assert.equal(JAPANESE.exec(shown)?.[0], undefined, name);
}

/** 言葉を除いた表示。色、アイコン、開閉、並びが残る。 */
const shape = (html: string): string =>
  html.replace(/aria-label="[^"]*"/g, 'aria-label').replace(/>[^<]+</g, '><');

const candidate: Candidate = {
  id: 'v2',
  digest: 'digest-2',
  paths: ['src/stock.mjs'],
  added: 1,
  deleted: 1,
  summary: 'Added a lower limit',
};

const task = (overrides: Partial<Task> = {}): Task => ({
  id: '0123456789abcdef',
  revision: 5,
  state: 'ready',
  stage: 'decide',
  input: {
    project: 'sample',
    title: 'Fix the count',
    request: 'Never show a count below 0',
    mode: 'quick',
    context: 'shared',
    backend: 'local',
    lenses: ['acceptance', 'scope'],
    allowed_paths: ['src', 'test'],
  },
  created: 0,
  updated: 0,
  base: 'a'.repeat(40),
  branch: 'main',
  demo: false,
  excluded: 2,
  source_paths: ['src'],
  agent_names: { implement: 'writer', observe: 'observer', decide: 'judge' },
  context_digest: 'c'.repeat(64),
  reworks: 1,
  max_reworks: 2,
  retries: 0,
  runs: 3,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 2, files: 1, source_bytes: 1, sent_bytes: 2000, received_bytes: 3000 },
  ...overrides,
});

const detail = (overrides: Partial<Detail> = {}): Detail => ({
  task: task(),
  history: [],
  actions: [],
  decision: { verdict: 'pending' },
  ...overrides,
});

const check = (overrides: Partial<Check> = {}): Check => ({
  command: ['node', '--test'],
  exit: 0,
  output: 'ok',
  truncated: false,
  duration_ms: 1200,
  ...overrides,
});

const signal = {
  file: 'src/stock.mjs',
  line: 3,
  fact: 'Shows -1',
  impact: 'Wrong count',
  uncertainty: 'Imports',
};
const report = (lens: Report['lens'], signals: Report['signals']): Report => ({
  lens,
  digest: candidate.digest,
  summary: `Looked at ${lens}`,
  signals,
});
const reports = {
  acceptance: report('acceptance', { 'acceptance-1': signal, 'acceptance-2': signal }),
  earlier: report('earlier', { 'earlier-1': { ...signal, file: 'decision-1', line: 1 } }),
};

const change: Judgment = {
  verdict: 'change',
  action: 'Fix the lower limit',
  repair_from: 'previous',
  reconsider: 'below 0',
  responses: [
    { ref: 'acceptance-1', use: 'fix', reason: 'Requested' },
    { ref: 'comparison-1', use: 'dismiss', reason: 'Intended' },
    { ref: 'earlier-1', use: 'dismiss', reason: 'Out of scope' },
  ],
  corrections: [
    { refs: [], basis: 'explicit', source: 'below 0', example: '-1', expected: '0' },
    { refs: ['acceptance-1', 'scope-1'], basis: 'regression', source: '3', example: '2', expected: '3' },
  ],
};
const pass: Judgment = { verdict: 'pass', action: 'Can be approved', responses: [] };
const record = (id: string, judgment: Judgment, revision?: number): DecisionRecord => ({
  id,
  candidate_id: 'v1',
  digest: 'digest-1',
  inputs: '',
  reports,
  judgment,
  conditions_revision: revision,
});

const run = (overrides: Partial<BehaviorRun>): BehaviorRun => ({
  candidate_id: 'v1',
  digest: 'digest-1',
  scope: 's',
  probe_id: 'p',
  summary: 'Order 3 items',
  input: '{"count":3}',
  before: { key: 'k', status: 'ok', value: '' },
  after: { key: 'k', status: 'timeout' },
  ...overrides,
});
const behavior = [
  run({ id: 'b1', status: 'unknown' }),
  run({ id: 'b2', status: 'same', probe_id: 'other', trend: 'returned' }),
  run({ id: 'b3', status: 'different' }),
];

const comparisons = [
  { check: 1 },
  { check: 2, rows: [{ input: '3', before: '', after: '-1' }] },
  { check: 3, rows: [{ input: '3', before: '1', after: '1' }] },
];

const judged = detail({
  task: task({
    candidate,
    checks: [check(), check({ exit: 1, output: '', truncated: true })],
    check_notes: ['Node 20 is used'],
    reports,
    behavior,
    decisions: [record('first', change), record('second', change, 4), record('third', change)],
  }),
  judgment: change,
  comparisons,
  current_behavior_id: 'b3',
  watched_values: ['-1 → 0'],
  behavior_differences: { b3: ['count: 1 → 0'] },
  test_edits: [{ file: 'test/stock.test.mjs', line: 4, ref: 'check-1' }],
});
const finding = {
  severity: 'must' as const,
  criterion: 1,
  file: 'src/stock.mjs',
  line: 3,
  detail: 'Shows -1',
  evidence: 'below 0',
};
const reviewed = detail({
  task: task({
    agent_names: { implement: 'writer', review: 'reader' },
    demo: true,
    remote_source: true,
    reviews: {
      acceptance: {
        lens: 'acceptance',
        digest: candidate.digest,
        opinion: {
          verdict: 'change',
          summary: 'One problem',
          findings: [finding, { ...finding, severity: 'note' }],
        },
      },
    },
  }),
});

const brief = {
  goal: 'Keep the count at 0 or more',
  criteria: ['Show 0 when oversold'],
  approach: ['Add a lower limit'],
  excludes: ['Orders'],
  question: 'Also on Saturdays?',
};
const ref = '0123456789abcdef@8';
const evidence = [
  { source: '@request', quote: 'below 0', fact: 'The request says so', criterion: 1 },
  { source: '@1', quote: 'stock', fact: 'Found earlier', line: 2 },
  ...[1, 2, 3, 4].map((line) => ({ source: 'src/stock.mjs', quote: 'count', fact: `Line ${line}`, line })),
];
const artifact: Artifact = {
  ref,
  base: 'a'.repeat(40),
  title: 'Stock research',
  request: 'Research the stock',
  criteria: ['Name the source'],
  corrections: [{ question: 'Which shelf?', answer: 'Shelf A', revision: 3 }],
  from: ['fedcba9876543210@2'],
  trial: {
    candidate: 'v1',
    digest: 'd'.repeat(20),
    status: 'check_failed',
    summary: 'Tried a limit',
    decision: 'Not decided',
    criteria: ['Show 0'],
    required: 3,
    exits: [0, 1],
    notes: ['Node 20 is used'],
    record: 'check-1',
    record_digest: 'd',
  },
  inspection: {
    summary: 'Three checks',
    limit: 'Does not cover images',
    items: (['pass', 'difference', 'unknown'] as const).map((status, index) => ({
      rule: `rule-${index}`,
      check: index + 1,
      title: `Check ${status}`,
      scope: 'Dependencies',
      impact: 'Old packages',
      status,
      exit: status === 'unknown' ? undefined : index,
    })),
  },
  content: {
    reason: 'Asked for research',
    answer: 'There is enough stock',
    evidence,
    assumptions: ['Weekly delivery'],
    unknowns: ['Date of the count'],
    proposal: { ...brief, parallel: true },
    page: {
      title: 'Stock',
      intro: 'How to read it',
      sections: [{ heading: 'Count', paragraphs: ['Per shelf'] }],
    },
    epic: {
      title: 'Stock',
      audience: 'Shops',
      problem: 'Wrong count',
      outcome: 'Right count',
      measure: 'Weekly',
      acceptance: ['Show 0'],
      excludes: ['Orders'],
    },
  },
};

const catalog: Catalog = {
  projects: {},
  backends: {},
  context: 'shared',
  backend: 'local',
  concurrency: 1,
  max_reworks: 2,
  orchestrator: 'judge',
  manage: false,
  git_profiles: [],
};
const output: Output = { ref, kind: 'research', digest: 'd', title: 'Stock research' };
const earlier: Output = { ...output, ref: '0123456789abcdef@3', withdrawn: true };
const delivered = (outputs: Output[]): Detail =>
  detail({ task: task({ state: 'delivered', stage: 'respond', outputs }), artifact });
const page = delivered([{ ...output, kind: 'page' }]);

const issued = { pr_first: true, state: 'published', pr_head: 'feed', pr_status: 'open' } as const;
const trial: Output = { ref: 'task@4', kind: 'trial', digest: 'd', title: 'Prototype', withdrawn: true };
const withdrawn = (overrides: Partial<Task>, actions: Detail['actions'] = [], count = 1): Detail =>
  detail({
    task: task({ decisions: [record('one', pass)], ...overrides }),
    judgment: pass,
    actions,
    withdrawn: Array.from({ length: count }, (_, index) => ({
      decision: 2,
      digest: candidate.digest,
      from: 1,
      item: index + 1,
      example: 'Count is -1',
      expected: 'Count is 0',
      basis: 'explicit' as const,
      source: 'below 0',
      amended: true,
      reason: 'Out of scope',
      rejected: index === 1 || undefined,
    })),
  });
const advice = {
  reject: withdrawn({}, ['revise'], 5),
  revise: withdrawn(issued, ['revise']),
  wait: withdrawn(issued),
  resume: withdrawn({ ...issued, outputs: [trial] }),
  over: withdrawn({ ...issued, pr_status: 'merged' }),
};

const patch = [
  'diff --git a/old.txt b/moved.txt',
  'similarity index 90%',
  'rename from old.txt',
  'rename to moved.txt',
  '--- a/old.txt',
  '+++ b/moved.txt',
  '@@ -1 +1 @@',
  '-在庫 1 個',
  '+在庫 0 個',
  '',
].join('\n');

const reconsideration = { previous: 'fix', then: '-1', now: '-1', quote: 'below 0', reason: 'Same value' };
const sourceChange = { ref, latest: ref, status: 'compared' as const };
const bar = { artifact, catalog, onNew: nothing };

const views: Readonly<Record<string, ReactElement>> = {
  成果: createElement(ArtifactBody, { artifact }),
  参照元: createElement(Origins, { from: artifact.from }),
  検証と総合判断: createElement(EvidencePanel, { view: judged }),
  検証とレビュー: createElement(EvidencePanel, { view: reviewed }),
  総合判断の要約: createElement(EvidenceSummary, { view: judged }),
  レビューの要約: createElement(EvidenceSummary, { view: reviewed }),
  再検討: createElement(Reconsideration, { view: detail({ reconsideration }) }),
  テストの変更: createElement(TestEdits, { view: judged }),
  ...Object.fromEntries(
    Object.entries(advice).map(([name, view]) => [`撤回 ${name}`, createElement(Withdrawals, { view })]),
  ),
  差分なし: createElement(DiffPanel, { api, task: task(), refresh: nothing }),
  差分の読み込み: createElement(DiffPanel, { api, task: task({ candidate }), refresh: nothing }),
  空の差分: createElement(PatchFiles, { patch: '' }),
  参照元の警告: createElement(SourceNotice, { view: detail({ source_warning: 'Unavailable' }) }),
  参照元の新版: createElement(SourceNotice, { view: detail({ source_changes: [sourceChange] }) }),
  成果の次の使い道: createElement(ResultBar, { ...bar, view: delivered([output]) }),
  停止した成果: createElement(ResultBar, { ...bar, view: delivered([{ ...output, withdrawn: true }]) }),
  ページへの反映: createElement(PageRoute, { view: page, catalog }),
  ほかの版: createElement(Outputs, { view: delivered([earlier, output]) }),
  成果物: createElement(Outputs, { view: { ...delivered([earlier, output]), artifact: undefined } }),
};

describe('成果と根拠の英語の表示', () => {
  it('訳し忘れた言葉を残さず、色、アイコン、開閉、並びは日本語と同じにする', () => {
    for (const [name, view] of Object.entries(views)) {
      const japanese = render(view);
      const english = inEnglish(() => render(view));
      assert.match(japanese, JAPANESE, name);
      assertEnglish(english, name);
      assert.equal(shape(english), shape(japanese), name);
      assert.equal(render(view), japanese, name);
    }
  });

  it('依頼、引用、ログ、差分、サーバーの説明は、どちらの言語でも原文のまま示す', () => {
    const originals = [
      '在庫を 0 未満にしない',
      '依頼に「0 未満」とある',
      '「在庫」の検査が失敗　1 件',
      '環境 web の版が合いません。',
      '参照元を確認できません',
      '-在庫 1 個',
      '+在庫 0 個',
    ] as const;
    const [request, fact, log, note, warning] = originals;
    const quoted = {
      ...artifact,
      request,
      content: { ...artifact.content, evidence: [{ ...evidence[0], fact }] },
    };
    const failed = detail({
      task: task({ checks: [check({ exit: 1, output: log })], check_notes: [note] }),
    });
    const show = () =>
      [
        createElement(ArtifactBody, { artifact: quoted }),
        createElement(EvidencePanel, { view: failed }),
        createElement(SourceNotice, { view: detail({ source_warning: warning }) }),
        createElement(PatchFiles, { patch }),
      ]
        .map(render)
        .join('');
    const english = inEnglish(show);
    for (const html of [show(), english])
      for (const original of originals) assert.ok(html.includes(original), original);
    assertEnglish(originals.reduce((html, original) => html.split(original).join(''), english));
  });

  it('差分の読み取りは言語で変わらず、変更の種類と読み上げの名前だけを訳す', () => {
    assert.deepEqual(
      inEnglish(() => parsePatch(patch)),
      parsePatch(patch),
    );
    const html = inEnglish(() => render(createElement(PatchFiles, { patch })));
    assert.match(html, /old\.txt → moved\.txt.*Renamed.*aria-label="Diff of moved\.txt"/s);
  });

  it('省いた行と件数を、単数と複数に合わせて示す', () => {
    const long = (lines: number) =>
      `diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -0,0 +1 @@\n${'+line\n'.repeat(lines)}`;
    const shown = (lines: number) => inEnglish(() => render(createElement(PatchFiles, { patch: long(lines) })));
    const first = `the first ${MAX_LINES.toLocaleString()} lines`;
    assert.ok(shown(MAX_LINES).includes(`${first}. 1 more line is omitted.`));
    assert.ok(shown(MAX_LINES + 1).includes(`${first}. 2 more lines are omitted.`));
    const title = (count: number) => {
      const paths = Array.from({ length: count }, (_, index) => `src/${index}.mjs`);
      const props = { api, task: task({ candidate: { ...candidate, paths } }), refresh: nothing };
      return inEnglish(() => render(createElement(DiffPanel, props)));
    };
    assert.match(title(1), /Changes in 1 file</);
    assert.match(title(2), /Changes in 2 files</);
  });
});

describe('英語でも変えない、安全側の判定', () => {
  it('失敗、未実施、知らない値を、成功や承認に見せない', () => {
    const shown = (element: ReactElement) => inEnglish(() => render(element));
    const failed = shown(
      createElement(EvidencePanel, { view: detail({ task: task({ checks: [check({ exit: 1 })] }) }) }),
    );
    assert.match(failed, /Failed/);
    assert.doesNotMatch(failed, /Passed/);

    const { inspection } = artifact;
    assert.ok(inspection && artifact.trial);
    const status = 'future' as never;
    const items = [{ ...inspection.items[0], status, exit: undefined }];
    const unknown = shown(
      createElement(ArtifactBody, {
        artifact: { ...artifact, trial: { ...artifact.trial, status }, inspection: { ...inspection, items } },
      }),
    );
    assert.match(
      unknown,
      /Status could not be confirmed.*No result.*If the condition is not met.*Not run, no result/s,
    );
    assert.match(unknown, /2 of 3 run, 1 not run/);

    const verdict = { ...pass, verdict: status };
    const undecided = shown(createElement(EvidencePanel, { view: detail({ judgment: verdict }) }));
    assert.match(undecided, /Not decided yet/);
    assert.match(shown(createElement(Findings, { items: [finding] })), /Fix required.*Criterion 1/s);
  });

  it('撤回が誤りのときの案内を、直せる段階ごとに分ける', () => {
    const shown = inEnglish(() =>
      Object.fromEntries(
        Object.entries(advice).map(([name, view]) => [name, render(createElement(Withdrawals, { view }))]),
      ),
    );
    assert.match(
      shown.reject,
      /5 issues.*reject the decision under “Related information”.*2 more withdrawals/s,
    );
    assert.equal(shown.reject.split('This withdrawal is void').length - 1, 1);
    assert.match(shown.revise, /do not reject the decision\. Write .* in “Request changes”/);
    assert.match(shown.wait, /do not reject the decision.*When “Request changes” becomes available/);
    assert.match(shown.resume, /clear the rejection.*resume sharing.*makes the withdrawal take effect again/);
    assert.match(shown.over, /in a new task/);
    assert.doesNotMatch(shown.over, /reject|Request changes/);
  });

  it('承認前の注意は、どちらの言語でも同じ件数で、確かめていないことを伝える', () => {
    const answers = { 'unmet-1': { question: 'Count shelf A', answer: '12', revision: 3 } };
    const view = { ...judged, task: { ...judged.task, answers }, current_behavior_id: 'b1' };
    const cautions = inEnglish(() => sharedCautions(view));
    assert.equal(cautions.length, sharedCautions(view).length);
    assert.equal(cautions.length, 6);
    for (const caution of cautions) assertEnglish(caution);
    const [scope, note, compared, operation, edits, unmet] = cautions;
    assert.match(scope, /outside that scope are unconfirmed/);
    assert.equal(note, 'Node 20 is used');
    assert.match(compared, /check 1 could not be compared/);
    assert.match(operation, /“Could not confirm”.*have not been confirmed/);
    assert.match(edits, /^Changed 1 test line that appeared in failure logs\. Compare/);
    assert.match(unmet, /could not do.*: 1\.$/);
    assert.equal(inEnglish(() => checkNotes(view)).length, checkNotes(view).length);
  });

  it('開発へ進む入口と、停止の表示は、言語で変わらない', () => {
    const stopped = { ...output, withdrawn: true };
    const judge = () => [output, stopped].map((item) => canDevelop(item, delivered([item]), catalog));
    assert.deepEqual(judge(), [true, false]);
    assert.deepEqual(inEnglish(judge), [true, false]);
    const shown = (item: Output) =>
      inEnglish(() => render(createElement(ResultBar, { ...bar, view: delivered([item]) })));
    assert.match(shown(output), /Prepare development task.*Nothing starts until you submit it/s);
    assert.match(shown(stopped), /Sharing stopped/);
    assert.doesNotMatch(shown(stopped), /Prepare development task/);
  });
});
