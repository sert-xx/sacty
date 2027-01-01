// From the bundled demo to a patch, and again after a condition has changed.
import assert from 'node:assert/strict';
import { form, states } from './tasks.mjs';

const title = '在庫を超える出庫で残数が負になる';
const criterion = '在庫が2個で5個を出庫したとき、残数として0を表示する';

function checkFloor(remaining) {
  assert.deepEqual([remaining(2, 5), remaining(5, 5), remaining(9, 4)], [0, 0, 5]);
}

export async function delivery(tools) {
  const { app, ui, steps } = tools;
  await ui.click('在庫表示のデモを試す');
  await ui.holds('種類を指定', 'quick');
  // What is read, where it goes and what arrives is told before anything is sent.
  await ui.see([
    'サービス側のローカル Git のソース（src、test）',
    '在庫表示のサンプルだけを対象にします。',
    '検証に合格した変更。',
  ]);
  await ui.unfold('実行の設定・変更範囲');
  await ui.see([
    '送信対象は src、test です。',
    'ファイル数や行数だけで変更を止めません。',
    '受け入れ条件・委任範囲・既存の動作を別々に観測し',
  ]);
  await ui.unfold('選択した規約を確認');
  await ui.see(['現在の規約', '規約 3']);
  await ui.screens('request');
  const id = await steps.send(title);
  await ui.status(states.ready);
  await ui.see(['作成者 ' + app.creator.name, '検証とデモの総合判断', '見送り 1 件', '合格']);
  // What to decide comes with where each choice leads.
  await ui.see(['この差分を承認するかを決めてください', '選んだ後に進む先']);
  assert.deepEqual((await app.detail(id)).task.created_by, app.creator);
  await ui.screens('ready');
  assert.equal((await steps.stages()).length, 5);

  await trial(tools);
  await evidence(tools);
  checkFloor(await steps.savePatch('patch-demo'));
  await steps.accept();
  await ui.absent('button', 'ドラフト PR を作成', '#footer');
  await amend(tools, id);
  return id;
}

/**
 * The trial can be read and handed over, but its code is never applied. Its
 * name starts with the outcome, so that a person knows it before opening it.
 */
async function trial({ ui, steps }) {
  const outcome = '検証・レビュー済み';
  await ui.click(`試作 ${outcome} ${title}`);
  await ui.dialog('参照した成果');
  await ui.see([`試作結果 · ${outcome}`, '実装担当の最終報告', '次の依頼にコードは適用しません。']);
  await ui.screens('trial');
  await ui.escape();
  await ui.tab('関連情報');
  await steps.derive('この試作から依頼');
  await ui.see(['参照する成果', '@1', title], form);
  assert((await ui.field('プロジェクト', form)).disabled, '参照元と別のプロジェクトを選べます。');
  await steps.leave(title);
}

async function evidence({ ui }) {
  await ui.tab('変更差分');
  await ui.see('1 ファイルの変更');
  await ui.see('Math.max', '[data-line=add]');
  await ui.screens('diff');
  await ui.key('ArrowRight');
  await ui.focused('検証・判断');
  await ui.see(['検証コマンド', 'デモの総合判断', '送信対象src、test']);
  const received = (await ui.read('#pane span')).filter((label) => label === '受領');
  assert.equal(received.length, 3);
  await ui.unfold('見送り');
  await ui.see(['判断の理由', 'maintenance-1']);
  await ui.unfold('成功');
  await ui.see('pass 3', '[aria-label="node --test の出力"]');
  await ui.screens('decision');
}

/** The patch already meets the new condition. It is judged again, not rewritten. */
async function amend({ app, ui, steps }, id) {
  await ui.tab('概要');
  await steps.act('条件を変更', '受け入れ条件を変更');
  await ui.holds('訂正後の進め方', 'review');
  await ui.choose('訂正後の進め方', 'needed');
  await ui.choose('変更方法', '1');
  await ui.see(['変更前', '在庫より多く出庫した場合は 0 を返す', '今の承認は取り消されます。']);
  await ui.click('変更して再開');
  await ui.focused('新しい条件');
  assert.equal((await ui.field('新しい条件')).valid, false);
  await ui.fill('新しい条件', criterion);
  await ui.screens('amend');
  await steps.submit('変更して再開');
  await ui.status(states.ready);
  await ui.unfold('条件の変更履歴 · 1 件');
  await ui.see(['変更後', criterion]);
  await ui.screens('amended');
  await steps.accept();

  const task = app.task(id);
  const [first, second] = task.decisions;
  assert.equal(task.runs, 10);
  assert(!task.amend_request, '使わなかった実装の依頼が残っています。');
  assert.equal(task.decisions.length, 2);
  assert.equal(second.candidate_id, first.candidate_id);
  assert.equal(second.conditions_revision, task.amendments[0].revision);
  assert.equal(task.outputs.length, 2);
  checkFloor(await steps.savePatch('patch-amended'));
}
