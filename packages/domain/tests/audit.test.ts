import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Task } from '@sacty/contracts/task';
import { anchor, completed, deliveryOf, edition, reviewable } from '../src/audit/delivery.js';
import { auditAction, isAuditAction } from '../src/audit/input.js';
import { inspectDelivery } from '../src/audit/inspect.js';

const version = { candidate_id: 'c', digest: 'v', revision: 14, record_digest: 'checks' };
function delivered(overrides: Record<string, unknown> = {}, previous?: number) {
  const task = {
    id: 'one',
    state: 'approved',
    agent_names: {},
    revision: 15,
    base: 'base',
    candidate: { id: 'c', digest: 'v' },
    checked: 'v',
    checks: [{ command: ['node', 'test.js'], exit: 0, output: 'private', truncated: false, duration_ms: 10 }],
    release_basis: { revision: 15, digest: 'v' },
    verifications: [version],
    ...overrides,
  } as unknown as Task;
  return { ...task, delivery: deliveryOf(task, 15, previous) };
}
function inspect(task: ReturnType<typeof delivered>, children: Task[] = []) {
  return inspectDelivery(task, task.delivery, children, 25);
}

test('only a completed unit of work or a known partial delivery gets a receipt', () => {
  for (const update of [
    { state: 'ready' },
    { state: 'approved', github: 'org/shop' },
    { state: 'published', pr_first: true, pr_status: 'open' },
    { state: 'canceled' },
    { audit_of: {} },
    { member: {} },
  ]) {
    assert.equal(reviewable(delivered(update)), false, JSON.stringify(update));
  }
  for (const update of [
    { state: 'approved' },
    { state: 'published', pr_first: true, pr_status: 'merged' },
    { state: 'delivered' },
    { state: 'published', pr_first: false, pr_status: 'open' },
  ]) {
    assert.ok(completed(delivered(update)));
  }
  const foreign = delivered({
    state: 'published',
    pr_first: true,
    pr_status: 'changed',
    pr_head: 'a',
    foreign_merge: 'b',
  });
  assert.equal(completed(foreign), false);
  assert.equal(reviewable(foreign), true);
  assert.equal(foreign.delivery.head, 'b');
  assert.deepEqual(
    inspect(foreign).findings.map((f) => f.code),
    ['changed'],
  );
});

test('verification, approval and publication are independent comparisons', () => {
  const task = delivered({
    published_url: 'pr',
    pr_head: 'commit',
    pr_status: 'open',
    release_basis: { digest: 'approved', revision: 10, head: 'commit' },
    verifications: [{ ...version, candidate_id: 'other' }],
  });
  const scan = inspect(task);
  assert.deepEqual(
    scan.findings.map((f) => [f.code, f.revision]),
    [
      ['changed', 10],
      ['unchecked', 14],
    ],
  );
  assert.deepEqual(
    scan.gaps.map((f) => f.code),
    ['no_merge_record', 'partial_feed', 'untracked'],
  );
  assert.doesNotMatch(JSON.stringify(scan), /private/);
  assert.equal(edition({ ...task, revision: 22, pr_status: 'merged' }), task.delivery.version);
  assert.notEqual(edition({ ...task, pr_head: 'other' }), task.delivery.version);
  assert.equal(inspect(delivered()).findings.length, 0);
});

test('separate concerns do not count as repeated rejections, and earlier editions do not leak into this one', () => {
  const first = { revision: 2, digest: 'v1' };
  const second = { revision: 5, digest: 'v2' };
  const failure = { ...version, revision: 3, diagnostic: 'd', failed: 1 };
  const later = { ...failure, revision: 7 };
  const events = {
    sent_back: [first, second],
    verifications: [failure, { ...later, diagnostic: 'x' }, version],
  };
  assert.deepEqual(inspect(delivered(events)).findings, []);
  const repeated = {
    sent_back: [first, second, { ...first, revision: 8 }],
    verifications: [failure, later, version],
  };
  const scan = inspect(delivered(repeated));
  assert.deepEqual(
    scan.findings.map((f) => [f.code, f.revision, f.ref]),
    [
      ['repeated_return', 8, undefined],
      ['repeated_failure', 7, 'check-7-1'],
    ],
  );
  assert.deepEqual(inspect(delivered(repeated, 4)).findings, []);
  const newer = delivered({}, 4);
  const obsolete = inspectDelivery(newer, deliveryOf(newer, 4), [], 16);
  assert.deepEqual(
    obsolete.gaps.map((g) => g.code),
    ['superseded'],
  );
  assert.deepEqual(obsolete.findings, []);
});

