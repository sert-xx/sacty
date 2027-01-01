// What a project uses, and editing its rules in Git. The settings file belongs to the operator.
import assert from 'node:assert/strict';
import { openProjects } from './tasks.mjs';

const text = '検証用の売上記録です。';

export async function contexts({ app, ui }) {
  await openProjects(ui);
  // Where a request reads, sends and writes comes first, and asks for no other credential.
  await ui.see([
    'サービス側のローカル Git',
    'AI には送りません。デモ応答だけを返します。',
    '変更の PR は作りません。承認した変更は、パッチで受け取ります。',
  ]);
  await ui.absent('field', '管理トークン');
  await ui.screens('projects');
  await ui.click('現在の規約');
  await ui.see('工程ごとの内容');
  await ui.absent('field', '管理トークン');
  await ui.screens('contexts');
  await ui.click('Git の規約を編集');
  await ui.see('編集する規約を開く');
  const { options } = await ui.field('規約');
  assert.deepEqual(options, ['manual', 'study']);
  assert.equal(await ui.count('textarea'), 0, '設定ファイルを編集する欄は廃止しました。');

  await ui.fill('管理トークン', 'short');
  await ui.click('規約を開く');
  await ui.see('管理トークンを 24 文字以上で入力してください。');
  await ui.fill('管理トークン', app.adminToken);
  await ui.choose('規約', 'manual');
  await ui.click('規約を開く');
  await ui.holds('ファイル', 'README.md');
  await ui.absent('field', '管理トークン');
  assert.deepEqual(await ui.run('traces', app.adminToken), []);

  await ui.fill('本文', text);
  await ui.key('Escape');
  await ui.see('保存していない規約の変更があります。');
  await ui.focused('編集を続ける');
  await ui.click('編集を続ける');
  await ui.focused('本文');
  await ui.holds('本文', text);
  // Reading the rules in force in between costs neither the text nor the access.
  await ui.click('現在の規約');
  await ui.absent('field', '本文');
  await ui.click('Git の規約を編集');
  await ui.holds('本文', text);
  await ui.absent('field', '管理トークン');
  await ui.screens('context-edit');
  await ui.click('差分を確認');
  await ui.see(text, '[aria-label="変更の差分"]');
  await ui.screens('context-diff');
  await ui.click('Git にコミット');
  await ui.see('Git に保存しました');
  assert.equal(app.git('-C', app.guides, 'show', 'feat/issue-1-demo:README.md'), text);
  await ui.escape();
}
