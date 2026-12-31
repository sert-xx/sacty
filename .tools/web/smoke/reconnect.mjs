// The controller stops while a person writes, and returns with another token.
// A request from the command line waits for its answer all the while.
import assert from 'node:assert/strict';
import { states } from './tasks.mjs';

const label = '変更してほしいこと';
const question = '元の在庫が負の場合も';

export async function reconnect(tools, { task }) {
  const { app, ui, steps } = tools;
  const waiting = await ask(tools);
  await steps.open(task);
  const { title } = app.task(task).input;
  const count = await app.revisions(task);
  const { length } = app.tasks();
  await steps.begin();
  await steps.compose({ text: '再接続の前に書いた依頼' });
  await steps.leave(title);
  await steps.act('修正を依頼');
  await ui.fill(label, '再接続後に見直すメモ');
  await app.stop();
  await ui.click('修正を依頼');
  await ui.see('送信を確認できません。');
  await ui.holds(label, '再接続後に見直すメモ');
  await ui.click('戻る');
  await ui.closed();
  await ui.see(['時点の内容を表示しています。', '今すぐ再接続']);
  await ui.screens('offline');

  const { origin, token } = app;
  app.token = app.nextToken;
  await app.launch(new URL(origin).host);
  assert.equal(app.origin, origin);
  await ui.see('Sacty v2 に接続');
  await ui.gone(title);
  assert.deepEqual(await ui.run('traces', token), []);
  await ui.fill('接続トークン', 'incorrect');
  await ui.click('接続する');
  await ui.see('起動時に表示された URL から接続してください', '#connect');
  await ui.fill('接続トークン', app.token);
  await ui.click('接続する');
  await steps.arrive(title);
  assert.equal(await ui.task(), task);

  // Another token can be another person. Neither text is sent or offered.
  await steps.act('修正を依頼');
  await ui.holds(label, '');
  await ui.escape();
  await steps.begin();
  await ui.holds('何を実現したいですか', '');
  await ui.gone(['前に書いた内容の続きです。', 'ほかの書きかけ']);
  await steps.leave(title);
  assert.equal(await app.revisions(task), count);
  assert.equal(app.tasks().length, length);
  await finish(tools, waiting);

  await ui.click(app.creator.name);
  await ui.dialog('接続');
  await ui.click('ログアウト');
  await ui.see(['Sacty v2 に接続', 'ログアウトしました。']);
  await ui.gone(title);
  assert.equal(await ui.task(), '');
  assert.deepEqual(await ui.run('traces', app.token), []);
  await ui.screens('logout');
}

/** The list finds a request of another client without a reload, and names its creator. */
async function ask({ app, ui, steps }) {
  const { id } = app.cli(
    'create',
    ...['-project', 'stock', '-mode', 'quick'],
    ...['-title', '負の在庫の扱いを端末から確認'],
    ...['-criterion', '出庫超過の表示は 0 にする'],
  );
  await steps.open(id);
  await ui.see('作成者 ' + app.creator.name);
  await ui.status(states.blocked);
  await ui.see(question);
  return id;
}

/** Answered and approved in the page after the restart. The command line reads the result. */
async function finish({ app, ui, steps }, id) {
  await steps.open(id);
  await steps.act('回答する');
  await ui.fill(question, 'はい。0 を下限にします。');
  await steps.submit('回答する');
  await steps.accept();
  const { state, decisions } = app.task(id);
  assert.equal(state, 'approved');
  assert.deepEqual(
    decisions.map(({ judgment }) => judgment.verdict),
    ['unsure', 'pass'],
  );
}
