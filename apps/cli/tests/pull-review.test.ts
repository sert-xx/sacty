import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Judgment, Report } from '@sacty/contracts/policy';
import type {
  Detail,
  OtherPost,
  PostReason,
  PullComment,
  PullFeed,
  PullPosts,
  PullReview,
  Task,
} from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { detail, id, task } from './extra/support.js';
import { includes, output } from './support.js';

const url = 'https://github.com/example/app/pull/7';
const head = 'e'.repeat(40);
const previous = 'f'.repeat(40);

const published = (parts: Partial<Task> = {}): Task =>
  task({
    state: 'published',
    stage: 'decide',
    github: 'example/app',
    pr_first: true,
    published_url: url,
    pr_head: head,
    pr_status: 'open',
    ...parts,
  });
const post = (key: string, parts: Partial<PullComment> = {}): PullComment => ({
  id: key,
  kind: 'comment',
  author: 'octo',
  body: `${key} の本文`,
  url: `${url}#issuecomment-1`,
  updated_at: '2026-01-02T03:04:05Z',
  trusted: true,
  ...parts,
});
const feed = (parts: Partial<PullFeed> = {}): PullFeed => ({
  head,
  status: 'open',
  draft: true,
  ci: 'success',
  comments: [],
  partial: false,
  ...parts,
});
const review = (parts: Partial<PullReview> = {}): PullReview => ({
  head,
  round: 1,
  phase: 'clear',
  summary: 'レビューの要点',
  seen: [],
  comments: [],
  ci: 'success',
  ...parts,
});

/** The service selects them, and its own tests cover the rules. */
const sorted = (parts: Partial<PullPosts>): PullPosts => ({
  received: [],
  pending: [],
  excluded: [],
  ...parts,
});
const others = (reason: PostReason, ...keys: string[]): OtherPost[] => keys.map((key) => ({ id: key, reason }));

const show = (
  parts: Partial<Task>,
  actions: Detail['actions'] = ['reconcile', 'revise'],
  pull_posts?: PullPosts,
): Promise<string> =>
  output(['show', id], { detail: async () => detail({ task: published(parts), actions, pull_posts }) });
const showPosts = (parts: Partial<Task>, posts: Partial<PullPosts>): Promise<string> =>
  show(parts, undefined, sorted(posts));

test('nothing is added without a feed and a review, or for another method', async () => {
  const added = /GitHub の取り込み|PR のレビュー|次にできること/;
  assert.doesNotMatch(await show({}), added);
  assert.doesNotMatch(await show({ pr_first: undefined, pr_feed: feed(), pr_review: review() }), added);
});

test('a feed alone looks neither like a review nor like an approval', async () => {
  const pr_feed = feed({ comments: [post('new')] });
  const text = await showPosts({ pr_feed }, { pending: others('unreviewed', 'new') });
  includes(text, [
    row('GitHub の取り込み', `先端 ${'e'.repeat(12)}`, '発行した版と同じ先端です'),
    row('  CI', '成功（承認とは別です）'),
    row('PR のレビュー', '今の版のレビュー結果はありません'),
    row('投稿 1', '取り込みのみ', 'コメント', '投稿者 octo', '書き込み権限を確認済み'),
    row('  原文', `${url}#issuecomment-1`),
  ]);
  assert.doesNotMatch(text, /承認済み|納品は完了しました/);

  const gaps = await show({ pr_feed: feed({ ci: 'unknown', partial: true, draft: false }) });
  includes(gaps, ['確認できず（成功とは扱いません）', '指摘がないことを示しません', '下書きが解除されている']);
  includes(await show({ pr_feed: feed({ ci: 'none' }) }), ['報告なし（合格とは扱いません）']);
});

