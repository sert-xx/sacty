import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DecisionRecord, Judgment, Report, Signal } from '@sacty/contracts/policy';
import type { BehaviorRun, Detail, Task, Withdrawal } from '@sacty/contracts/task';

import { detail, id, run, task } from './support.js';

const signal: Signal = {
  file: 'src/stock.ts',
  line: 1,
  fact: '負数になる',
  impact: '表示が崩れる',
  uncertainty: '利用箇所',
};

function report(lens: Report['lens'], signals: Record<string, Signal>): Report {
  return { lens, digest: 'd', summary: `${lens} の要約`, signals };
}

function record(judgment: Partial<Judgment>, parts: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    id: 'e'.repeat(32),
    candidate_id: 'f'.repeat(32),
    digest: '0123456789abcdef',
    inputs: '',
    reports: {},
    judgment: { verdict: 'pass', action: '条件どおり', responses: [], ...judgment },
    ...parts,
  };
}

async function show(shown: Detail): Promise<string> {
  const { output } = await run({ detail: () => Promise.resolve(shown) }, ['decisions', id]);
  return output;
}

function includes(output: string, texts: readonly string[]): void {
  for (const text of texts) assert.ok(output.includes(text), `${text}\n${output}`);
}

test('a past decision never appears as the current one', async () => {
  const past = record(
    {
      verdict: 'change',
      action: '残数を直す',
      responses: [{ ref: 'maintenance-1', use: 'dismiss', reason: '以前は対象外' }],
      corrections: [
        { refs: [], basis: 'regression', source: '日付順', example: '並びが逆', expected: '元の順序に戻す' },
      ],
    },
    { reports: { maintenance: report('maintenance', { 'maintenance-1': signal }) }, conditions_revision: 3 },
  );
  const output = await show(
    detail({
      task: task({
        decisions: [past],
        reports: { scope: report('scope', { 'scope-1': { ...signal, fact: '今回だけの指摘' } }) },
        amendments: [
          { revision: 3, number: 1, before: '初出順', after: '最新順' },
          { revision: 4, number: 2, after: '重複をまとめる' },
        ],
        answers: {
          'decision-00000022': { question: '最新', answer: '現在は禁止\u001b[2J', revision: 23 },
          plan: { question: '当初', answer: '許可', revision: 10 },
        },
      }),
    }),
  );
  includes(output, [
    'この版の総合判断は未確定です。',
    '未判断 · scope-1 · src/stock.ts:1　今回だけの指摘',
    '過去（条件 r3） · 判断 1 · 差分 0123456789ab · 要修正\n残数を直す\n',
    '修正 1（統括の発見）\n変更前の動作　日付順\n問題例　並びが逆\n必要な結果　元の順序に戻す',
    '見送り · maintenance-1 · src/stock.ts:1　負数になる\n      影響　表示が崩れる\n      未確認　利用箇所\n      理由　以前は対象外',
    'r3　条件 1　初出順 → 最新順\nr4　条件 2　追加 → 重複をまとめる',
    '\n人の回答と指示（古い順）\nr10　当初\n  許可\nr23　最新\n  現在は禁止\ufffd[2J\n',
  ]);
  assert.ok(!output.includes('現在 ·'));
});

test('answers about unmet work are apart from those about a judgment', async () => {
  const answers = {
    'unmet-00000011': { question: '棚の場所', answer: '不要', revision: 12 },
    'unmet-00000007': { question: '棚の在庫', answer: '12 個', revision: 8 },
    'decision-00000009': { question: '下限は 0 か', answer: 'はい', revision: 10 },
  };
  const output = await show(detail({ task: task({ answers }) }));
  includes(output, [
    '\n人の回答と指示（古い順）\nr10　下限は 0 か\n  はい\n\n未実施の作業への回答（古い順）\nr8　棚の在庫\n  12 個\nr12　棚の場所\n  不要\n',
  ]);
  const { 'decision-00000009': judged, ...unmet } = answers;
  const onlyUnmet = await show(detail({ task: task({ answers: unmet }) }));
  assert.ok(onlyUnmet.includes(unmet['unmet-00000007'].answer) && !onlyUnmet.includes('人の回答と指示'));
  assert.ok(!onlyUnmet.includes(judged.question));
});

