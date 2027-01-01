import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Action, Detail, Output, PullFeed, Task } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { detail, id, task, wire } from './extra/support.js';
import { includes, output, refused, start } from './support.js';

const url = 'https://github.com/example/app/pull/7';
const candidate = {
  id: 'c',
  digest: 'd'.repeat(64),
  paths: ['src/a'],
  added: 2,
  deleted: 1,
  summary: '下限を追加',
};

/** A change that is decided on GitHub. */
const judged = (parts: Partial<Task> = {}): Task =>
  task({ state: 'ready', stage: 'decide', github: 'example/app', pr_first: true, candidate, ...parts });
const published = (parts: Partial<Task> = {}): Task =>
  judged({ state: 'published', published_url: url, pr_head: 'e'.repeat(40), ...parts });

const show = (shown: Detail): Promise<string> => output(['show', id], { detail: async () => shown });

test('a change that is decided on GitHub cannot be approved here', async () => {
  const cases: [Task, RegExp][] = [
    [judged(), /^PR 方式の依頼のため、.*example\/app に作られる PR で確認してください$/],
    [published(), /^PR 方式の依頼のため、.*https:\/\/github\.com\/example\/app\/pull\/7$/],
  ];
  for (const [stored, expected] of cases) {
    for (const args of [
      ['accept', id],
      ['accept', id, '-rev', '5'],
    ]) {
      // Only reading is expected. An action would fail with another message.
      const started = start(args, { get: async () => stored });
      await refused(started.done, expected, args.join(' '));
      assert.equal(started.output, '');
    }
  }
  assert.match(await output(['accept', id, '-help']), /GitHub の PR で承認/);
});

test('the approval of a proposal and of every other change stays here', async () => {
  const acted: Action[] = [];
  const methods = (stored: Task) => ({
    get: async () => stored,
    act: async (_id: string, action: Action) => {
      acted.push(action);
      return stored;
    },
  });
  await output(['approve', id], methods(judged({ state: 'proposal', stage: 'plan' })));
  await output(['accept', id], methods(judged({ pr_first: undefined })));
  assert.deepEqual(wire(acted), [
    { kind: 'approve', revision: 5 },
    { kind: 'accept', revision: 5 },
  ]);
});

test('a request names the method and the place to approve before anything is written', async () => {
  const create = async () => judged({ state: 'queued', stage: 'plan', candidate: undefined });
  const text = await output(['create', '-project', 'app', '-title', '残数'], { create });
  includes(text, [
    row('納品方式', 'PR 方式', 'example/app', '検証と内部の判断を通過すると'),
    row('差分の承認先', 'GitHub の PR'),
  ]);

  const actions: Detail['actions'] = ['publish', 'revise', 'cancel'];
  const waiting = await show(detail({ task: judged(), actions }));
  includes(waiting, ['ready / decide', row('納品方式', 'PR 方式', 'example/app'), '自動で作成します。']);
  assert.doesNotMatch(waiting, /PR の照合結果|承認の前に確認/);
  assert.ok(!waiting.includes(`publish ${id}`));

  // Nothing repeats a failed publication by itself.
  const problem = { code: 'publish', message: '公開先が許可されていません' };
  const failed = await show(detail({ task: judged({ problem }), actions }));
  includes(failed, [problem.message, row('PR の作成', `publish ${id} -rev 5`)]);
  assert.ok(!failed.includes('自動で作成します。'));
});

test('the list does not leave a change that is decided on GitHub looking like one to approve here', async () => {
  const problem = { code: 'publish', message: '公開先が許可されていません' };
  const cases: [Task, string][] = [
    [judged(), 'ready（PR の作成待ち）'],
    [judged({ problem }), 'ready（PR を作成できず）'],
    [judged({ pr_first: undefined }), 'ready'],
    [judged({ state: 'running', stage: 'verify' }), 'running'],
  ];
  for (const [stored, status] of cases) {
    const text = await output(['list'], { list: async () => [stored] });
    includes(text, [`${id}  ${status}  ${stored.stage}  `]);
  }
});