test('an optional check without a result cannot mask a missing required check or a partial application', () => {
  const optional = { required: false, targets: ['api'] };
  const bundle = {
    approval: {},
    members: [{ id: 'api' }, { id: 'web' }],
    combinations: { optional, required: { ...optional, required: true } },
    results: [],
  };
  const child = delivered({ id: 'api', input: { target: 'api' }, member: { role: 'change' } });
  const waiting = delivered({
    id: 'web',
    input: { target: 'web' },
    member: { role: 'change' },
    state: 'published',
    pr_status: 'open',
  });
  const task = delivered({ state: 'delivered', bundle });
  const scan = inspect(task, [child, waiting]);
  assert.deepEqual(
    scan.findings.map((f) => f.code),
    ['partial_delivery', 'combination'],
  );
  assert.ok(scan.gaps.some((g) => g.code === 'missing_evidence'));
  const stopped = delivered({ state: 'canceled', bundle });
  assert.ok(reviewable(stopped));
  assert.deepEqual(
    inspect(stopped, [child, waiting]).findings.map((f) => f.code),
    ['partial_delivery'],
  );
  assert.deepEqual(inspect(stopped, [waiting]).findings, []);
});

test('an application or review without reliable confirmation is never reported as clean', () => {
  const result = inspect(
    delivered({
      operation: {
        choice: { binding: 'b' },
        step: 'done',
        requested: 'abc',
        after: { value: 'def' },
        result: 'applied',
      },
    }),
  );
  assert.deepEqual(
    result.findings.map((f) => f.code),
    ['changed'],
  );
  const review = inspect(
    delivered({
      external_review: {
        rounds: [{ head: 'a', publication: { receipt: { head: 'b' } }, omissions: ['lost'] }],
      },
    }),
  );
  assert.deepEqual(
    review.findings.map((f) => f.code),
    ['changed'],
  );
  assert.deepEqual(
    review.gaps.map((f) => f.code),
    ['missing_evidence', 'partial_feed'],
  );
});

test('a report is scoped to a receipt, with no authority to choose a person or run a rule', () => {
  const report = { kind: 'report', delivery: 1, revision: 2, note: '  例  ' };
  assert.deepEqual(auditAction(report), { ...report, note: '例' });
  for (const update of [
    { by: 'fake' },
    { note: ' ' },
    { note: 'x'.repeat(1001) },
    { revision: 0 },
    { revision: 1.5 },
    { delivery: 0 },
    { task: '../foreign' },
    { kind: 'execute' },
  ]) {
    assert.equal(isAuditAction({ ...report, ...update }), false, JSON.stringify(update));
  }
  assert.equal(
    isAuditAction({ kind: 'assess', choice: 'apply', reason: '実行', revision: 2, delivery: 1 }),
    false,
  );
});

test('only a complete feed from the merged revision can account for the final discussion', () => {
  const merged = { status: 'merged', head: 'a', partial: false, draft: false, ci: 'success', comments: [] };
  const other = { ...merged, head: 'b', status: 'changed', foreign_merge: true };
  for (const [pr_feed, foreign_merge, gap] of [
    [{ ...merged, status: 'open' }, undefined, true],
    [{ ...merged, partial: true }, undefined, true],
    [{ ...merged, head: 'b' }, undefined, true],
    [merged, undefined, false],
    [merged, 'b', true],
    [other, 'b', false],
    [other, 'c', true],
  ] as const) {
    const task = delivered({
      published_url: 'pr',
      pr_head: 'a',
      pr_status: foreign_merge ? 'changed' : 'merged',
      foreign_merge,
      pr_feed,
    });
    assert.equal(
      inspect(task).gaps.some((g) => g.code === 'partial_feed'),
      gap,
    );
    assert.equal(anchor(task)?.patch?.publication?.incomplete, gap);
  }
});

test('a reused verification is useful context, but only the matching successful record can be reused', () => {
  const previous = 9;
  const earlier = { ...version, revision: 7 };
  const task = delivered({ verifications: [earlier] }, previous);
  const scan = inspect(task);
  assert.deepEqual(scan.findings, []);
  assert.equal(scan.evidence.find((e) => e.ref === 'check-7-1')?.prior_check, true);
  for (const run of [
    version,
    { ...earlier, candidate_id: 'other' },
    { ...earlier, failed: 1 },
    { ...earlier, record_digest: undefined },
  ]) {
    const other = inspect(delivered({ verifications: [run] }, previous));
    assert.equal(
      other.evidence.some((e) => e.prior_check),
      false,
    );
  }
  assert.equal(
    inspect(delivered({ verifications: [earlier] })).evidence.some((e) => e.prior_check),
    false,
  );
});
