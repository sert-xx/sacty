// Registered environments, measured examples, and what a project keeps in Git.
import assert from 'node:assert/strict';
import { confirmRun, words as environmentWords, pickEnvironment, sendPicked } from './environment.mjs';
import { states } from './tasks.mjs';

const comparison = '検証 2 の動作比較 3 例中 1 例に変化';
const outgoing = '[aria-label="Git に送る差分"]';
const secret = '個別記号ABC123';
const rule = '残数が負なら <b>0</b> と表示する。';

/** The project permits two environments. A person names the second one, and only that one is used. */
export async function preparation(tools) {
  const { app, ui, steps } = tools;
  await steps.begin();
  await steps.compose({ project: 'warehouse', kind: 'prepare' });
  await ui.see('AI も呼び出しません。');
  await ui.absent('field', '何を実現したいですか');
  const picked = await pickEnvironment(tools, 'warehouse', 'node-trial');
  const id = await sendPicked(tools, '実装前の作業環境を確認', picked);
  // The page already shows the outcome of the checks while their container is being removed.
  await ui.status(states.delivered);
  await ui.see('変更前の検証に失敗あり · node-trial');
  await ui.see([environmentWords.requested, picked.image], '#pane');
  await ui.screens('preparation');
  confirmRun(await app.detail(id), picked);
}

/** The comparison informs a person. It is no judgment and suggests no condition. */
export async function examples({ ui, steps }) {
  const id = await steps.request({
    project: 'warehouse-examples',
    kind: 'quick',
    text: '出庫後の表示を直す',
    criteria: '出庫超過の場合に 0 個と表示する',
    context: 'study',
  });
  await ui.status(states.ready);
  await ui.see('比較表は自動判定に使いません');
  await ui.unfold(comparison);
  await ui.literal('<b>超過</b>');
  assert.deepEqual(await ui.read('#pane th[scope=row]'), ['<b>超過</b>']);
  await steps.act('条件を変更', '受け入れ条件を変更');
  await ui.unfold(comparison);
  assert.deepEqual(await ui.read('th[scope=row]'), ['<b>超過</b>']);
  assert.equal((await ui.field('新しい条件')).value, '');
  await ui.escape();
  await ui.tab('検証・判断');
  await ui.unfold(comparison);
  const cells = ['<b>超過</b>', '-1', '0', '空欄', '空文字', '同じ', '通常', '2', '同じ'];
  assert.deepEqual(await ui.read('#pane tbody :is(th, td)'), cells);
  await ui.screens('examples');
  return id;
}

export async function knowledge(tools, { task }) {
  const { app, ui, steps } = tools;
  await steps.open(task);
  await find(ui, 'decision-1', 'decision-1');
  await ui.unfold('再発防止の知識案を依頼');
  await ui.fill('後日確認したこと', '見落とし <em>例</em>');
  await ui.screens('study');
  await ui.click('知識案を依頼');
  await ui.heading('再発防止の知識案');
  await ui.status(states.delivered);

  await ui.tab('関連情報');
  await ui.click('Git への提案を確認');
  await authenticate(tools, '知識の提案先');
  await ui.fill('知識の名前', 'stock-display');
  await ui.click('差分と適用先を確認');
  await ui.dialog('ドラフト PR の確認');
  await ui.see('+# 在庫の境界', outgoing);
  await ui.gone('見落とし', outgoing);
  await ui.see('study / implement');
  await ui.unfold('知識案の依頼全文');
  await ui.literal('見落とし <em>例</em>');
  await ui.screens('knowledge');
  assert.equal(app.sent('patch'), '', '確認の前に送信しています。');
  await create(tools, 'stock-display');
  await ui.click('出典の原文 · decision-1');
  await ui.see(['別の依頼', '再発防止の知識案を依頼']);
  await ui.absent('button', 'この決定を Git で共有する案を作る');
}

/** Only the wording that a person writes for the project goes to Git. */
export async function decision(tools, { task }) {
  const { app, ui, steps } = tools;
  await steps.open(task);
  await steps.act('条件を変更', '受け入れ条件を変更');
  await ui.choose('変更方法', '1');
  await ui.fill('新しい条件', secret + 'の残数を0で表示する');
  await steps.submit('変更して再開');
  await ui.status(states.ready);
  await find(ui, secret, 'amend-');
  await ui.click('この決定を Git で共有する案を作る');
  await authenticate(tools, 'プロジェクトの決定を提案');
  await ui.see(secret, '[aria-label="決定の原文"]');
  for (const name of ['どの場面で使うか', '決めたこと']) await ui.holds(name, '');
  await ui.fill('知識の名前', 'floor');
  await ui.fill('どの場面で使うか', '在庫の表示');
  await ui.fill('決めたこと', rule);
  const before = app.sent('patch');
  await ui.click('差分と適用先を確認');
  await ui.dialog('ドラフト PR の確認');
  await ui.click('内容を直す');
  await ui.dialog('プロジェクトの決定を提案');
  await ui.focused('プロジェクトの決定を提案');
  await ui.holds('決めたこと', rule);
  await ui.fill('どの場面で使うか', '一覧で在庫を表示するとき');
  await ui.click('差分と適用先を確認');
  await ui.dialog('ドラフト PR の確認');
  // The keyboard goes on from the title to the patch, not to the button that sends it.
  await ui.focused('ドラフト PR の確認');
  await ui.key('Tab');
  await ui.focused('Git に送る差分');
  await ui.see('+# 一覧で在庫を表示するとき', outgoing);
  await ui.gone(secret, outgoing);
  await ui.see('decisions/warehouse-examples/floor.md');
  await ui.literal(rule);
  await ui.screens('project-decision');
  assert.equal(app.sent('patch'), before, '確認の前に送信しています。');
  await create(tools, 'floor');
  const [sent] = JSON.parse(app.sent('patch')).tree;
  assert.equal(sent.path, 'decisions/warehouse-examples/floor.md');
  assert.equal(sent.content, `# 一覧で在庫を表示するとき\n\n${rule}\n`);
  await ui.click('検索結果に戻る');
  await ui.gone('検索結果に戻る');
  await ui.click('決定の原文 · amend-');
  await ui.see(['検索結果に戻る', secret]);

  await ui.unfold('進み方と実行条件');
  await ui.click('固定した規約を見る');
  await ui.dialog('受付時に固定した規約');
  await ui.click('現在の決定と比べる');
  await ui.see('現在の設定で参照できるプロジェクトの決定に差はありません。');
  await ui.screens('pinned-context');
  await ui.escape();
}

async function find(ui, query, ref) {
  await ui.tab('関連情報');
  await ui.fill('この依頼の記録', query);
  await ui.click('検索');
  await ui.click(ref);
}

async function authenticate({ app, ui }, next) {
  await ui.dialog('Git への提案');
  await ui.fill('管理トークン', app.adminToken);
  await ui.click('提案先を選ぶ');
  await ui.dialog(next);
  await ui.focused(next);
  assert.deepEqual(await ui.run('traces', app.adminToken), []);
}

async function create({ app, ui, steps }, name) {
  await ui.click('ドラフト PR を作成');
  await ui.dialog('ドラフト PR を作成しました');
  await ui.focused('ドラフト PR を作成しました');
  const { head, base, draft } = JSON.parse(app.sent('pr'));
  assert.match(head, /^sacty-v2\/context-[0-9a-f]{24}$/);
  assert.deepEqual({ base, draft }, { base: 'main', draft: true });
  assert.equal(JSON.parse(app.sent('refs')).ref, 'refs/heads/' + head);
  await steps.submit('完了');
  await ui.see('提案した PR · ' + name);
}
