// From a question to the next task. Each one keeps the version it was based on.
import assert from 'node:assert/strict';
import { form, states } from './tasks.mjs';

const development = ['差分を承認', 'パッチを保存', '提案を承認'];
const correction = '入庫は対象外です。<b>確認用</b>';
const article = 'article article';

export async function consult({ app, ui, steps }) {
  await steps.begin();
  assert.equal((await ui.field('依頼の種類', form)).value, 'ask');
  const text = '在庫不足のときに残数がどうなるか調べて';
  await steps.compose({ project: 'stock', text, criteria: '実装とテストを比較する' });
  await ui.screens('consult-request');
  const parent = await steps.send(text);
  await ui.status(states.delivered);
  // A criterion must not turn a question into permission to edit.
  await ui.absent('button', development, '#footer');
  await ui.absent('tab', '変更差分');
  await ui.see('調査結果');
  await ui.unfold('src/stock.mjs 3 行目');
  await ui.see('return current - count;');
  await ui.screens('research');

  await steps.act('依頼を訂正');
  await ui.fill('訂正・補足', correction);
  await ui.screens('redirect');
  await steps.submit('訂正してやり直す');
  await ui.status(states.delivered);
  await ui.see('以前の版');
  const { outputs, runs } = app.task(parent);
  assert.deepEqual([outputs.length, runs], [2, 2]);

  await steps.derive('この成果から依頼', '#footer');
  await ui.see(['参照する成果', '@1', text], form);
  assert((await ui.field('プロジェクト', form)).disabled);
  const next = 'この調査結果から改善エピックを起案して';
  await steps.compose({ text: next, context: 'shared' });
  await ui.screens('follow');
  const child = await steps.send(next);
  await ui.status(states.delivered);
  await ui.see(['エピック案', '出庫可能な在庫数を正しく伝える']);
  await ui.absent('button', [...development, 'ドラフト PR を作成'], '#footer');
  await ui.screens('epic');
  await ui.click('@1');
  await ui.dialog('参照した成果');
  await ui.unfold('依頼原文と選択理由');
  await ui.literal(correction);
  await ui.escape();
  const { input, runs: once } = app.task(child);
  assert.deepEqual([input.from, input.context, once], [[outputs[1].ref], 'shared', 1]);
  return { parent, child };
}

/** A proposal shows its basis, and notices newer or suspended sources by itself. */
export async function sources({ app, ui, steps }, { parent, trial }) {
  const [research, attempt] = [app.task(parent), app.task(trial)];
  const text = '調査と試作をもとに下限を0にする開発提案をまとめて';
  await steps.request({
    kind: 'plan',
    sources: [research.outputs[0].ref, attempt.outputs[0].ref],
    text,
  });
  await ui.status(states.proposal);
  await ui.absent('button', 'パッチを保存', '#footer');
  await ui.unfold('提案の根拠 · 2 件');
  await ui.see('下限を 0 とした試作で通常の計算も保ちました。');
  await ui.unfold('@2');
  await ui.screens('proposal-basis');
  await ui.click('@2', 'details[open] details[open]');
  await ui.dialog('参照した成果');
  await ui.see('試作結果 · 検証・レビュー済み');
  await ui.escape();
  await ui.click('開発の提案');
  await ui.dialog('参照した成果');
  await ui.see('承認前の提案です。編集した条件や後の判断は含まれません。');
  await ui.escape();

  const newer = '参照資料に新版があります · 2 件';
  await ui.see(newer);
  await ui.click('関連情報で使用した版と見比べる');
  await ui.unfold(newer);
  await ui.see('同じ行にあります');
  await ui.screens('source-changes');
  await steps.derive('新版で別の依頼を作る', article);
  // The version has a line of its own below the title. Reading a whole row joins them without a space.
  const chosen = (name, task, output) =>
    `${name}${task.input.title}${task.id.slice(0, 8)} · r${task.outputs[output].ref.split('@')[1]}`;
  const wanted = JSON.stringify([chosen('@1', research, 1), chosen('@2', attempt, 0)]);
  await ui.until('参照する成果と版が違います。', async () => {
    const rows = JSON.stringify(await ui.read('li:has([data-remove-source])', form));
    return rows === wanted ? '' : `${wanted} ではなく ${rows}`;
  });
  assert.equal((await ui.field('何を実現したいですか', form)).value, '');
  assert((await ui.field('プロジェクト', form)).disabled);
  await steps.leave(text);

  // The offer is open again, so that its end can be seen.
  await ui.tab('関連情報');
  await ui.unfold(newer);
  await ui.see('新版で別の依頼を作る', article);

  const share = (revision, mode) =>
    app.cli('sharing', research.outputs[0].ref, '-rev', String(revision), '-mode', mode);
  const held = share(research.revision, 'stop');
  await ui.see('参照元を要確認');
  await ui.absent('button', '提案を承認', '#footer');
  await ui.absent('button', '新版で別の依頼を作る');
  await ui.screens('source-stopped');
  share(held.revision, 'resume');
  await ui.see(newer);
  await ui.see('提案を承認', '#footer');
}
