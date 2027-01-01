// A correction whose reply is lost, one that another client overtakes, and the
// new approval that each version needs.
import assert from 'node:assert/strict';
import { states } from './tasks.mjs';

const label = '変更してほしいこと';
const question = '元の在庫が負の場合も、表示は 0 を下限にしますか？';
const direction = 'いいえ。負の在庫は元の計算を残してください。';
const draft = '通常の出庫も確認してください。<b>下書き</b>';
const limit = '修正先をファイル単位で絞る';
const file = 'src/stock.mjs';
const choose = '変更してよいファイルを選んでください。';
const moved = '確認中にタスクが更新されました。この内容のままでは送信できません。';
const unsure = '送信を確認できません。';
const unsent = '送信を確認できなかった入力が残っています';

export async function correction(tools, { other }) {
  const { app, ui, steps } = tools;
  const id = await steps.request({
    kind: 'quick',
    text: '負の在庫を修正で決める',
    criteria: '出庫超過の表示は 0 にする',
  });
  await ui.status(states.blocked);
  await loseReply(tools, id);
  await overtake(tools, id, other);

  // The input that may not have arrived is shown before the approval, which does not send it either.
  await steps.act('差分を承認');
  await ui.see(['から変わったファイル 1 件', unsent, '承認しても、この入力は送られません。']);
  await ui.literal(draft);
  await ui.screens('approval-unsent');
  await steps.submit('差分を承認');
  await ui.status(states.approved);
  assert.equal(await app.revisions(id), 1);
  await repeat(tools, id);
  const remaining = await steps.savePatch('patch-corrected');
  assert.deepEqual([remaining(2, 5), remaining(9, 4), remaining(-1, 0)], [0, 5, -1]);
}

/** The server has stored the direction. Sending it again must not run it twice. */
async function loseReply({ app, ui, steps }, id) {
  await steps.act('修正を依頼');
  await ui.see(['確認中の質問', question, 'この質問と下の指示を担当に渡します。']);
  await ui.fill(label, direction);
  await ui.run('loseReply');
  for (let count = 0; count < 2; count++) {
    await ui.click('修正を依頼');
    await ui.see(unsure);
    await ui.focused('修正を依頼');
  }
  assert.deepEqual(await ui.run('restore'), [200, 409]);
  await ui.holds(label, direction);
  await ui.click('戻る');
  await ui.closed();
  await ui.status(states.ready);
  await ui.see([
    '指摘時の質問' + question,
    direction,
    'これまでの残数計算を保つようにしました。',
    '依頼後に検証を実行しました。',
    'から変わったファイル 1 件',
    '変わったファイル' + file,
    'AI の判断合格',
  ]);
  assert.equal(await app.revisions(id), 1);
  await ui.screens('follow-up');

  // The input waits next to the stored event. Nothing here can send it.
  await steps.act('修正を依頼', '前回の入力を確認');
  await ui.see(['直後の記録と同じ内容なら受領済みです。', '入力時の質問' + question, '直後の記録']);
  await ui.see('前回の入力' + direction);
  assert.equal(await ui.count('form, textarea'), 0);
  await ui.screens('unsent-received');
  await ui.click('破棄する');
  await ui.focused(label);
  await ui.holds(label, '');
  await ui.escape();
}

