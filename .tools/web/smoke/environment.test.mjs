// What the smoke test accepts as proof for a named environment. It starts no browser and no container.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { confirmRun, pickEnvironment, sendPicked, words } from './environment.mjs';

const source = (path) =>
  readFileSync(new URL('../../../apps/web/src/features/' + path, import.meta.url), 'utf8');
const id = 'sha256:' + 'a'.repeat(64);
const picked = {
  project: 'warehouse',
  backend: 'local',
  environment: 'second',
  image: 'demo:dev',
  run: 'value-second',
};

test('the words are the ones that the page uses', () => {
  assert(source('create/run-fields.tsx').includes(`'${words.field}'`));
  assert(source('create/runs.ts').includes(words.only));
  assert(source('detail/labels.ts').includes(`'${words.requested}'`));
});

function form(shown = 'second（デモ応答） · demo:dev') {
  const image = (name, preview) => ({ name, tag: 'dev', preview });
  const environments = { first: image('absent', 'value-first'), second: image('demo', 'value-second') };
  const catalog = {
    backend: 'local',
    projects: { warehouse: { environments: ['first', 'second'], runs: { local: { environments } } } },
  };
  let value = '';
  const skip = async () => {};
  const ui = {
    ...{ see: skip, gone: skip, holds: skip },
    choose: async (_label, name) => {
      value = name;
    },
    field: async () => ({ value, options: ['', 'first', 'second'], text: value ? shown : '自動選択' }),
  };
  return { app: { send: async () => ({ status: 200, json: async () => catalog }) }, ui };
}

test('only a later candidate, shown with its own image, counts as a choice', async () => {
  assert.deepEqual(await pickEnvironment(form(), 'warehouse', 'second'), picked);
  await assert.rejects(pickEnvironment(form(), 'warehouse', 'first'), /先頭以外の候補ではありません/);
  await assert.rejects(pickEnvironment(form(), 'warehouse', 'unknown'), /先頭以外の候補ではありません/);
  const wrong = form('second · absent:dev');
  await assert.rejects(pickEnvironment(wrong, 'warehouse', 'second'), /選択欄の表示が違います/);
});

test('the page has to send the choice and its value, once', async () => {
  const { project, backend, environment, run } = picked;
  const body = { project, backend, environment, run };
  const send = (...bodies) => {
    const sent = bodies.map((item) => ({ path: '/api/tasks', body: item }));
    const ui = { run: async (name) => (name === 'restore' ? sent : undefined) };
    return sendPicked({ ui, steps: { send: async () => 'task' } }, 'title', picked);
  };
  assert.equal(await send({ ...body, mode: 'prepare' }), 'task');
  await assert.rejects(send({ ...body, environment: undefined }), /違う内容を送りました/);
  await assert.rejects(send({ ...body, run: 'value-first' }), /違う内容を送りました/);
  await assert.rejects(send(body, body));
});

// What the controller records for such a task, written out here again on purpose.
const before = ['created', 'environment_ready'];
const attempt = ['reserved', 'prepared', 'dispatch', 'started'];
const after = ['baseline-failure', 'cleaned'];
const recorded = [...before, ...attempt, ...after];

function stored({ input, environment, baseline, state = 'delivered', kinds = recorded } = {}) {
  const check = {
    command: ['node', '--test'],
    exit: 1,
    output: '✖ 出庫数が在庫を超えても負の残数を表示しない',
  };
  return {
    history: kinds.map((kind) => ({ kind })),
    task: {
      id: 'task',
      state,
      input: { project: 'warehouse', backend: 'local', environment: 'second', ...input },
      environment: {
        name: 'second',
        method: 'requested',
        image: id,
        resolved: { reference: 'demo:dev', id },
        baseline: { owner: 'task', checks: [check], ...baseline },
        ...environment,
      },
    },
  };
}

test('a stored task proves the choice only if that environment has run the checks itself', () => {
  confirmRun(stored(), picked);
  const different = /画面で指定したものと違います/;
  assert.throws(() => confirmRun(stored({ input: { environment: 'first' } }), picked), different);
  assert.throws(() => confirmRun(stored({ environment: { name: 'first' } }), picked), different);
  assert.throws(() => confirmRun(stored({ environment: { method: 'rule' } }), picked), different);
  assert.throws(() => confirmRun(stored({ environment: { resolved: undefined } }), picked), different);
  const other = 'sha256:' + 'b'.repeat(64);
  assert.throws(() => confirmRun(stored({ environment: { image: other } }), picked), /別のものを使っています/);
  const missing = /検証結果が保存されていません/;
  assert.throws(() => confirmRun(stored({ environment: { baseline: undefined } }), picked), missing);
  assert.throws(() => confirmRun(stored({ baseline: { owner: 'earlier' } }), picked), missing);
  assert.throws(() => confirmRun(stored({ state: 'cleaning' }), picked), missing);
  assert.throws(() => confirmRun(stored({ baseline: { checks: [] } }), picked));
});

test('the history has to show one run of its own, from the image to the removal', () => {
  // The rest of the task is as expected, so only the history can be the reason.
  const refused = (kinds, reason) =>
    assert.throws(() => confirmRun(stored({ kinds }), picked), { actual: kinds }, reason);

  for (const lost of recorded) {
    refused(
      recorded.filter((kind) => kind !== lost),
      `${lost} がない`,
    );
  }
  for (let i = 1; i < recorded.length; i++) {
    const swapped = recorded.with(i - 1, recorded[i]).with(i, recorded[i - 1]);
    refused(swapped, `${recorded[i]} が先にある`);
  }
  refused(['created', 'base_image', ...attempt, 'selected', 'cleaned', ...recorded.slice(1)], '自動選択');
  refused([...before, 'baseline_reused'], '別の依頼の結果を流用');
  refused([...before, 'baseline_reused', ...attempt, ...after], '流用した後に実行');
  refused([...before, 'baseline_start', ...attempt, ...after], '実装のための検証');
  refused([...before, ...attempt, 'retry_output', 'cleaned', ...attempt, ...after], '取り直し');
  refused([...before, ...attempt, 'baseline', 'cleaned'], '失敗しない検証');
});