test('each post says what the service tells about it, and no single one was adopted', async () => {
  const used = post('used', { kind: 'line', path: 'src/a', line: 3, head });
  const before = post('edited');
  const asked = post('asked', { kind: 'review', body: '', head: previous, request_changes: true });
  const comments = [
    used,
    { ...before, body: '書き直した' },
    asked,
    post('settled'),
    post('long', { truncated: true }),
    post('failed', { trusted: false, permission: 'failed' }),
    post('unasked', { trusted: false }),
    post('moved', { outdated: true }),
    post('future'),
  ];
  const stored = { pr_feed: feed({ comments }), pr_review: review({ comments: [used, before, asked] }) };
  const text = await showPosts(stored, {
    received: [{ id: 'used' }, { id: 'edited', cut: true, since: 'edited' }],
    pending: [
      ...others('edited', 'edited'),
      ...others('asked', 'asked'),
      ...others('seen', 'settled'),
      ...others('late', 'long'),
    ],
    excluded: [
      ...others('failed', 'failed'),
      ...others('unasked', 'unasked'),
      ...others('outdated', 'moved'),
      ...others('reopened' as PostReason, 'future'),
    ],
  });
  const names = [...text.matchAll(/^投稿 \d+\u3000([^\u3000]+)/gm)].map(([, name]) => name);
  assert.deepEqual(names, [
    'レビューで参照',
    'レビューで参照',
    '編集後・未判定',
    '人に確認を依頼',
    '以前の確認で参照',
    'レビュー開始後に追加',
    '権限を未確認',
    '権限を未確認',
    '変更済みの箇所',
    '扱いを判別できず',
  ]);
  includes(text, [
    row('  場所', 'src/a:3', `対象の版 ${'e'.repeat(12)}`),
    '投稿ごとの採否は記録していません。レビュー全体の結果は「要対応の指摘なし」です\n',
    '全文はレビューに渡せていません。この後に編集されています\n',
    row('  本文', 'なし'),
    'レビュー（変更の要求）',
    row('  変更の要求', '1 件'),
    row('  本文（先頭だけ取り込み）', 'long の本文'),
    '投稿者の権限を GitHub に照会できなかった',
    '書き込み権限は未確認',
    // What was dealt with before is not among them.
    'レビューで判定していない投稿が 3 件あります',
  ]);
});

test('without word from an earlier service, posts do not look as if there were none', async () => {
  const note = '投稿ごとの扱いを、接続先のサービスから受け取れていません';
  const pr_feed = feed({ comments: [post('new')] });
  includes(await show({ pr_feed }), [row('  投稿', '1 件'), note]);
  assert.ok(!(await show({ pr_feed: feed() })).includes(note));
  assert.ok(!(await showPosts({ pr_feed }, { pending: others('unreviewed', 'new') })).includes(note));
});

test('no outcome of a review reads like an approval, and an unknown one is not good', async () => {
  const cases: [PullReview['phase'], string, string][] = [
    ['clear', '要対応の指摘なし', '承認ではありません'],
    ['attention', '人の判断待ち', '直すなら revise'],
    ['fix', '修正候補・未反映', '自動で修正を始めます'],
    ['incomplete', '未完了', '問題がないとは扱いません'],
    ['observing', '途中で停止', '問題がないとは扱いません'],
    ['archived' as PullReview['phase'], '結果を判別できず', '問題がないとは扱いません'],
  ];
  for (const [phase, name, note] of cases) {
    const text = await show({ pr_review: review({ phase }) });
    includes(text, [row('PR のレビュー', name, 'この版で 1 回目'), row('  要点', 'レビューの要点'), note]);
    assert.doesNotMatch(text, /承認済み|納品は完了しました/, phase);
  }
  // Only what the service offers is suggested.
  assert.doesNotMatch(await show({ pr_review: review({ phase: 'attention' }) }, ['reconcile']), /revise/);
  const marked = await show({ pr_feed: feed({ draft: false }), pr_review: review({ phase: 'fix' }) });
  includes(marked, ['自動では修正しません']);
  assert.doesNotMatch(marked, /自動で修正を始めます/);
});

