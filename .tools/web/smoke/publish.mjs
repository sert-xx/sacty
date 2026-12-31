// Documents for readers outside the team, sent to the synthetic page services.
import assert from 'node:assert/strict';
import { states } from './tasks.mjs';

const preview = '反映内容を確認';
const confirmation = '公開先と本文の確認';

export async function page({ app, ui, steps }, { parent, child }) {
  const { destinations } = app;
  const [research, epic] = [app.task(parent), app.task(child)];
  await steps.begin();
  // Only the results of the chosen project can be cited.
  const cited = [research.outputs[1].ref, epic.outputs[0].ref, research.outputs[0].ref];
  await steps.compose({ project: 'stock', sources: cited });
  await ui.click('@2 を外す');
  await ui.gone('@3');
  await ui.screens('sources');
  const text = '出庫後の残数を案内して';
  await steps.compose({ kind: 'page', text });
  const id = await steps.send(text);
  await ui.status(states.delivered);
  assert.deepEqual(app.task(id).input.from, [research.outputs[1].ref, research.outputs[0].ref]);
  await ui.see(['出庫後の残数を確認する', '−3 個', 'ここまでが案内の本文です。']);
  await ui.screens('page');

  await ui.tab('関連情報');
  await share({ ui, steps }, '引き継ぎを停止');
  await ui.see('成果の引き継ぎを停止しているため、反映できません。');
  await ui.absent('button', preview);
  await ui.absent('button', 'この成果から依頼');
  await share({ ui, steps }, '引き継ぎを再開');
  await ui.see(preview);

  // Looking at the content sends nothing.
  await open(ui, 'guide');
  await ui.see(['ご利用ガイド', 'Confluence', '資料版']);
  await ui.escape();
  assert.equal(destinations.attempts, 0);
  await open(ui, 'manual');
  await ui.see(['はじめての操作', 'Notion', '−3 個']);
  await ui.screens('page-preview');
  await steps.submit('子ページを作成する');
  await ui.see('照合済み');
  assert.equal(destinations.attempts, 1);
  assert(!destinations.pages.get('/v1/pages').body.includes('return current'));

  // The same content is only read again.
  await open(ui, 'manual');
  await ui.see('前回と同じ本文です。ページは変更しません。');
  await steps.submit('本文を照合する');
  await ui.see('以前の照合 · 1 件');
  assert.equal(destinations.attempts, 1);
  await open(ui, 'guide');
  await steps.submit('子ページを作成する');
  await ui.see('guide · 成果');
  assert.equal(destinations.attempts, 2);
  assert.equal(destinations.error, null);
  assert.equal(destinations.pages.get('/wiki/api/v2/pages').title, 'ご利用ガイド');
  await ui.screens('page-results');
}

async function share({ ui, steps }, name) {
  await ui.click(name);
  await ui.dialog(name);
  await steps.submit(name);
}

async function open(ui, target) {
  await ui.choose('公開先', target);
  await ui.click(preview);
  await ui.dialog(confirmation);
}

/** What an inspection found stays inside, even if a page is based on it. */
export async function inspection({ app, ui, steps }) {
  const { attempts } = app.destinations;
  await steps.request({
    project: 'validation',
    kind: 'inspect',
    // An identifier without a place to break must not widen a narrow page.
    title: '出庫サンプルの動作と設定を点検 ' + 'stock-remaining-quantity-'.repeat(5),
  });
  await ui.status(states.delivered);
  await ui.see(['適合 1 件、違いあり 1 件、検査不能 1 件', '未設定の依存管理基準']);
  await ui.gone('private test output');
  await ui.absent('tab', '変更差分');
  await ui.screens('inspection');

  await steps.derive('この成果から依頼', '#footer');
  const text = '利用者向けに残数の読み方を説明して';
  await steps.compose({ kind: 'page', text });
  await steps.send(text);
  await ui.status(states.delivered);
  await ui.tab('関連情報');
  await ui.click(preview);
  await ui.dialog(confirmation);
  await ui.see('点検資料は伏せています。');
  const [body] = await ui.read('article');
  assert.doesNotMatch(body, /点検|模擬検査|private test output|依存管理基準/);
  await ui.screens('inspection-preview');
  await ui.escape();
  assert.equal(app.destinations.attempts, attempts);
}
