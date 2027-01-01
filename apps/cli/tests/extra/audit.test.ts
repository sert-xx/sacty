import assert from 'node:assert/strict';
import test from 'node:test';
import type { Service } from '@sacty/application/service';
import { creator, id, run } from './support.js';

test('an audit action targets the audit and the delivery independently of task revision', async () => {
  const common = { delivery: 87, revision: 4 };
  const calls: unknown[] = [];
  const methods: Partial<Service> = {
    audit: async (task, edition) => {
      calls.push([task, edition]);
      return;
    },
    assess: async (task, input, by) => {
      calls.push([task, input, by]);
      return { task, current: true, delivery: { revision: 87, version: 'a'.repeat(64) }, revision: 5 };
    },
  };
  await run(methods, ['audit', id, '-delivery', '87']);
  const flags = [id, '-delivery', '87', '-rev', '4'];
  await run(methods, ['audit-report', ...flags, '-note', '再現手順', '-ref', 'decision-1']);
  await run(methods, ['audit-assess', ...flags, '-choice', 'keep', '-reason', '再発防止']);
  for (const invalid of [
    ['audit-report', id, '-rev', '4', '-note', '内容'],
    ['audit-assess', ...flags, '-choice', 'approve', '-reason', 'x'],
    ['audit-retry', ...flags, '-provider', 'x'],
  ]) {
    await assert.rejects(run(methods, invalid));
  }
  assert.deepEqual(calls, [
    [id, 87],
    [id, { ...common, kind: 'report', note: '再現手順', ref: 'decision-1' }, creator],
    [id, { ...common, kind: 'assess', choice: 'keep', reason: '再発防止' }, creator],
  ]);
});

test('a report remains visible even when the records match and a check was reused', async () => {
  const detail = {
    task: id,
    delivery: { revision: 7, previous: 4, version: 'v' },
    revision: 2,
    current: true,
    scan: {
      at: 1,
      findings: [],
      gaps: [],
      evidence: [
        { task: id, ref: 'check-2-1', prior_check: true as const },
        { task: id, ref: 'check-5-1' },
      ],
    },
    reports: [{ task: id, note: '例外条件で再現', by: creator, at: 3 }],
  };
  const methods: Partial<Service> = { audit: async () => detail };
  const { output } = await run(methods, ['audit', id]);
  assert.match(output, /利用者からの報告があります/);
  assert.doesNotMatch(output, /異常の兆候はありません/);
  assert.match(output, /check-2-1.*前回の納品までに実施/);
  assert.doesNotMatch(output, /check-5-1.*前回の納品までに実施/);
  assert.deepEqual(JSON.parse((await run(methods, ['audit', id], { json: true })).output), detail);
});