test('the perspectives show their point, what was adopted, and why something is held', async () => {
  const signal = { file: 'src/a', line: 3, fact: '負の数になる', impact: '誤表示', uncertainty: '' };
  const report: Report = {
    lens: 'acceptance',
    digest: 'd',
    summary: '条件を 1 件満たさない',
    signals: { 'acceptance-1': signal, 'acceptance-2': signal },
  };
  const judgment: Judgment = {
    verdict: 'change',
    action: '下限を設ける',
    responses: [
      { ref: 'acceptance-1', use: 'fix', reason: '条件に反する' },
      { ref: 'acceptance-2', use: 'ask', reason: '単位が不明' },
    ],
    corrections: [{ refs: [], basis: 'explicit', source: '0 以上', example: '-1', expected: '0' }],
  };
  const found = review({ phase: 'fix', reports: { acceptance: report }, judgment, repair: '下限を 0 に' });
  includes(await show({ pr_review: found }), [
    row('  観点 受け入れ条件', '条件を 1 件満たさない'),
    row('    修正', 'src/a:3', '負の数になる'),
    row('      理由', '条件に反する'),
    row('    保留・人に確認', 'src/a:3'),
    row('      理由', '単位が不明'),
    row('  観点 委任範囲', 'この観点の報告はありません'),
    row('  総合判断 · 要修正', '下限を設ける'),
    row('  修正候補', '0', '問題例 -1'),
    row('  修正の指示', '下限を 0 に'),
  ]);

  const opinion = { verdict: 'pass' as const, summary: '問題なし', findings: [] };
  const opinions = { scope: { lens: 'scope' as const, digest: 'd', opinion } };
  const advice = await show({ agent_names: {}, pr_review: review({ phase: 'attention', opinions }) });
  includes(advice, [
    '次は助言です。採否は決めず',
    row('  助言 委任範囲', '指摘なし', '問題なし'),
    row('  助言 既存の動作', '未着'),
  ]);
  assert.doesNotMatch(advice, /合格/);
});

test('a proposed repair is only shown while the implementer has it or can still get it', async () => {
  const repair = '下限を 0 に';
  const order = row('修正の指示', repair);
  const after = (phase: PullReview['phase'], parts: Partial<Task> = {}): Promise<string> =>
    show({ pr_review: review({ phase, repair }), ...parts });
  includes(await after('fix'), [order]);
  // The repair was left to a person, or the pull request has ended.
  assert.ok(!(await after('attention')).includes(order));
  for (const status of ['merged', 'closed', 'changed'] as const) {
    assert.ok(!(await after('fix', { pr_status: status })).includes(order), status);
  }
  const applied = review({ head: previous, phase: 'applied', repair });
  includes(await show({ pr_previous: previous, pr_review: applied }), [order]);
});

test('the record of another version never describes this one', async () => {
  const comment = post('used');
  const old: Partial<Task> = {
    pr_previous: previous,
    pr_feed: feed({ head: previous, comments: [comment] }),
    pr_review: review({ head: previous, phase: 'applied', comments: [comment] }),
  };
  const repairing: Partial<Task> = { ...old, state: 'running', stage: 'implement', pr_status: undefined };
  for (const parts of [old, { ...repairing, pr_head: undefined }]) {
    const posts = { received: [{ id: 'used' }], pending: others('seen', 'used') };
    includes(await showPosts(parts, posts), [
      '前に発行した版の記録です。今の版の状況ではありません',
      row('  CI', '成功（承認とは別です）', '今の版の結果ではありません'),
      row('PR のレビュー', '今の版のレビュー結果はありません'),
      row('  ほかの版のレビュー', `版 ${'f'.repeat(12)}`, '修正を開始', '今の版の結果ではありません'),
      row('投稿 1', '以前の確認で参照'),
    ]);
  }
  const merged = feed({ head: previous, status: 'merged' });
  const stopped: Partial<Task> = { ...repairing, state: 'blocked', pr_head: undefined, pr_feed: merged };
  includes(await show(stopped), ['マージ済みの、前に発行した版の記録です']);
});