/** The text waits for a review by hand and never reaches another task. */
async function overtake({ app, ui, steps }, id, other) {
  await steps.act('修正を依頼');
  await ui.fill(label, '通常の出庫も確認してください。');
  await ui.toggle(limit);
  await ui.click('修正を依頼');
  await ui.see(choose);
  await ui.toggle(file);
  const { outputs, revision } = app.task(id);
  const share = (rev, mode) => app.cli('sharing', outputs.at(-1).ref, '-rev', String(rev), '-mode', mode);

  // The page already knows the version of the other client. It says so instead of the earlier error,
  // and neither its button nor the Enter key in the form sends anything.
  const held = share(revision, 'stop');
  await ui.status(states.stopped);
  await ui.see(moved, '[role=dialog] [role=alert]');
  await ui.gone([choose, unsure]);
  assert.equal(await ui.run('locate', 'button', '修正を依頼'), '操作できない状態');
  await ui.focused(file);
  // Only to record how the server answers, if anything is sent.
  await ui.run('holdReads');
  await ui.key('Enter');
  await ui.see(moved, '[role=dialog] [role=alert]');
  assert.deepEqual(await ui.run('restore'), []);
  await ui.gone(unsure);
  await ui.click('戻る');
  await ui.closed();
  await ui.absent('button', ['差分を承認', 'パッチを保存'], '#footer');
  await steps.act('修正を依頼', '書きかけの文章を確認');
  await ui.see(['まだ送信していません。', `r${revision} から r${held.revision} に進みました。`]);
  await ui.click('再利用する');
  await ui.see('書きかけの文章を戻しました');
  await chooseAgain(ui);
  await ui.toggle(file);

  // Now it does not know the next version yet. The server refuses what was sent, and the page
  // cannot tell this from an earlier request that has arrived.
  await ui.run('holdReads');
  const resumed = share(held.revision, 'resume');
  await ui.click('修正を依頼');
  await ui.see(unsure);
  assert.deepEqual(await ui.run('restore'), [409]);
  await ui.fill(label, draft);
  await ui.click('戻る');
  await ui.closed();
  await ui.status(states.ready);

  await steps.open(other);
  await steps.act('修正を依頼');
  await ui.holds(label, '');
  await ui.escape();
  await steps.open(id);
  // Closing the choice decides nothing, so the same input is offered again.
  for (const choice of ['戻る', '再利用する']) {
    await steps.act('修正を依頼', '前回の入力を確認');
    await ui.see(['この画面ではまだ受領を確認できていません。', '入力時の修正先' + file]);
    await ui.see('入力時の版r' + held.revision);
    await ui.literal(draft);
    await ui.click(choice);
    if (choice === '戻る') await ui.closed();
  }
  await ui.see(['前回の入力を戻しました', `今の版（r${resumed.revision}）に合うか確認してください。`]);
  await ui.holds(label, draft);
  await chooseAgain(ui);
  await ui.screens('unsent');
  await ui.click('戻る');
  await ui.closed();
  assert.equal(await app.revisions(id), 1);
}

/** The limit stays, but not the files of another version. Until a person chooses again, nothing is sent. */
async function chooseAgain(ui) {
  await ui.see('前の版での選択は引き継いでいません。選び直してください。');
  assert((await ui.field(limit)).checked && !(await ui.field(file)).checked);
  await ui.click('修正を依頼');
  await ui.see(choose);
}

/** Revising an approved version cancels the approval, even if nothing changes. */
async function repeat({ app, ui, steps }, id) {
  await steps.act('修正を依頼', '前回の入力を確認');
  await ui.click('再利用する');
  await ui.see('今の承認は取り消されます。');
  await chooseAgain(ui);
  assert.equal(await app.revisions(id), 1);
  await ui.toggle(file);
  await steps.submit('修正を依頼');
  await ui.status(states.ready);
  await ui.see([
    '通常の出庫も確認してください。',
    '再検証はせず、依頼前の検証結果を使っています。',
    '時の版と同じ内容です。',
    '実装担当の報告（この版の作成時）',
  ]);
  await ui.screens('follow-up-same');
  const { decisions, revision_paths: paths } = app.task(id);
  assert.deepEqual(paths, [file]);
  assert.equal(decisions.at(-1).candidate_id, decisions.at(-2).candidate_id);

  // The limit stays until a person removes it.
  await steps.act('修正を依頼');
  await ui.holds(label, '');
  assert((await ui.field(limit)).checked && (await ui.field(file)).checked);
  await ui.toggle(limit);
  await ui.absent('field', file);
  await ui.escape();

  // Why nothing changed is open to read, and the input that has arrived is no longer a concern.
  await steps.act('差分を承認');
  await ui.see(['最新の指摘と返答', '今回の返答差分は同じです。', '実装担当の説明「']);
  await ui.gone(unsent);
  await ui.screens('approval-same');
  await steps.submit('差分を承認');
  await ui.status(states.approved);
}
