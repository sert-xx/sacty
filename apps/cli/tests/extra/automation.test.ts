import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Service } from '@sacty/application/service';
import { run, id, task, creator } from './support.js';

test('CLI passes a typed preview and actor, never a caller-supplied identity', async () => {
  const spec = {
    kind: 'schedule',
    project: 'store',
    mode: 'research',
    title: 'Weekly test',
    request: 'Read the index',
    calendar: { frequency: 'weekly', zone: 'Asia/Tokyo', time: '09:00', weekday: 1 },
  };
  const methods: Partial<Service> = {
    previewSubscription: async (subscription) => {
      assert.deepEqual(subscription, spec);
      return { digest: 'verified', upcoming: [0], matches: [], source: 'store' };
    },
    subscribe: async (input, actor) => {
      assert.equal(input.preview, 'verified');
      assert.deepEqual(input.subscription, spec);
      assert.deepEqual(actor, creator);
      throw new Error('registered');
    },
  };
  const result = await run(methods, ['intake-preview'], { input: JSON.stringify(spec) });
  assert.match(result.output, /verified/);
  await assert.rejects(
    run(methods, ['subscribe'], { input: JSON.stringify({ subscription: spec, preview: 'verified' }) }),
    /registered/,
  );
  for (const body of [
    { ...spec, mode: 'quick' },
    { ...spec, creator },
    { ...spec, calendar: { ...spec.calendar, time: '24:00' } },
  ])
    await assert.rejects(run(methods, ['intake-preview'], { input: JSON.stringify(body) }));
  await assert.rejects(run(methods, ['intake-action', 'id', '-action', 'pause']));
});
test('CLI import, reporting and issue retry preserve explicit intent', async () => {
  const attempts: unknown[] = [];
  const methods: Partial<Service> = {
    importTicket: async (data, actor) => {
      attempts.push([data.ticket, data.report, data.target, actor]);
      return { task: task() };
    },
    confirmReport: async (key, n, actor) => {
      attempts.push([key, n, actor]);
      return task();
    },
    retryIssue: async (key, n, actor) => {
      attempts.push([key, n, actor]);
      return task();
    },
  };
  const cmd = ['jira', '-site', 'work', '-project', 'shop', '-ticket', 'SKU-9'];
  await run(methods, cmd);
  await run(methods, [...cmd, '-report', '-target', 'web']);
  await run(methods, ['jira-report', id, '-rev', '2']);
  await run(methods, ['issue-retry', id, '-rev', '4']);
  await assert.rejects(run(methods, ['jira-report', id]));
  assert.deepEqual(attempts, [
    ['SKU-9', undefined, undefined, creator],
    ['SKU-9', true, 'web', creator],
    [id, 2, creator],
    [id, 4, creator],
  ]);
});