test('a later result of the checks stands next to the first one, and the summary stays', async () => {
  const summary = '指摘なし。GitHub の CI は終わっておらず、結果は未確認です';
  const pending = '実行中（結果は決まっていません）';
  const later = ['その後の取り込みでは「成功（承認とは別です）」', '次の要点は、書いた時点の記録です'];
  const pr_review = review({ ci: 'pending', summary });
  const states: Partial<Task>[] = [{}, { pr_status: 'merged' }, { pr_watch_failed: true }];
  for (const parts of states) {
    const text = await show({ pr_feed: feed(), pr_review, ...parts });
    includes(text, [`${row('  開始時の CI', pending, ...later)}\n${row('  要点', summary)}`]);
  }
  // Neither the same result nor the one of another commit is a change.
  for (const pr_feed of [undefined, feed({ ci: 'pending' }), feed({ head: previous })]) {
    const text = await show({ pr_feed, pr_review });
    includes(text, [`${row('  開始時の CI', pending)}\n${row('  要点', summary)}`]);
  }

  const old = { pr_feed: feed({ head: previous }), pr_review: { ...pr_review, head: previous } };
  includes(await show({ ...old, pr_previous: previous }), [
    `${row('    開始時の CI', pending, ...later)}\n${row('    当時の要点', '')}`,
  ]);
});

test('once the pull request has ended, no outcome looks like a present one', async () => {
  const phases = [
    ['clear', '要対応の指摘なし'],
    ['attention', '人の判断待ち'],
    ['fix', '修正候補・未反映'],
  ] as const;
  for (const pr_status of ['merged', 'closed', 'changed'] as const) {
    for (const [phase, name] of phases) {
      const text = await show({ pr_status, pr_feed: feed(), pr_review: review({ phase }) }, []);
      includes(text, [
        '最後に取り込んだときの記録です',
        row('  CI', '当時は「成功（承認とは別です）」'),
        row('PR のレビュー', `当時は「${name}」`, 'この版で 1 回目', '最後に確認できたときの記録です'),
      ]);
      assert.doesNotMatch(text, /次にできること/, pr_status);
    }
  }
});

test('no outcome of a review leads to a merge or a repair of a version that must not be used', async () => {
  const outputs: Task['outputs'] = [
    { ref: `${id}@4`, kind: 'trial', digest: 'd', title: '試作', withdrawn: true },
  ];
  const showHeld = (parts: Partial<Task>, held: Partial<Detail>): Promise<string> =>
    output(['show', id], { detail: async () => detail({ task: published(parts), ...held }) });
  const actions: Detail['actions'] = ['reconcile', 'revise'];
  for (const phase of ['clear', 'attention', 'fix', 'incomplete', 'applied'] as const) {
    const stored = { pr_feed: feed(), pr_review: review({ phase }) };
    for (const text of [
      await showHeld({ ...stored, outputs }, { actions }),
      await showHeld(stored, { actions, source_warning: '参照元を確認できません' }),
    ]) {
      includes(text, [row('次にできること', 'レビューの結果にかかわらず、この PR はマージしません')]);
      assert.doesNotMatch(
        text,
        /自動で修正を始めます|直すなら revise|人が PR をマージします|マージを判断します/,
        phase,
      );
    }
  }

  const pr_review = review({ phase: 'observing', summary: '' });
  const reviewing: Partial<Task> = { state: 'running', stage: 'observe', outputs, pr_review };
  const text = await showHeld(reviewing, { actions: ['pause', 'cancel'] });
  includes(text, [
    'running（PR のレビュー・引き継ぎ停止中） / observe',
    'この PR はマージしません',
    row('レビューを止める', `pause ${id} -rev 5`),
  ]);
  assert.doesNotMatch(text, /マージは人が GitHub で行います/);
});