test('a draft alone never looks like a finished delivery', async () => {
  const cases: [Task['pr_status'], string, string][] = [
    [undefined, 'PR の状態は未照合', 'GitHub で差分を確認し、承認とマージをします'],
    ['open', 'マージ待ち', 'レビューの承認だけでは納品は完了しません'],
    ['closed', 'マージされずに終了', '納品は完了していません'],
    ['changed', '発行した版と不一致', 'マージ済みでも、発行した版の納品とは扱いません'],
    ['merged', 'マージ済み', '納品は完了しました'],
  ];
  for (const [status, label, advice] of cases) {
    const stored = published({ pr_status: status });
    const merged = status === 'merged';
    const actions: Detail['actions'] = merged ? [] : ['reconcile'];
    const text = await show(detail({ task: stored, actions }));
    includes(text, [
      `published（${label}） / decide`,
      row('差分の承認先', 'GitHub の PR'),
      `\n${url}\n`,
      row('PR の照合結果', label, '発行した先端 eeeeeeeeeeee'),
      advice,
    ]);
    assert.equal(text.includes('納品は完了しました'), merged, label);
    assert.equal(text.includes(`reconcile ${id} -rev 5`), !merged, label);
    // Neither the approval of the other method nor the advice for a publication that still runs.
    assert.doesNotMatch(text, /承認済みの差分|GitHub に照会しています/);
    assert.ok(!text.includes(`accept ${id}`));

    includes(await output(['list'], { list: async () => [stored] }), [`published（${label}）`]);
    const synchronized = await output(['reconcile', id, '-rev', '5'], { act: async () => stored });
    assert.equal(synchronized, `${id}  published（${label}）  decide  r5\n${url}\n`);
  }

  const ordinary = await show(detail({ task: published({ pr_first: undefined, pr_head: undefined }) }));
  includes(ordinary, ['published / decide', url]);
  assert.doesNotMatch(ordinary, /納品方式|承認先|照合結果/);
});

test('what the checks leave open is counted before an approval on GitHub', async () => {
  const limits = { check_notes: ['版が合いません'], source_paths: ['src'] };
  const cautions = [
    row('承認の前に確認', '検証時の注意 1 件（内容は上）'),
    row('取得範囲の外', '利用や影響は未確認です（範囲は上）'),
  ];
  for (const status of [undefined, 'open'] as const) {
    const task = published({ ...limits, pr_status: status });
    includes(await show(detail({ task, actions: ['reconcile'] })), cautions);
  }
  for (const status of ['closed', 'changed', 'merged'] as const) {
    const text = await show(detail({ task: published({ ...limits, pr_status: status }) }));
    for (const caution of cautions) assert.ok(!text.includes(caution), status);
  }
});

/** The published version, whose use a person has stopped. */
const trial = (parts: Partial<Output> = {}): Output => ({
  ref: `${id}@4`,
  kind: 'trial',
  digest: candidate.digest,
  title: '試作',
  withdrawn: true,
  ...parts,
});

test('nothing suggests to merge a version that must not be used, and the way back is complete', async () => {
  const resume = `sharing ${id}@4 の -mode resume で引き継ぎを再開し`;
  const clear = '不採用などの追記（decision-1）を feedback の -mode clear で解除し';
  const solve = '参照元の警告を解消し';
  const warning = '参照元を確認できません';
  const stopped = [trial()];
  const rejected = [trial({ holds: ['decision-1'] })];
  const cases: [Task['outputs'], string | undefined, string[]][] = [
    [stopped, undefined, [resume]],
    [rejected, undefined, [clear, resume]],
    [undefined, warning, [solve]],
    [rejected, warning, [clear, resume, solve]],
  ];
  for (const [outputs, source_warning, steps] of cases) {
    const stored = published({ pr_status: 'open', outputs, check_notes: ['版が合いません'] });
    // The service knows nothing about the sources when it offers a revision.
    const text = await show(detail({ task: stored, actions: ['reconcile', 'revise'], source_warning }));
    includes(text, [
      'この PR はマージしません。GitHub でのマージは止まらないので、マージを防ぐには PR を閉じます。',
      row('この依頼を続ける', `${steps.join('、')}てから、revise で直すか、そのまま使うか`),
      '同じ PR の修正も、新しい自動レビューと自動修正も行いません',
      row('この版をやめる', 'GitHub で PR を閉じます。必要な変更は新しい依頼に書きます'),
      row('次の操作', 'reconcile'),
      row('照合', `reconcile ${id} -rev 5`),
    ]);
    assert.doesNotMatch(text, /承認とマージをします|承認の前に確認|reconcile \/ revise/);
    assert.ok(!text.includes(`revise ${id}`), text);
  }

  const { done } = start(['accept', id], { get: async () => published({ outputs: stopped }) });
  await refused(done, /停止中のため、PR をマージしないでください。続ける条件は show .*pull\/7$/);
});