test('earlier problems are located by their decision, not by a file', async () => {
  const judgment: Partial<Judgment> = {
    responses: [
      { ref: 'earlier-1', use: 'dismiss', reason: '再送は対象外' },
      { ref: 'earlier-2', use: 'keep', reason: 'この版で解消' },
      { ref: 'comparison-1', use: 'dismiss', reason: '意図した変更' },
    ],
  };
  const last = record(judgment, {
    reports: {
      comparison: report('comparison', { 'comparison-1': { ...signal, file: '', line: 0, uncertainty: '' } }),
      earlier: report('earlier', {
        'earlier-1': { ...signal, file: 'decision-2', line: 1, uncertainty: '差分 d1 での判断' },
        'earlier-2': { ...signal, file: 'decision-2', line: 2, uncertainty: '' },
      }),
    },
  });
  const output = await show(detail({ task: task({ decisions: [last] }), judgment: last.judgment }));
  includes(output, [
    '現在 · 判断 1',
    '追加修正なし · comparison-1　負数になる',
    '撤回 · earlier-1 · 判断 2 の修正 1　負数になる\n      必要だった結果　表示が崩れる\n      当時の記録　差分 d1 での判断',
    '解消と判断 · earlier-2 · 判断 2 の修正 2',
  ]);
  assert.ok(!output.includes('decision-2'));
  assert.ok(!output.includes(':0'));
  assert.ok(!output.includes('未確定'));
});

test('earlier problems of a published version are located by its review', async () => {
  const shown = async (file: string, line = 3): Promise<string> => {
    const reports = { earlier: report('earlier', { 'earlier-1': { ...signal, file, line } }) };
    const last = record({}, { reports });
    return show(detail({ task: task({ decisions: [last] }), judgment: last.judgment }));
  };
  includes(await shown('pull-1'), ['未判断 · earlier-1 · 公開後レビュー 1 の修正 3　負数になる']);
  // A damaged reference must not look like a place.
  for (const file of ['pull-0', 'pull-01', 'pull-1x', 'decision-0', 'src/pull-1']) {
    includes(await shown(file), ['未判断 · earlier-1　負数になる']);
  }
  includes(await shown('pull-1', 0), ['未判断 · earlier-1　負数になる']);
});

test('a rejection is only advised while the task can still be revised after it', async () => {
  const withdrawal: Withdrawal = {
    decision: 2,
    digest: 'd',
    item: 1,
    example: '-1',
    expected: '0',
    reason: '対象外',
  };
  const advice = (parts: Partial<Task>, rejected?: true): Promise<string> =>
    show(detail({ task: task(parts), withdrawn: [{ ...withdrawal, rejected }] }));
  const reject = '合格の判断を feedback で不採用にできます';
  const open: Partial<Task> = {
    stage: 'decide',
    state: 'published',
    pr_first: true,
    pr_head: 'f'.repeat(40),
    pr_status: 'open',
  };

  includes(await advice({ state: 'ready', stage: 'decide', pr_first: true }), [reject]);
  includes(await advice({ state: 'ready', stage: 'decide' }, true), ['再開後の判断で改めて確認します。']);

  const revisable = await advice(open);
  includes(revisable, [`不採用にせず、問題例と必要な結果を revise ${id} -note で`]);
  assert.ok(!revisable.includes(reject), revisable);

  // The task still offers a revision, because only the detail tells about its sources.
  const source_warning = '参照元を確認できません';
  const doubtful = await show(detail({ task: task(open), withdrawn: [withdrawal], source_warning }));
  includes(doubtful, ['不採用にしないでください', 'revise を使えるようになったら']);

  // Before the first look and after a change, only a reconciliation is possible.
  for (const status of [undefined, 'changed'] as const) {
    const waiting = await advice({ ...open, pr_status: status });
    includes(waiting, ['不採用にしないでください', 'revise を使えるようになったら']);
    assert.ok(!waiting.includes(reject), waiting);
  }

  // Lifting the rejection restores the withdrawal, so no later decision asks about it.
  const outputs = [{ ref: `${id}@4`, kind: 'trial', digest: 'd', title: '試作', withdrawn: true }] as const;
  const halted = await advice({ ...open, outputs: [...outputs] }, true);
  includes(halted, ['-mode clear', '-mode resume', `revise ${id} -note`, '撤回は有効に戻ります']);
  assert.ok(!halted.includes('再開後の判断で改めて確認します'), halted);

  for (const ended of [{ ...open, pr_status: 'merged' }, { state: 'published' }] as const) {
    const output = await advice(ended);
    includes(output, ['新しい依頼に書いてください']);
    assert.ok(!output.includes(reject) && !output.includes('revise'), output);
  }
});