test('while the look at the pull request fails, the last success does not look like a present one', async () => {
  const stored: Partial<Task> = { pr_watch_failed: true, pr_feed: feed(), pr_review: review() };
  includes(await show(stored), [
    'published（マージ待ち・自動確認に失敗中）',
    row('PR の自動確認', '失敗', 'PR の状態、投稿、CI、レビューは、最後に確認できた時点のものです'),
    row('  理由', `history ${id}`),
    row('  CI', '当時は「成功（承認とは別です）」'),
    row('PR のレビュー', '当時は「要対応の指摘なし」'),
    'その後の自動確認に失敗しています',
  ]);
  const listed = await output(['list'], { list: async () => [published(stored)] });
  includes(listed, ['published（マージ待ち・自動確認に失敗中）']);

  // Nobody looks after a merge, so a mark that is left then says nothing.
  for (const parts of [{ pr_watch_failed: undefined }, { pr_status: 'merged' as const }]) {
    assert.doesNotMatch(await show({ ...stored, ...parts }), /自動確認/);
  }
});

test('a post cannot imitate a line, a cell, a control sequence or a link', async () => {
  const forged = `見本\r\n${row('PR の照合結果', 'マージ済み')}\u001b[2J\u202e`;
  const link = 'https://evil.example/#issuecomment-1';
  const comments = [post('bad', { author: `octo\n${forged}`, body: forged, url: link })];
  const posts = { pending: others('late', 'bad') };
  const stored = { pr_feed: feed({ comments }), pr_review: review({ summary: forged }) };
  const text = await showPosts(stored, posts);
  assert.doesNotMatch(text, /^PR の照合結果\u3000マージ済み/m);
  assert.ok(!text.includes(row('PR の照合結果', 'マージ済み')));
  assert.ok(!text.includes('\u001b') && !text.includes('\u202e') && !text.includes('evil.example'));
  includes(text, ['この PR の投稿だと確認できないため', row('  本文', '見本 PR の照合結果 マージ済み')]);
  for (const other of [`${url}1#issuecomment-1`, `${url}#issuecomment-1?x`, url]) {
    const pr_feed = feed({ comments: [post('bad', { url: other })] });
    includes(await showPosts({ pr_feed }, posts), ['リンクを示しません']);
  }
});

test('a long list is cut with the number of the posts that are left', async () => {
  const comments = Array.from({ length: 13 }, (_, i) => post(`post-${i}`));
  const latest = comments.map((comment) => comment.id).reverse();
  const pr_feed = feed({ comments });
  const text = await showPosts({ pr_feed }, { pending: others('unreviewed', ...latest) });
  includes(text, ['post-12 の本文', row('ほかの投稿 3 件', 'GitHub で確認してください')]);
  assert.ok(!text.includes('post-2 の本文'));
});

test('a review in progress looks neither like an update nor like a request that can be given up', async () => {
  for (const pr_previous of [undefined, previous]) {
    const parts: Partial<Task> = { state: 'running', stage: 'observe', pr_previous };
    const reviewing = { ...parts, pr_review: review({ phase: 'observing', summary: '' }) };
    const text = await show(reviewing, ['pause', 'cancel']);
    includes(text, [
      'running（PR のレビュー） / observe',
      '発行した版のレビューをしています。PR と差分は変わりません。',
      row('レビューを止める', `pause ${id} -rev 5`, '依頼と PR はそのまま残ります。cancel でも同じです'),
      row('PR のレビュー', '観点ごとに確認中'),
      '確認を待っています',
    ]);
    assert.doesNotMatch(text, /前に発行した PR は残っています|同じドラフト PR を更新|PR の照合結果/);
  }
  // The outcome is known before the environment of the last attempt is gone.
  const ended: Partial<Task> = { pr_review: review({ phase: 'incomplete' }) };
  includes(await show({ ...ended, state: 'cleaning' }, []), ['レビューの後片付けをしています', '未完了']);
  includes(await show({ ...ended, state: 'blocked' }, ['cleanup']), ['レビューが止まっています', '未完了']);
});
