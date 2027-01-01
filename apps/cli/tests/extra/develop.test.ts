import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Service } from '@sacty/application/service';
import type { DevelopmentPreview } from '@sacty/contracts/task';
import { creator, id, run, task } from './support.js';

const preview: DevelopmentPreview = {
  kind: 'preview',
  revision: 5,
  preview: 'a'.repeat(64),
  reread: true,
  changed: ['target', 'checks'],
  conditions: {
    kind: 'plan',
    target: 'web',
    repository: 'https://github.com/example/shop',
    branch: 'main',
    base: 'b'.repeat(40),
    context_commit: 'c'.repeat(40),
    source_paths: ['src', 'test'],
    allowed_paths: ['src'],
    backend: 'local',
    environment: 'node',
    image: 'node:24',
    checks: ['node --test'],
    conditional: 1,
    comparison: true,
    draft: 'example/shop',
    recipients: [{ provider: 'codex', auth: 'runtime' }],
  },
};

test('develop prints the conditions and a separate command to confirm the same revision', async () => {
  const develop: Service['develop'] = async (taskId, request, by) => {
    assert.equal(taskId, id);
    assert.deepEqual(by, creator);
    assert.equal(request.target, 'web');
    assert.equal(request.revision, 5);
    if (!request.preview) return preview;
    assert.equal(request.preview, preview.preview);
    assert.equal(request.environment, 'node');
    assert.equal(request.backend, 'local');
    return { kind: 'prepared', task: task({ revision: 6, state: 'queued' }) };
  };
  const args = ['develop', id, '-rev', '5', '-target', 'web'];
  const shown = await run({ develop }, args);
  assert.match(shown.output, /コードを読み直し/);
  assert.match(shown.output, /node --test/);
  assert.match(shown.output, /example\/shop へドラフト PR/);
  const confirm = `develop ${id} -rev 5 -target web -backend local -environment node -preview ${preview.preview}`;
  assert.ok(shown.output.includes(confirm));
  const prepared = await run({ develop }, confirm.split(' '), { json: true });
  assert.equal(JSON.parse(prepared.output).task.revision, 6);
  assert.deepEqual(JSON.parse((await run({ develop }, args, { json: true })).output), preview);
  await assert.rejects(run({}, ['develop', id, '-target', 'web']), /-rev/);
});

test('a recheck lists changed values, leaving unchanged details in show or JSON', async () => {
  const previous = { ...preview.conditions, allowed_paths: ['src/stock.mjs'], draft: undefined };
  const develop: Service['develop'] = async () => ({ ...preview, previous, changed: ['scope', 'publication'] });
  const args = ['develop', id, '-rev', '5'];
  const shown = await run({ develop }, args);
  assert.match(shown.output, /src\/stock.mjs.*→.*src/);
  assert.match(shown.output, /差分をこの依頼で確認.*→.*ドラフト PR/);
  assert.doesNotMatch(shown.output, /node --test|codex|イメージ/);
  const same: Service['develop'] = async () => ({
    ...preview,
    previous: preview.conditions,
    reread: false,
    changed: [],
  });
  const current = await run({ develop: same }, args);
  assert.match(current.output, /変更はありません/);
  assert.doesNotMatch(current.output, /-preview|node --test/);
});

test('a blocked implementation still explains the new reading and the way back on this task', async () => {
  const blocked = {
    ...preview.conditions,
    implementation_stop: '規約を直して再確認',
    notices: ['実行環境で設定'],
  };
  const args = ['develop', id, '-rev', '5', '-target', 'web'];
  const shown = await run({ develop: async () => ({ ...preview, conditions: blocked }) }, args);
  assert.match(shown.output, /実装の保留.*規約を直して再確認/);
  assert.match(shown.output, /注意.*実行環境で設定/);
  assert.match(shown.output, /コードを読み直し.*承認はできません/);
  const fixed = await run(
    { develop: async () => ({ ...preview, previous: blocked, changed: ['context'] }) },
    args,
  );
  assert.match(fixed.output, /保留は解消/);
  assert.doesNotMatch(fixed.output, /承認はできません/);
});
