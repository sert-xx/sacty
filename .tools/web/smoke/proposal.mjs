// A proposal that a person edits, rejects after the fact, and plans again.
import assert from 'node:assert/strict';
import { states } from './tasks.mjs';

const question = '在庫より多く出庫したときは 0 と表示してよいですか？';
const reply = 'はい。<em>0</em>でお願いします。';
const reason = '見逃した条件 <em>0</em> を確認';
const delivery = ['差分を承認', 'パッチを保存'];
const parallel = '独立した方針ごとに分担する';

export async function proposal(tools) {
  const { app, ui, steps } = tools;
  const id = await steps.request({
    kind: 'plan',
    title: '在庫不足のときの表示を決める',
    text: '残数表示の下限を決めてください。<em>見本</em>',
    context: 'shared',
  });
  await ui.status(states.proposal);
  await ui.see([
    'この提案で実装を始めるかを決めてください',
    question,
    '変えること',
    '変えないこと（対象外）',
    '確かめること（受け入れ条件）',
  ]);
  assert.equal((await steps.stages()).length, 6);
  await ui.absent('button', delivery, '#footer');
  await ui.unfold('元の依頼');
  await ui.literal('残数表示の下限を決めてください。<em>見本</em>');
  await ui.screens('proposal');
  await approve(tools);

  await ui.see('在庫と出庫が同数なら 0、未満なら差を表示する。');
  await ui.unfold('承認した要件・設計');
  await ui.see('超過した出庫でも残数の表示を 0 に保つ。');
  await ui.literal('残数に下限を設ける。<em>見本</em>');
  await ui.unfold('確認事項と回答 · 1 件');
  await ui.see(question);
  await ui.literal(reply);
  await ui.tab('履歴');
  await ui.see(['主な出来事', '提案を編集して承認しました']);
  // Whoever acted has a line of their own. The text must not credit the creator.
  await ui.see('操作した人 ' + app.creator.name);
  await ui.gone('依頼者が');
  // The demo asks no provider, so an amount would be made up.
  await ui.see(['担当と費用', 'デモのため、費用の計算は対象外です。']);
  await ui.gone(['標準 API 相当額', 'CLI 報告額']);
  await ui.screens('history');
  await records(tools, id);

  const remaining = await steps.savePatch('patch-proposal');
  assert.deepEqual([remaining(2, 5), remaining(9, 4)], [0, 5]);
  await replan(tools);
}

async function approve({ ui, steps }) {
  await steps.act('提案を承認');
  await ui.click('提案を承認');
  await ui.focused(question);
  assert.equal((await ui.field(question)).valid, false);
  await ui.unfold('承認前に内容を編集');
  await ui.see('/ 800 文字');
  await ui.toggle(parallel);
  await ui.see('編集して承認');
  await ui.toggle(parallel);
  await ui.gone('編集して承認');
  await ui.fill(question, reply);
  const goal = '超過した出庫でも残数の表示を 0 に保つ。';
  await ui.fill('目的', goal);
  const criteria = ['在庫を超える出庫では 0 と表示する。', '在庫と出庫が同数なら 0、未満なら差を表示する。'];
  await ui.fill('受け入れ条件', criteria.join('\n'));
  const approach = '残数に下限を設ける。<em>見本</em>';
  await ui.fill('変更方針', approach);
  await switchLanguage(ui, [goal, criteria.join('\n'), approach]);
  await ui.screens('proposal-edit');
  await steps.submit('編集して承認');
  await ui.status(states.ready);
}

/** Closing the dialog loses the edits, so it has to stay open with all of them, in English and back in Japanese. */
async function switchLanguage(ui, edits) {
  const turns = [
    ['表示言語', 'en', 'Approve plan', ['Goal', 'Acceptance criteria', 'Approach']],
    ['Display language', 'ja', '提案を承認', ['目的', '受け入れ条件', '変更方針']],
  ];
  for (const [control, language, title, labels] of turns) {
    await ui.choose(control, language);
    await ui.speaks(language);
    await ui.dialog(title);
    // The question is data, so its field has the same name in both languages.
    await ui.holds(question, reply);
    for (const [index, label] of labels.entries()) await ui.holds(label, edits[index]);
  }
}

/** The original records can be found, and rejecting a judgment stops the delivery. */
async function records({ ui, steps }, id) {
  const find = async (query, ref) => {
    await ui.fill('この依頼の記録', query);
    await ui.click('検索');
    await ui.click(ref);
    await ui.see('検索結果に戻る');
  };
  await ui.click('関連情報で原文を検索');
  await find('<em>0</em>', 'answer-');
  await ui.literal(reply);
  await find('decision-1', 'decision-1');
  await ui.click('当時の差分を確認');
  await ui.see('stock.mjs', '[aria-label="当時の差分"]');
  await ui.screens('record');

  await ui.unfold('この記録に追記');
  await ui.holds('操作', 'reject');
  await ui.fill('理由', reason);
  await ui.click('追記を保存');
  await ui.status(states.stopped);
  await ui.literal(reason);
  await ui.absent('button', delivery, '#footer');
  await ui.screens('delivery-stopped');

  // The list asks for a person too, and the task says why before anything else.
  await steps.back();
  await ui.see(
    ['この版の引き継ぎを停止しています', '停止した版を確認する'],
    `[data-group=attention] [data-task="${id}"]`,
  );
  await steps.open(id);
  await ui.see(['納品を止めています', '承認と公開はできません。']);
  await ui.absent('button', delivery, '#footer');
  await steps.act('修正を依頼');
  await ui.see(['判断 1 を不採用にした理由', 'この理由は担当に渡りません。']);
  await ui.literal(reason);
  await ui.escape();

  // Taking the rejection back does not resume the delivery by itself.
  await ui.tab('関連情報');
  await find('decision-1', 'decision-1');
  await ui.literal(reason);
  await ui.unfold('この記録に追記');
  await ui.holds('操作', 'clear');
  await ui.fill('理由', '別の版に対する指摘と確認');
  await ui.click('追記を保存');
  await ui.see('別の版に対する指摘と確認');
  await ui.status(states.stopped);
  await ui.absent('button', delivery, '#footer');
  await ui.click('引き継ぎを再開');
  await ui.dialog('引き継ぎを再開');
  await steps.submit('引き継ぎを再開');
  await ui.status(states.ready);
}

async function replan({ ui, steps }) {
  await steps.act('進め方を変更');
  await ui.fill('見直したい理由、先に進めたい作業', '計算だけに絞って一人で確認してください');
  await steps.submit('進め方を変更');
  await ui.status(states.blocked);
  await ui.tab('概要');
  await ui.see(['前回と同じ差分です。追加の自動修正は行いません。', '未採用の実装報告「']);
  await ui.absent('button', delivery, '#footer');
  await ui.unfold('分担の見直し');
  await ui.see('下限と既存の計算を同じ箇所で確認します。');
  await ui.screens('replan');
}
