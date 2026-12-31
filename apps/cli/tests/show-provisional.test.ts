import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ContextVersion } from '@sacty/contracts/config';
import type { ContextMaterial, Task } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { show } from '../src/show.js';
import { creator, detail, id, only, task } from './extra/support.js';
import { includes, output } from './support.js';

const commit = 'a'.repeat(40);
const layer: ContextVersion = { name: 'team', ref: commit, commit, digest: 'd' };
const guidance = (...versions: ContextVersion[]): ContextMaterial => ({ digest: 'e1', stages: {}, versions });

const survey = { commit: 'b', files: 1, bytes: 1, tests: 1, candidates: ['web', 'light'] };
const environment = { name: 'web', image: 'worker:1', reason: '候補から選びます', survey };
const definition = { url: 'https://github.com/example/context.git', commit, digest: 'd' };

test('rules that can still change with the environment are not called fixed', async () => {
  // Rules without any layer in Git are chosen in the same way.
  for (const material of [guidance(layer), guidance()]) {
    // Every other call of the service would fail, so the note costs no further request.
    const methods = { snapshotContext: async () => material };
    const text = await output(['show', id, '-context'], methods);
    includes(text, [
      `${row('依頼の規約', 'e1')}\n作業環境が未選択の依頼では、先頭の候補の仮の規約です。`,
      `show ${id} `,
    ]);
    assert.ok(!text.includes('固定した'), text);
    assert.deepEqual(JSON.parse(await output(['-json', 'show', id, '-context'], methods)), material);
  }
});

test('the rules of a registered project are fixed at every stage', async () => {
  const layers: ContextVersion[] = [
    { ...layer, origin: 'git', url: definition.url },
    { ...layer, origin: 'local', commit: '' },
    { ...layer, origin: 'builtin', commit: '' },
  ];
  for (const version of layers) {
    const methods = { snapshotContext: async () => guidance(version) };
    const text = await output(['show', id, '-context'], methods);
    includes(text, [`${row('依頼に固定した規約', 'e1')}\n`]);
    assert.ok(!text.includes('仮の') && !text.includes('未選択'), version.origin);
  }
});

/** What a service elsewhere returns, and what a person is told beside it. */
async function showRemote(shown: Task, json = false): Promise<{ written: string; remarks: string }> {
  const result = { written: '', remarks: '' };
  await show.run([id], {
    service: only({ detail: async () => detail({ task: shown }) }),
    creator,
    json,
    remote: true,
    interactive: false,
    signal: new AbortController().signal,
    read: async () => '',
    write: (text) => {
      result.written += text;
    },
    remark: (text) => {
      result.remarks += text;
    },
  });
  return result;
}

test('from afar, the first candidate in the JSON is explained and left as it is', async () => {
  const names = 'task.input.environment、task.environment の name と image';
  // A choice that failed or was canceled has no result either.
  for (const state of ['running', 'blocked', 'canceled'] as const) {
    const choosing = task({ state, stage: 'choose', environment });
    const { remarks, written } = await showRemote(choosing);
    const note = `JSON の ${names}、task.input.context は仮の値です`;
    assert.equal(remarks, `${row('作業環境', '未選択', note)}\n`, state);
    assert.equal(written, `${JSON.stringify(detail({ task: choosing }), undefined, 2)}\n`, state);
    assert.deepEqual(await showRemote(choosing, true), { written, remarks: '' }, state);
  }

  const registered = await showRemote(task({ state: 'running', stage: 'choose', environment, definition }));
  assert.equal(registered.remarks, `${row('作業環境', '未選択', `JSON の ${names} は仮の値です`)}\n`);

  for (const settled of [task({ state: 'running', stage: 'implement', environment }), task()]) {
    assert.equal((await showRemote(settled)).remarks, '');
  }
});
