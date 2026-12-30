// Finding a task again among many, also on a narrow page.
import assert from 'node:assert/strict';

const waiting = ['proposal', 'blocked', 'ready', 'paused'];

export async function list({ app, ui }) {
  const tasks = app.tasks();
  const rows = (count) =>
    ui.until(`一覧が ${count} 件になりません。`, async () => {
      const now = await ui.count('.task-row');
      return now === count ? '' : `${now} 件`;
    });
  await rows(tasks.length);
  await ui.click('再読み込み');
  await ui.key('/');
  await ui.focused('依頼を検索');
  await ui.fill('依頼を検索', '該当しない語');
  await ui.see('該当する依頼がありません。');
  await ui.screen('list-empty');
  await ui.click('絞り込みを解除');
  await rows(tasks.length);

  await ui.choose('作成者で絞り込む', 'mine');
  await rows(tasks.length);
  const creators = await ui.read('.task-row');
  assert(creators.every((row) => row.includes(app.creator.name + '（自分）')));
  await ui.click('要確認');
  await rows(tasks.filter(({ state }) => waiting.includes(state)).length);

  // Only one of the list and the task fits.
  await ui.resize('narrow');
  await ui.click('依頼の一覧');
  await ui.focused('依頼を選択');
  await ui.screen('list-narrow');
  const [{ id, input }] = tasks.filter(({ state }) => waiting.includes(state));
  await ui.clickOn(`[data-task="${id}"]`);
  await ui.heading(input.title);
  await ui.see('依頼の一覧');
  await ui.resize('wide');
  await ui.click('すべて');
  await ui.choose('作成者で絞り込む', 'all');
  await rows(tasks.length);
}