test('a stop does not hide what has become of the pull request, and ends with a resumption', async () => {
  const outputs = [trial()];
  const cases: [Task['pr_status'], string, string][] = [
    ['open', 'マージ待ち・引き継ぎ停止中', 'この PR はマージしません'],
    ['changed', '発行した版と不一致・引き継ぎ停止中', 'GitHub で PR を発行した版に戻し、照合します'],
    ['closed', 'マージされずに終了・引き継ぎ停止中', 'GitHub で PR を開き直し、照合します'],
    [
      'merged',
      'マージ済み',
      'マージは取り消されません。直す必要があれば、マージ後の基準ブランチで新しい依頼に',
    ],
  ];
  for (const [pr_status, label, advice] of cases) {
    const merged = pr_status === 'merged';
    const stored = published({ pr_status, outputs });
    const text = await show(detail({ task: stored, actions: merged ? [] : ['reconcile'] }));
    includes(text, [`published（${label}） / decide`, advice]);
    assert.equal(text.includes('納品は完了しました'), merged, label);
    assert.equal(text.includes('この版をやめる'), !merged, label);
    includes(await output(['list'], { list: async () => [stored] }), [`published（${label}）`]);
  }

  const resumed = published({ pr_status: 'open', outputs: [trial({ withdrawn: undefined })] });
  const text = await show(detail({ task: resumed, actions: ['reconcile', 'revise'] }));
  includes(text, ['published（マージ待ち） / decide', '承認とマージをします', `revise ${id} -rev 5`]);
  assert.doesNotMatch(text, /停止中|この版をやめる/);
});

/** A revision that has not reached the pull request yet. */
const revised = (parts: Partial<Task> = {}): Task =>
  judged({ published_url: url, pr_previous: 'f'.repeat(40), ...parts });
const kept = row('前に発行した版', 'f'.repeat(12), '前に発行した PR は残っています');

test('an open draft can be revised in the same pull request', async () => {
  const command = `revise ${id} -rev 5`;
  const stored = published({ pr_status: 'open' });
  const text = await show(detail({ task: stored, actions: ['reconcile', 'revise'] }));
  includes(text, [
    row('修正', `${command} -note '…'`, '同じドラフト PR を更新します'),
    '今の版をマージしません。下書きを解除した PR は更新できません。',
  ]);
  // Only what the service offers is suggested.
  assert.ok(!(await show(detail({ task: stored, actions: ['reconcile'] }))).includes(command));
  assert.match(await output(['revise', id, '-help']), /同じドラフト PR を更新します/);

  const act = async () => revised({ state: 'queued', stage: 'implement' });
  includes(await output(['revise', id, '-rev', '5', '-note', '下限を 1 に'], { act }), [url, kept]);
});

test('an update never looks like a new pull request or like the end of the earlier one', async () => {
  const running = await show(detail({ task: revised({ state: 'running', stage: 'verify' }) }));
  includes(running, ['同じドラフト PR を更新', url, kept, 'マージや下書きの解除はしません']);

  const actions: Detail['actions'] = ['publish', 'revise', 'cancel'];
  const waiting = await show(detail({ task: revised(), actions }));
  includes(waiting, [kept, '自動で更新します。']);

  const problem = { code: 'publish', message: 'PR を更新できませんでした' };
  const failed = await show(detail({ task: revised({ problem }), actions }));
  includes(failed, [
    problem.message,
    kept,
    '別の PR は作りません。先に GitHub で PR の状態を確かめ',
    row('PR の更新', `publish ${id} -rev 5`),
  ]);

  const lost = { code: 'publish_unconfirmed', message: '反映できたかを確認できません' };
  const open = revised({ state: 'publishing', problem: lost });
  const unknown = await show(detail({ task: open, actions: ['reconcile'] }));
  includes(unknown, [kept, '別の PR は作らずに照合します', row('照合', `reconcile ${id} -rev 5`)]);

  for (const text of [running, waiting, failed, unknown]) {
    assert.doesNotMatch(text, /PR を作成|PR の作成|から作成します|自動で作成/);
  }
  const listed = await output(['list'], { list: async () => [revised(), revised({ problem })] });
  includes(listed, ['ready（PR の更新待ち）', 'ready（PR を更新できず）']);

  // Whoever wants to approve must not end up at the version that is being replaced.
  const { done } = start(['accept', id], { get: async () => revised() });
  await refused(done, /前の版が残っています。修正した版で更新された後に確認.*pull\/7$/);
});

