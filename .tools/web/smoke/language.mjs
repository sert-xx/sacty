// The page in English: before and after connecting, while a person writes, and on to the results.
// User content stays Japanese. Server diagnostics follow the selected language.
import assert from 'node:assert/strict';
import { form, states } from './tasks.mjs';

/** The words that this scenario relies on, as the page pairs them. */
export const words = {
  title: ['Sacty に接続', 'Connect to Sacty'],
  token: ['接続トークン', 'Connection token'],
  connect: ['接続する', 'Connect'],
  signedOut: ['ログアウトしました。', 'You have signed out.'],
  help: ['操作ヒント', 'Help'],
  guide: ['Sacty の使い方', 'How to use Sacty'],
  tasks: ['依頼の一覧', 'Tasks'],
  begin: ['新しい依頼', 'New task'],
  submit: ['依頼する', 'Submit task'],
  findings: ['調査結果', 'Research findings'],
  delivered: [states.delivered, 'The result has been saved'],
  approved: [states.approved, 'Changes approved'],
  diff: ['変更差分', 'Diff'],
  decisions: ['検証・判断', 'Checks and decisions'],
};
const pick = (index) => Object.fromEntries(Object.entries(words).map(([key, pair]) => [key, pair[index]]));
const [ja, en] = [pick(0), pick(1)];
const text = '在庫が足りないときの残数の扱いを調べて';

/** Begins on the page that a person sees after signing out. */
export async function language(tools, { task }) {
  const { app, ui, steps } = tools;
  const before = versions(app);
  await enter(tools);
  await browse(tools);
  const id = await write(tools);
  await result(tools, id);
  await review(tools, task);

  await ui.language('browser');
  await ui.reload(`${app.origin}/?task=${task}`);
  await ui.speaks('browser');
  await steps.arrive(app.task(task).input.title);
  await ui.language('ja');
  await steps.back();
  const others = versions(app).filter(([known]) => known !== id);
  assert.deepEqual(others, before, '言語を変えただけで依頼が変わりました。');
}

const versions = (app) => app.tasks().map(({ id, revision }) => [id, revision]);

/** What is typed and why the connection ended both outlast the change. The choice outlasts a reload. */
async function enter({ app, ui }) {
  await ui.see([ja.title, ja.signedOut]);
  await ui.fill(ja.token, 'incorrect');
  await ui.language('en');
  await ui.see([en.title, en.signedOut]);
  await ui.translated();
  await ui.screens('english-connect');
  assert.equal((await ui.field(en.token)).empty, false, '入力中のトークンが消えました。');
  await ui.click(en.connect);
  await ui.see('Connect using the URL shown when Sacty started.', '#connect');
  await ui.translated();
  await ui.language('ja');
  await ui.see('起動時に表示された URL から接続してください', '#connect');
  await ui.language('en');
  await ui.translated();

  await ui.reload(app.origin + '/');
  await ui.speaks('en');
  await ui.fill(en.token, app.token);
  await ui.click(en.connect);
  await ui.heading(en.tasks);
  assert.deepEqual(await ui.run('traces', app.token), ['sessionStorage']);
}

const titles = (app) => app.tasks().map(({ input }) => input.title);
/** The titles and the names of people are data. */
const quoted = (app) => [app.creator.name, ...titles(app)];

async function browse({ app, ui }) {
  await ui.translated(quoted(app));
  await ui.screens('english-list');
  await ui.click(en.help);
  await ui.dialog(en.guide);
  await ui.translated();
  await ui.escape();
}

/** Changes the language twice in the middle of a request, on the narrowest page. Only the button sends it. */
async function write({ app, ui, steps }) {
  const label = async (name) => {
    const found = await ui.run('called', `[name=${name}]`, form);
    assert(found, `${name} の欄を 1 つに決められません。`);
    return found;
  };
  await ui.resize('compact');
  await ui.screen('english-list-compact');
  await ui.run('watchWrites');
  await ui.click(en.begin);
  await ui.heading(en.begin);
  await ui.choose(await label('project'), 'stock', form);
  await ui.fill(await label('request'), text, form);
  await ui.translated([...quoted(app), text]);
  await ui.screen('english-request-compact');

  await ui.language('ja');
  await ui.heading(ja.begin);
  await ui.holds('プロジェクト', 'stock');
  await ui.holds('何を実現したいですか', text);
  await ui.language('en');
  await ui.heading(en.begin);
  await ui.holds(await label('project'), 'stock');
  await ui.holds(await label('request'), text);
  assert.deepEqual(await ui.run('traces', text), []);

  await ui.click(en.submit, form);
  await steps.arrive(text);
  const sent = await ui.run('restore');
  assert.deepEqual(
    sent.map(({ path }) => path),
    ['/api/tasks'],
  );
  // The values are the same as from the Japanese page.
  const { project, mode, title, request } = sent[0].body;
  assert.deepEqual([project, mode, title, request], ['stock', 'ask', text, text]);
  await ui.resize('wide');
  return ui.task();
}

const strings = (value) =>
  typeof value === 'string' ? [value] : Object.values(value ?? {}).flatMap((item) => strings(item));

/** The same result stays open through a reload and in both languages. */
async function result({ app, ui, steps }, id) {
  await ui.status(en.delivered);
  await ui.reload(`${app.origin}/?task=${id}`);
  await ui.speaks('en');
  await steps.arrive(text);
  await ui.status(en.delivered);
  await ui.see(en.findings);
  // After the other scenarios a task may wait for a person. The button that leads to it has its title.
  const data = [app.creator.name, ...strings(await app.detail(id))];
  await ui.translated(data, undefined, titles(app));
  await ui.screens('english-result');

  await ui.run('watchWrites');
  await ui.language('ja');
  await ui.status(ja.delivered);
  await ui.see([text, ja.findings]);
  await ui.language('en');
  await ui.status(en.delivered);
  assert.deepEqual(await ui.run('restore'), [], '言語の変更で送信しています。');
  assert.equal(await ui.task(), id);
}

/** From the result to the list, and on to a change that a person has approved. */
async function review({ ui, steps }, task) {
  await ui.clickOn('.back-link');
  await ui.heading(en.tasks);
  await steps.open(task);
  await ui.status(en.approved);
  for (const place of ['[role=tablist]', '#footer']) await ui.translated([], place);
  await ui.screens('english-approved');
  await ui.tab(en.diff);
  await ui.see('Math.max', '[data-line=add]');
  await ui.screens('english-diff');
  await ui.tab(en.decisions);
  await ui.screens('english-decision');
}
