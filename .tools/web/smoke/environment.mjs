// The environment that a person names: what the form offers, what the page sends and what has run.
import assert from 'node:assert/strict';
import { form } from './tasks.mjs';

/** What the page says about it. */
export const words = {
  field: '作業環境（イメージ）',
  only: '指定した作業環境だけを使います。',
  requested: '依頼した人が指定',
};

/**
 * The whole history of a task that only checks its environment and finds a failure. It begins with the
 * verification, so the step that leads an implementation there, `baseline_start`, is not part of it.
 */
const checked = [
  'created',
  'environment_ready',
  'reserved',
  'prepared',
  'dispatch',
  'started',
  'baseline-failure',
  'cleaned',
];

const label = ({ name, tag }) => `${name}:${tag}`;

/**
 * Names a permitted environment in the open form. It must not be the first one, because that is what
 * work gets if the choice is lost. Returns what the page has shown, to compare it with later.
 */
export async function pickEnvironment({ app, ui }, project, name) {
  const reply = await app.send('/api/catalog');
  assert.equal(reply.status, 200);
  const { backend, projects } = await reply.json();
  const { environments: permitted, runs } = projects[project];
  assert(permitted.indexOf(name) > 0, `${name} は先頭以外の候補ではありません。`);
  const { environments: images } = runs[backend];

  const { options, value } = await ui.field(words.field, form);
  assert.deepEqual({ options, value }, { options: ['', ...permitted], value: '' });
  await ui.see(
    permitted.map((known) => `${known}: ${label(images[known])}`),
    form,
  );
  await ui.choose(words.field, name, form);
  await ui.holds(words.field, name);
  await ui.see(words.only, form);
  await ui.gone(`候補 ${permitted.length} 件`, form);
  const image = label(images[name]);
  const { text } = await ui.field(words.field, form);
  assert(text.startsWith(name) && text.endsWith(` · ${image}`), `選択欄の表示が違います。${text}`);
  return { project, backend, environment: name, image, run: images[name].preview };
}

/** Sends the form. The server has to get the choice itself and the value that stands for its image. */
export async function sendPicked({ ui, steps }, title, { project, backend, environment, run }) {
  await ui.run('watchWrites');
  const id = await steps.send(title);
  const sent = await ui.run('restore');
  assert.deepEqual(
    sent.map(({ path }) => path),
    ['/api/tasks'],
  );
  const { body } = sent[0];
  assert.deepEqual(
    [body.project, body.backend, body.environment, body.run],
    [project, backend, environment, run],
    '画面で見せたものとは違う内容を送りました。',
  );
  return id;
}

/**
 * Compares the stored task with the choice. The image was found in Docker, and the checks belong to
 * this task instead of an earlier one. The first check already fails on the unchanged demo.
 */
export function confirmRun({ history, task }, { project, backend, environment, image }) {
  const { id, input, state } = task;
  const { baseline, method, name, resolved, image: used } = task.environment;
  assert.deepEqual(
    [input.project, input.backend, input.environment, name, method, resolved?.reference],
    [project, backend, environment, environment, 'requested', image],
    '保存された作業環境が、画面で指定したものと違います。',
  );
  assert.match(resolved.id, /^sha256:[0-9a-f]{64}$/);
  assert.equal(used, resolved.id, '固定したイメージとは別のものを使っています。');
  assert.deepEqual([state, baseline?.owner], ['delivered', id], 'この依頼の検証結果が保存されていません。');
  const checks = baseline.checks.map(({ command, exit }) => [command.join(' '), exit]);
  assert.deepEqual(checks, [['node --test', 1]]);
  assert.match(baseline.checks[0].output, /出庫数が在庫を超えても負の残数を表示しない/);

  // The whole list counts. A choice by an agent, a reused result or another attempt would add a step.
  assert.deepEqual(
    history.map(({ kind }) => kind),
    checked,
  );
}