test('after the merge of the version before, only the patch and a new request are suggested', async () => {
  const problem = { code: 'previous_merged', message: '前に発行した版の PR がマージ済みです' };
  const held = revised({ problem });
  const text = await show(detail({ task: held, actions: ['cancel'] }));
  includes(text, [
    'ready（前の版がマージ済み・修正版は未反映） / decide',
    problem.message,
    url,
    row(
      'マージ済みの版',
      'f'.repeat(12),
      '前に発行した版です。今回の修正版は含まれず、承認も納品もされていません',
    ),
    row('修正版の受け取り', `patch ${id}`),
    'マージ済みの内容も含みます。そのまま適用せず',
    '新しい依頼にします。Issue は指定せず',
    row('この依頼を終える', `cancel ${id} -rev 5`),
  ]);
  assert.ok(!text.includes(kept));
  assert.doesNotMatch(
    text,
    /納品は完了しました|自動で|PR を(作成|更新)|(publish|revise|reconcile|accept) [0-9a-f]/,
  );
  includes(await output(['list'], { list: async () => [held] }), [
    'ready（前の版がマージ済み・修正版は未反映）',
  ]);

  const { done } = start(['accept', id], { get: async () => held });
  await refused(done, /前の版でマージ済みで、今回の修正版は含まれません。続きは新しい依頼に.*pull\/7$/);

  const canceled = await show(detail({ task: revised({ state: 'canceled', problem }) }));
  includes(canceled, ['PR はマージ済みです。今回の修正版は反映されていません']);
  assert.doesNotMatch(canceled, /GitHub で閉じます/);
});

test('a revision that has stopped tells what became of the version before it', async () => {
  const actions: Detail['actions'] = ['retry', 'revise', 'cancel'];
  const problem = { code: 'timeout', message: '時間の上限に達しました' };
  const stopped = revised({ state: 'blocked', stage: 'implement', problem, pr_watch_failed: true });
  // Nobody knows whether the version before is still open.
  includes(await show(detail({ task: stopped, actions })), [kept, row('PR の自動確認', '失敗')]);

  const pr_feed: PullFeed = {
    head: 'f'.repeat(40),
    status: 'merged',
    draft: false,
    ci: 'success',
    comments: [],
    partial: false,
  };
  const behind: Task = { ...stopped, pr_feed };
  const merged = row('前に発行した版', 'f'.repeat(12), 'PR はマージ済みです。途中の修正は含まれず');
  const text = await show(detail({ task: behind, actions }));
  includes(text, [merged, row('次の操作', 'retry / revise / cancel')]);
  assert.ok(!text.includes(kept));
  assert.doesNotMatch(text, /PR の自動確認|自動で更新|同じドラフト PR を更新/);

  const act = async (): Promise<Task> => ({ ...behind, state: 'queued' });
  includes(await output(['retry', id, '-rev', '5'], { act }), [merged]);
  const { done } = start(['accept', id], { get: async () => behind });
  await refused(done, /前の版でマージ済みで、今回の修正版は含まれません。続きは新しい依頼に/);
  const canceled = await show(detail({ task: { ...behind, state: 'canceled' } }));
  includes(canceled, ['PR はマージ済みです。今回の修正版は反映されていません']);
});

test('a finished update is an ordinary draft again, and a cancellation leaves it open', async () => {
  const updated = published({ pr_previous: 'f'.repeat(40), pr_status: 'open' });
  const text = await show(detail({ task: updated, actions: ['reconcile', 'revise'] }));
  includes(text, [row('PR の照合結果', 'マージ待ち', '発行した先端 eeeeeeeeeeee')]);
  assert.ok(!text.includes(kept));

  const canceled = await show(detail({ task: revised({ state: 'canceled' }) }));
  includes(canceled, [url, '前に発行した PR は閉じずに残っています']);
  assert.ok(!canceled.includes(kept));
});

test('a lost reply is reconciled without claiming that somebody has approved', async () => {
  const problem = { code: 'publish_unconfirmed', message: '公開できたかを確認できません' };
  const open = judged({ state: 'publishing', problem });
  const text = await show(detail({ task: open, actions: ['reconcile'] }));
  includes(text, [
    'publishing（公開の結果が未確認）',
    row('対象', '検証済みの差分 dddddddddddd', 'example/app'),
    row('照合', `reconcile ${id} -rev 5`),
  ]);
  assert.doesNotMatch(text, /承認済みの差分|PR の照合結果/);
});
