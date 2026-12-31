// Connecting, who the page and the server take a person for, and first mistakes.
import assert from 'node:assert/strict';

export async function connect({ app, ui }) {
  await ui.visit(app.origin + '/');
  await ui.until('接続の欄が出ません。', async () => ((await ui.count('#connect')) ? '' : '読み込み中'));
  // Until a person chooses, the browser decides. The scenarios read the page in Japanese.
  await ui.speaks('browser');
  await ui.language('ja');
  await ui.visit(app.origin + '/');
  await ui.speaks('ja');
  await ui.see('Sacty に接続');
  await ui.focused('接続トークン');
  await ui.screens('connect');
  await ui.fill('接続トークン', 'incorrect');
  await ui.click('接続する');
  await ui.see('起動時に表示された URL から接続してください');
  assert.deepEqual(await ui.run('traces', 'incorrect'), []);

  await ui.visit(app.origin + '/#key=' + app.token);
  // Without a task there is nothing to choose from, so the page starts with a request.
  await ui.heading('新しい依頼');
  assert.deepEqual(await ui.run('traces', app.token), ['sessionStorage']);
  await ui.screens('start');

  await ui.click('操作ヒント');
  await ui.dialog('Sacty の使い方');
  await ui.screens('help');
  await ui.escape();
  await ui.focused('操作ヒント');
  await ui.click(app.creator.name);
  await ui.dialog('接続');
  await ui.see(`${app.creator.name} として接続しています。`);
  await ui.screens('account');
  await ui.escape();
}

/** Requested outside the page. Nobody can choose who they are, or edit the settings. */
export async function boundaries({ app }) {
  const me = await app.send('/api/me');
  assert.deepEqual(await me.json(), app.creator);
  for (const name of ['X-Sacty-Subject', 'X-Sacty-Name', 'X-Sacty-Proxy-Token']) {
    const reply = await app.send('/api/me', { headers: { [name]: 'someone-else' } });
    assert.equal(reply.status, 403, `${name} を受け付けています。`);
  }
  const forged = { project: 'stock', mode: 'ask', title: '作成者の指定', created_by: { id: 'someone-else' } };
  const refused = await app.send('/api/tasks', { method: 'POST', body: JSON.stringify(forged) });
  assert.equal(refused.status, 400);

  for (const [method, path] of [
    ['GET', 'settings'],
    ['POST', 'settings'],
    ['GET', 'history'],
    ['POST', 'registration'],
  ]) {
    const reply = await app.send('/api/admin/' + path, {
      method,
      headers: { 'X-Kouba-Admin': app.adminToken },
      body: method === 'POST' ? JSON.stringify({ revision: 0 }) : undefined,
    });
    assert.equal(reply.status, 404, `廃止した ${path} が残っています。`);
  }
  assert.equal(app.tasks().length, 0);
}

export async function mistakes({ app, ui, steps }) {
  // With several projects, none is chosen for a person.
  await ui.click('依頼する');
  await ui.see('依頼するプロジェクトを選んでください。');
  await ui.focused('プロジェクト');
  await steps.compose({ project: 'stock' });
  await ui.click('依頼する');
  await ui.see('依頼の内容を入力してください。');
  await ui.focused('何を実現したいですか');
  await steps.compose({ kind: 'quick', text: '残数の下限を決めて' });
  await ui.click('依頼する');
  await ui.see('直接実装には受け入れ条件が 1 件以上必要です。');
  await ui.focused('受け入れ条件');
  await ui.screens('request-mistake');
  assert.equal(app.tasks().length, 0);
  // Written text must not be replaced by the demo.
  await ui.absent('button', '在庫表示のデモを試す');
  await ui.fill('何を実現したいですか', '');
}
