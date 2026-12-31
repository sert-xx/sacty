// Questions that stop the delivery, and what a person has to know before approving.
import assert from 'node:assert/strict';
import { states } from './tasks.mjs';

const question = '元の在庫が負の場合も、表示は 0 を下限にしますか？';
const blocked = ['差分を承認', 'パッチを保存'];
const unconfirmed = '操作の比較だけでは、以前の指摘の解消を確認できていません';

export async function questions({ ui, steps }) {
  await steps.request({
    kind: 'quick',
    text: '着手前の在庫確認',
    criteria: '出庫超過の表示に下限を設ける',
  });
  await ui.status(states.blocked);
  await ui.absent('button', blocked, '#footer');
  await steps.act('回答する');
  await ui.literal('下限を <b>0</b> にすると超過分は見えなくなります。');
  await ui.fill('下限を <b>0</b> にすると', '0としてください。');
  await steps.submit('回答する');
  await steps.accept();

  // This answer only repeats the judgment. The former one stays readable.
  await steps.request({
    kind: 'quick',
    text: '負の在庫の扱いを確認',
    criteria: '出庫超過の表示は 0 にする',
  });
  await ui.status(states.blocked);
  // The question comes with the request that it is about, and with where an answer leads.
  await ui.see([question, 'いいえ＝元の計算を保つ', '依頼の前提負の在庫の扱いを確認', '選んだ後に進む先']);
  await ui.absent('button', blocked, '#footer');
  await ui.screens('question');
  await steps.act('回答する');
  await ui.see('同じ差分と観測で総合判断だけをやり直します。');
  await ui.fill(question, 'はい。<em>0</em>を下限にします。');
  await steps.submit('回答する');
  await ui.status(states.ready);
  await ui.unfold('確認事項と回答 · 1 件');
  await ui.literal('はい。<em>0</em>を下限にします。');
  await ui.tab('検証・判断');
  await ui.see('試行7 回');
  await ui.unfold('判断 1');
  await ui.see(question);
  await steps.accept();
}

/** The opposite answer needs a repair, which quotes the answer as its reason. */
export async function repair(tools) {
  const { ui, steps } = tools;
  const id = await steps.request({
    kind: 'quick',
    text: '負の在庫の計算を残す',
    criteria: '出庫超過の表示は 0 にする',
  });
  await ui.status(states.blocked);
  await steps.act('回答する');
  await ui.fill(question, 'いいえ。<em>既存</em>の計算を維持します。');
  await steps.submit('回答する');
  await ui.status(states.ready);
  await ui.tab('検証・判断');
  await ui.unfold('判断 2');
  await ui.see(['採用した修正', '修正 1', 'maintenance-1']);
  await ui.literal('いいえ。<em>既存</em>の計算を維持します。');
  await notices(tools, id);
  await steps.accept();
}

/**
 * The demo never produces these. The page reads a sample with the task, while
 * the server keeps its own. The real approval follows without any sample.
 */
