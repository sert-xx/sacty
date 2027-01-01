// Finding a task among many, looking at it and coming back to the same place.
import assert from 'node:assert/strict';
import { form } from './tasks.mjs';

/** The headings of the list, in the order of the page. */
export const groups = { attention: '確認待ち', active: '進行中', result: '届いた成果', closed: '終了' };
/** What a narrow page opens on request, by the name of the button. */
export const folds = { conditions: '条件（作成者と並び順）', operations: 'ほかの操作' };
const project = 'warehouse-examples';
const label = '何を実現したいですか';
const continued = '前に書いた内容の続きです。';

export async function list(tools, { ready }) {
  const { app, ui, steps } = tools;
  if (await ui.task()) await steps.back();
  const tasks = await read(app);
  const of = (group) => tasks.filter(({ standing }) => standing.group === group);
  const everything = Object.keys(groups).flatMap(of);
  assert.equal(everything.length, tasks.length, '知らない区分の依頼があります。');

  await listed(ui, everything);
  for (const [group, name] of Object.entries(groups)) {
    const place = `[data-group=${group}]`;
    await listed(ui, of(group), place);
    if (of(group).length) await ui.see(name, place);
  }
  await ui.see(`すべての依頼 ${tasks.length} 件を読み込みました。`);
  await ui.screens('list');
  await ui.click('再読み込み');
  await search(ui, everything);
  const oldest = (group) => of(group).toSorted((a, b) => a.updated - b.updated);
  const reversed = Object.keys(groups).flatMap(oldest);
  await ui.choose('並び順', 'oldest');
  await listed(ui, reversed);
  await ui.choose('並び順', 'newest');

  await ui.choose('作成者で絞り込む', 'mine');
  await listed(ui, everything);
  const creators = await ui.read('.task-row');
  assert(creators.every((row) => row.includes(app.creator.name + '（自分）')));
  await ui.choose('表示するプロジェクト', project);
  const own = everything.filter((task) => task.project === project);
  await listed(ui, own);
  // A request that starts here is meant for the project on the screen.
  await steps.begin();
  assert.equal((await ui.field('プロジェクト', form)).value, project);
  await steps.leave();
  await ui.choose('表示するプロジェクト', '');

  await ui.resize('compact');
  await ui.screen('list-compact');
  await conditions(tools, everything, reversed);
  await ui.click(groups.attention, '#filters');
  await visit(tools, of('attention'));
  await write(tools, of('attention'), ready);
  await ui.resize('wide');
  await ui.click('すべて', '#filters');
  await ui.choose('作成者で絞り込む', 'all');
  await listed(ui, everything);

  const versions = (rows) => rows.map(({ id, revision }) => [id, revision]);
  assert.deepEqual(versions(await read(app)), versions(tasks), '見ただけで依頼が変わりました。');
}

async function read(app) {
  const reply = await app.send('/api/tasks');
  assert.equal(reply.status, 200);
  return reply.json();
}

/** Waits for exactly these rows in this order. A group without a task has no place on the page. */
async function listed(ui, expected, place = '#task-list') {
  const titles = expected.map(({ title }) => title.replace(/\s+/g, ' ').trim());
  await ui.until('一覧の内容が違います。', async () => {
    const rows = await ui.read('.task-row', place);
    if (rows.length !== titles.length) return `${titles.length} 件ではなく ${rows.length} 件`;
    const wrong = titles.findIndex((title, index) => !rows[index].startsWith(title));
    return wrong < 0 ? '' : `${wrong + 1} 件目 ${rows[wrong]}`;
  });
}

async function search(ui, everything) {
  await ui.key('/');
  await ui.focused('依頼を検索');
  await ui.fill('依頼を検索', '該当しない語');
  await ui.see('条件に合う依頼がありません。');
  await ui.screen('list-empty');
  await ui.click('絞り込みを解除');
  await listed(ui, everything);
}

/** The conditions are folded, but one that is in force stays in sight. It is the same one before and after. */
async function conditions({ app, ui }, everything, reversed) {
  const fields = ['作成者で絞り込む', '並び順'];
  const mine = `作成者 自分（${app.creator.name}）`;
  await ui.absent('field', fields);
  await ui.see(mine + 'で表示中');
  await ui.click(folds.conditions);
  await ui.choose('並び順', 'oldest');
  await listed(ui, reversed);
  await ui.see(mine + '、古い順で表示中');
  await ui.screen('conditions-compact');
  await ui.click('条件を解除');
  await ui.focused(folds.conditions);
  await ui.gone('で表示中');
  await listed(ui, everything);
  await ui.choose('作成者で絞り込む', 'mine');
  await ui.click(folds.conditions);
  await ui.absent('field', fields);
  await ui.see(mine + 'で表示中');
}

/** The filters, the place and the focus are the same after a look at a task. */
async function visit({ ui, steps }, waiting) {
  const [first, last] = [waiting[0], waiting.at(-1)];
  const row = `[data-task="${last.id}"]`;
  await listed(ui, waiting);
  await ui.run('reveal', 'css', row);
  const before = await ui.run('top', 'css', row);
  await ui.clickOn(row);
  await steps.arrive(last.title);
  await ui.screen('task-compact');
  await steps.back();
  await listed(ui, waiting);
  await ui.focused(last.title);
  await ui.until('一覧の元の位置に戻りません。', async () => {
    const now = await ui.run('top', 'css', row);
    return now !== null && Math.abs(now - before) <= 2 ? '' : `${before} ではなく ${now}`;
  });

  // After the last one that waits comes the first. A single one leads nowhere.
  await ui.clickOn(row);
  await steps.arrive(last.title);
  if (waiting.length > 1) {
    await ui.click('次の確認へ');
    await steps.arrive(first.title);
    assert.equal(await ui.task(), first.id);
  } else await ui.absent('button', '次の確認へ');
  await steps.back();
  await ui.focused(first.title);
}

/** What was written waits in the form while a person looks something up. */
async function write({ ui, steps }, waiting, ready) {
  const text = '棚卸しの手順を相談したい';
  const task = waiting.find(({ id }) => id === ready);
  assert.equal(task?.state, 'ready', '差分の承認を待つ依頼がありません。');
  await steps.begin();
  await steps.compose({ project: 'stock', text });
  await ui.screen('request-compact');
  await steps.leave();
  await listed(ui, waiting);
  await steps.open(ready);
  await operations(ui);
  await steps.begin();
  await ui.see(continued);
  await ui.holds('プロジェクト', 'stock');
  await ui.holds(label, text);
  await ui.fill(label, '', form);
  await steps.leave(task.title);
  // Without any text there is nothing to continue, so the project is open again too.
  await steps.begin();
  await ui.holds('プロジェクト', '');
  await ui.holds(label, '');
  await ui.gone(continued);
  await steps.leave(task.title);
  await steps.back();
}

/** The decision stays in reach, whether the operations that are rarely needed are folded or not. */
async function operations(ui) {
  const place = '#footer';
  const decision = ['差分を承認', '修正を依頼'];
  const rest = ['条件を変更', '取り消す', 'パッチを保存'];
  await ui.reachable(decision, place);
  await ui.absent('button', rest, place);
  await ui.click(folds.operations, place);
  await ui.reachable([...decision, ...rest], place);
  await ui.screen('operations-compact');
  await ui.click(folds.operations, place);
  await ui.absent('button', rest, place);
  await ui.reachable(decision, place);
}