test('withdrawals and unconfirmed repairs ask for a check before the delivery', async () => {
  const withdrawal: Withdrawal = {
    decision: 4,
    digest: 'abcdef',
    from: 1,
    item: 3,
    example: '注文が消える',
    expected: '注文を残す',
    basis: 'explicit',
    source: '注文を失わない',
    amended: true,
    reason: '対象外と合意',
  };
  const reconsideration = {
    previous: '残数が負',
    then: '0 → -1',
    now: '0 → （なし）',
    quote: '原文',
    reason: '廃止',
  };
  const output = await show(
    detail({ withdrawn: [withdrawal], reconsideration, watched_values: ['$.qty　0 → 1'] }),
  );
  includes(output, [
    '以前の指摘の解消を確認できていません',
    '  今回の比較　0 → （なし）\n  根拠の原文　原文\n  今回の説明　廃止',
    '1 件撤回しています。納品前に理由を確認してください。',
    '当時の根拠　明示された条件　注文を失わない（その後に条件の訂正あり）',
    '判断 1 の修正 3 → 判断 4 で撤回 · 差分 abcdef',
    `番号は recall ${id} で確認`,
    '修正した値の推移　$.qty　0 → 1',
  ]);
  const rejected = await show(detail({ withdrawn: [{ ...withdrawal, rejected: true }] }));
  includes(rejected, ['この撤回は無効です']);
  assert.ok(!rejected.includes('feedback'));
});

test('measurements are apart from their history', async () => {
  const measured: BehaviorRun = {
    id: '1'.repeat(32),
    candidate_id: 'c1',
    digest: 'd1',
    scope: '',
    binding: '',
    image: '',
    summary: '在庫を超える出庫',
    input: '{"n":4}',
    before: { key: '', status: 'ok', value: '{"v":1}' },
    after: { key: '', status: 'timeout' },
    status: 'unknown',
  };
  const latest: BehaviorRun = {
    ...measured,
    id: '2'.repeat(32),
    after: { key: '', status: 'ok', value: '{"v":2}' },
    status: 'different',
    trend: 'returned',
  };
  const recorded = task({ behavior: [measured, latest] });
  const output = await show(detail({ task: recorded, current_behavior_id: latest.id }));
  includes(output, [
    '現在 · 操作の比較 2 · 差分 d1　同じ操作で原版と候補の出力が変わりました。一度変わった結果が以前の値に戻りました。',
    '過去 · 操作の比較 1 · 差分 d1　判定できない測定があります。',
    '  入力　{"n":4}\n  原版　同じ結果を2回確認　{"v":1}\n  候補　時間切れ\n',
  ]);
  const measuring = await show(detail({ task: { ...recorded, measuring: measured } }));
  includes(measuring, ['操作の比較　未完了です。']);
  assert.ok(!measuring.includes('現在 ·'));
});

test('JSON has every field, and the withdrawals only if there are any', async () => {
  const empty = await run({ detail: () => Promise.resolve(detail()) }, ['decisions', id], { json: true });
  assert.deepEqual(JSON.parse(empty.output), {
    judgment: null,
    reports: {},
    decisions: [],
    answers: [],
    criteria: [],
    amendments: [],
    behavior: [],
    measuring: null,
    current_behavior: null,
    watched_values: [],
    reconsideration: null,
  });
  // The reports of the decision include those that the controller added for it.
  const reports = { verification: report('verification', {}) };
  const last = record({}, { reports });
  const judged = detail({
    task: task({ decisions: [last], reports: {} }),
    judgment: last.judgment,
    withdrawn: [{ decision: 1, digest: 'd', example: '', expected: '', reason: '' }],
  });
  const { output } = await run({ detail: () => Promise.resolve(judged) }, ['decisions', id], { json: true });
  const view = JSON.parse(output) as { reports: unknown; withdrawn: unknown[] };
  assert.deepEqual(view.reports, reports);
  assert.equal(view.withdrawn.length, 1);
});

test('a task without an orchestrator refers to its reviews', async () => {
  const output = await show(detail({ task: task({ agent_names: {} }) }));
  assert.equal(output, `この依頼の観点別レビューは show ${id} で確認できます。\n`);
});