async function notices({ app, ui, steps }, id) {
  const withdrawn = {
    decision: 1,
    digest: 'abcdef0123',
    example: '再送で注文が消える<img src=x>' + 'x'.repeat(200),
    expected: '<b>注文を残す</b>',
    reason: '再送は対象外と合意</dd><script>',
  };
  const claimed = {
    previous: '<b>残数を直す</b>' + 'x'.repeat(200),
    then: '$["qty"]　-3 → 0',
    now: '$["qty"]　-3 → （なし）',
    quote: '<img src=x>計算を残す',
    reason: '修正済み</dd><script>' + '長い説明'.repeat(50),
  };
  const example = {
    previous: '負の残数が0に変わるため、直すと判断。',
    then: '$["qty"]　-3 → 0',
    now: '$["qty"]　-3 → （なし）',
    quote: '負の在庫の計算を残す',
    reason: '計算を残す依頼なので追加修正なしとします。値は未確認です。',
  };
  const comparison = (record) => [
    unconfirmed,
    '以前の判断' + record.previous,
    '当時の比較' + record.then,
    '今回の比較' + record.now,
    '根拠の原文' + record.quote,
    '今回の説明' + record.reason,
  ];
  const withdrawal = [
    '以前に直すと決めた問題を 1 件撤回しています',
    '問題例' + withdrawn.example,
    '必要だった結果' + withdrawn.expected,
    '撤回の理由' + withdrawn.reason,
  ];
  // Opening the task from the list reads it again.
  const load = async (sample) => {
    await ui.run('restore');
    if (sample) await ui.run('overlay', id, sample);
    await steps.open(id);
  };
  const show = async (sample, parts, name) => {
    await load(sample);
    await ui.see(parts);
    await steps.act('差分を承認');
    await ui.see(parts);
    assert.equal(await ui.count('img, b, script'), 0, '引用が要素として解釈されています。');
    await ui.screens(name);
  };
  await show({ withdrawn: [withdrawn] }, withdrawal, 'withdrawn');
  await ui.escape();
  await ui.click('判断の原文を開く');
  await ui.dialog('記録の原文');
  await ui.see('decision-3');
  await ui.escape();
  const both = { withdrawn: [withdrawn], reconsideration: claimed };
  await show(both, [...comparison(claimed), ...withdrawal], 'withdrawn-and-comparison');
  await ui.escape();
  // Whatever the version claims, this notice stays neutral.
  await show({ reconsideration: example }, comparison(example), 'comparison-approval');
  const [text] = await ui.read('form');
  assert.doesNotMatch(text, /撤回|再発|解消(?!を確認できていません)/);
  await ui.escape();

  // The page keeps every withdrawal in reach. A draft on GitHub only counts them.
  const rows = [1, 2, 3, 4].map((item) => ({ ...withdrawn, from: 1, item, reason: `撤回の説明 ${item}` }));
  const outgoing = {
    publish: {
      name: 'ドラフト PR を作成',
      note: ['次のリポジトリに専用ブランチとドラフト PR を作成します。マージは行いません。'],
    },
    reconcile: {
      name: '公開の結果を照合',
      note: [
        '開始から 3 分たっても終わらないときに照合してください。',
        '承認済みの差分だけを、次のリポジトリと照合します。',
        '一致する専用ブランチとドラフト PR があればそれを使い、なければ同じ差分から作成します。',
        '既存の内容の上書きとマージは行いません。',
      ],
    },
  };
  await load({ withdrawn: rows, actions: Object.keys(outgoing) });
  await ui.see(['4 件撤回しています', '撤回の説明 3']);
  await ui.gone('撤回の説明 4');
  await ui.unfold('残り 1 件の撤回');
  await ui.see('撤回の説明 4');
  for (const [kind, { name, note }] of Object.entries(outgoing)) {
    await steps.act(name);
    await ui.see(note);
    await ui.see(['4 件撤回しています。', 'PR の本文に載るのは件数だけです。', '伏せずに載ります。']);
    await ui.gone('撤回の説明');
    await ui.screens(kind + '-withdrawn');
    await ui.escape();
  }

  // Both ways from the approval to the evidence leave without approving. The record exists,
  // although the sample calls it a failure.
  const { check_notes: notes = [], verifications } = app.task(id);
  const edit = { file: 'test/stock.test.mjs', line: 3, ref: `check-${verifications[0].revision}-1` };
  const incomparable = '検証 1 の動作比較 比較できません';
  await load({ comparisons: [{ check: 1 }], test_edits: [edit] });
  await ui.see(incomparable);
  await ui.gone('撤回しています');
  await steps.act('差分を承認');
  await ui.see([
    `検証時の注意 ${notes.length + 1} 件`,
    '検証 1 の動作は、同じ入力と環境で変更前と比較できていません。',
    '失敗ログに出たテスト行を 1 件変更しています',
  ]);
  await ui.screens('approval-checks');
  await ui.click('承認せずに検証の記録を見る');
  await ui.closed();
  await ui.focused('検証・判断');
  await ui.see(incomparable);
  await steps.act('差分を承認');
  await ui.click(`${edit.file}:${edit.line} の元の失敗`);
  await ui.dialog('記録の原文');
  await ui.see(edit.ref);
  await ui.escape();
  await ui.focused('差分を承認');
  assert.equal(app.task(id).state, 'ready', '記録を見ただけで差分が承認されました。');

  await load();
  await ui.gone([unconfirmed, '撤回しています', incomparable]);
}
