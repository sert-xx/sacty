import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Config, PageTarget } from '@sacty/contracts/config';
import type { PagePreview, PageResult, Task } from '@sacty/contracts/task';

import { id, run, task, wire } from './support.js';

const preview: PagePreview = {
  action: 'create',
  provider: 'confluence',
  origin: 'https://example.atlassian.net',
  parent: '100',
  space: 'DOCS',
  document: {
    title: '出庫の使い方',
    intro: '概要\u001b[2J',
    sections: [{ heading: '手順', paragraphs: ['一つ目', '二つ目'] }],
  },
  edition: 'edition-1',
  target: 'docs',
  ref: `${id}@4`,
  revision: 5,
  preview: 'preview-digest',
};
const result: PageResult = {
  id: '200',
  version: '1',
  url: 'https://example.atlassian.net/wiki/200',
  edition: 'edition-1',
  text_hash: '',
  body_hash: '',
  target: 'docs',
  ref: `${id}@4`,
};

test('a preview shows the whole text and the exact command that publishes it', async () => {
  const calls: unknown[] = [];
  const previewPage = (task_: string, target: string) => {
    calls.push([task_, target]);
    return Promise.resolve(preview);
  };
  const { output } = await run({ previewPage }, ['page-preview', id, '-target', 'docs']);
  assert.deepEqual(calls, [[id, 'docs']]);
  for (const text of [
    '親ページ　100　スペース　DOCS\n',
    '\n  出庫の使い方\n  概要\ufffd[2J\n\n  手順\n  一つ目\n  二つ目\n',
    `page-publish ${id} -rev 5 -target docs -preview preview-digest\n`,
  ]) {
    assert.ok(output.includes(text), `${text}\n${output}`);
  }
  assert.ok(!output.includes('上書き'));

  const json = await run({ previewPage }, ['page-preview', id, '-target', 'docs'], { json: true });
  assert.deepEqual(JSON.parse(json.output), wire(preview));
});

test('a preview names an overwritten page and withheld material', async () => {
  const update: PagePreview = { ...preview, action: 'update', previous: result, internal: true, mock: true };
  const { output } = await run({ previewPage: () => Promise.resolve(update) }, [
    'page-preview',
    id,
    '-target',
    'docs',
  ]);
  for (const text of [
    `前回\u3000${result.url}\u3000版 1`,
    '上書きします',
    '点検資料は伏せています',
    '模擬 API',
  ]) {
    assert.ok(output.includes(text), `${text}\n${output}`);
  }
});

test('publishing repeats the confirmed values and reports the page', async () => {
  const calls: unknown[] = [];
  const publishPage = (...[source, revision, target, digest]: unknown[]): Promise<Task> => {
    calls.push([source, revision, target, digest]);
    return Promise.resolve(task({ revision: 7, page_results: [result] }));
  };
  const args = ['page-publish', id, '-rev', '5', '-target', 'docs', '-preview', 'preview-digest'];
  // The settings cannot be read here. The page has been published anyway.
  const { output } = await run({ publishPage }, args);
  assert.deepEqual(calls, [[id, 5, 'docs', 'preview-digest']]);
  assert.ok(output.startsWith(`${id}  delivered  respond  r7\n`));
  assert.ok(output.includes(`照合済み\u3000${id}@4\u3000docs\u3000資料版 edition-1\u3000${result.url}`));
  assert.ok(!output.includes('事前確認'));

  const json = await run({ publishPage }, args, { json: true });
  assert.equal((JSON.parse(json.output) as Task).revision, 7);
});

test('the registered destinations are listed by name only', async () => {
  const target: PageTarget = {
    provider: 'confluence',
    title: '',
    parent: '100',
    site: 'https://example.atlassian.net',
    space: 'DOCS',
    email: 'writer@example.invalid',
    secret: 'env:EXAMPLE_PAGE_TOKEN',
    mock_url: '',
  };
  const config: Config = {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 1,
    },
    projects: {
      app: {
        path: '',
        branch: 'main',
        checks: [],
        max_files: 0,
        max_lines: 0,
        pages: { manual: target, docs: target },
      },
    },
    providers: {},
    agents: {},
  };
  const { output } = await run(
    {
      reconcilePage: () => Promise.resolve(task({ page_results: [result] })),
      current: () => Promise.resolve({ config, revision: 0 }),
    },
    ['page-reconcile', id, '-rev', '5'],
  );
  assert.ok(
    output.endsWith(`公開先\u3000docs、manual\n事前確認\u3000page-preview ${id} -target docs\n`),
    output,
  );
  assert.ok(!/env:|example\.invalid/.test(output));
});

test('an unconfirmed write asks for a reconciliation instead of another write', async () => {
  const calls: unknown[] = [];
  const pending = {
    target: 'docs',
    ref: `${id}@4`,
    revision: 5,
    preview: 'preview-digest',
    edition: 'edition-1',
  };
  const reconcilePage = (...[source, revision, page]: unknown[]): Promise<Task> => {
    calls.push([source, revision, page]);
    return Promise.resolve(
      task({ revision: 8, page_pending: { ...pending, id: page === '' ? undefined : '200' } }),
    );
  };
  const unknown = await run({ reconcilePage }, ['page-reconcile', id, '-rev', '6']);
  const known = await run({ reconcilePage }, ['page-reconcile', id, '-rev', '6', '-page-id', '200']);
  assert.deepEqual(calls, [
    [id, 6, ''],
    [id, 6, '200'],
  ]);
  assert.ok(unknown.output.includes('再送せず、ページを確認してください'));
  assert.ok(unknown.output.includes(`page-reconcile ${id} -rev 8 -page-id `));
  assert.ok(known.output.includes(`照合\u3000page-reconcile ${id} -rev 8\n`));
  // The command that is shown does not confirm anything on behalf of the person.
  assert.ok(known.output.includes(`page-release ${id} -rev 8 -edition edition-1\n`));
  assert.match(known.output, /改名・移動先、変更履歴、ゴミ箱を.*\n.*見落とす.*分からなければ解除しません/);
  assert.ok(!known.output.includes('page-publish'));
});

test('a release repeats what the person has confirmed and sends nothing again', async () => {
  const calls: unknown[] = [];
  const releasePage = (...[source, release]: unknown[]): Promise<Task> => {
    calls.push([source, release]);
    return Promise.resolve(task({ revision: 9 }));
  };
  const args = ['page-release', id, '-rev', '8', '-edition', 'edition-1', '-stopped', '-absent'];
  await assert.rejects(run({ releasePage }, args.slice(0, -1)), {
    message: /改名・移動先.* -absent .*分からなければ解除しないで/,
  });
  assert.equal(calls.length, 0);
  const { output } = await run({ releasePage }, args);
  assert.deepEqual(calls, [[id, { revision: 8, edition: 'edition-1', stopped: true, absent: true }]]);
  assert.ok(output.includes('保留を解除しました。再送はしていません。'));
  assert.ok(!output.includes('page-publish'));

  const json = await run({ releasePage }, args, { json: true });
  assert.equal((JSON.parse(json.output) as Task).revision, 9);
});
