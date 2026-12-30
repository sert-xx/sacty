import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isApplicationError } from '@sacty/application/errors';
import type { Artifact, Journal, Task } from '@sacty/contracts/task';

import { detail, id, run, task, wire } from './support.js';

const journal: Journal = {
  id,
  project: 'app',
  base: 'b'.repeat(40),
  revision: 9,
  context: 'base',
  context_digest: 'c'.repeat(64),
  context_versions: [{ name: 'team', ref: 'refs/heads/main', commit: 'd'.repeat(40), digest: 'e'.repeat(64) }],
  backend: 'local',
  entries: [
    {
      ref: 'check-1',
      kind: 'check',
      title: '検証 1',
      past: true,
      text: '1 件失敗\u001b[2J',
      command: ['node', '--test'],
      exit: 0,
      criteria: ['負にしない'],
      notes: [{ revision: 8, ref: 'check-1', mode: 'watch', reason: '再発を確認' }],
      actions: ['clear'],
      match: { task: 'f'.repeat(32), ref: 'check-2' },
    },
  ],
};

const artifact: Artifact = {
  ref: `${id}@4`,
  base: 'b'.repeat(40),
  title: '調査',
  request: '理由を調べる',
  content: { reason: '', answer: '在庫の更新漏れ', evidence: [], assumptions: [], unknowns: [] },
  source_text: '調査結果　在庫の更新漏れ\n根拠　なし\n',
};

test('recall sends only the given conditions and links to the original record', async () => {
  const lookups: unknown[] = [];
  const recall = (task: string, lookup: unknown) => {
    lookups.push([task, wire(lookup)]);
    return Promise.resolve({ ...journal, next: 20, unavailable: ['check-9'] });
  };
  const { output } = await run({ recall }, ['recall', id, '-q', '-1 個', '-offset', '10']);
  assert.deepEqual(lookups, [[id, { query: '-1 個', offset: 10 }]]);
  for (const text of [
    '照合できなかった記録があります。check-9',
    'check-1　検証 1（過去の版）\n1 件失敗\ufffd[2J\n',
    `recall ${'f'.repeat(32)} -ref check-2`,
    '追記 r8　watch　再発を確認',
    '追記できる操作　clear',
    '同じ検索に -offset 20',
    `記録を開く\u3000recall ${id} -ref check-1`,
  ]) {
    assert.ok(output.includes(text), `${text}\n${output}`);
  }
  assert.ok(!output.includes('実行先'));
});

test('recall by reference shows what the record was bound to', async () => {
  const opened: Journal = { ...journal, diff: '+修正', study_trial: `${id}@4`, study_quote: '抜粋した記録' };
  const { output } = await run({ recall: () => Promise.resolve(opened) }, [
    'recall',
    id,
    '-ref',
    'check-1',
    '-diff',
  ]);
  for (const text of [
    '実行先　local　作業環境　指定なし',
    `team\u3000${'d'.repeat(40)}`,
    '実行イメージ　この記録には未保存',
    '条件 1　負にしない',
    '検証　["node","--test"]　終了コード 0',
    '当時の差分（確認用）\n+修正',
    '知識案に渡す抜粋　抜粋した記録',
    `learn ${id} -rev 9 -ref check-1`,
  ]) {
    assert.ok(output.includes(text), `${text}\n${output}`);
  }
  assert.ok(!output.includes('記録を開く'));
});

test('JSON keeps the record unchanged', async () => {
  const { output } = await run({ recall: () => Promise.resolve(journal) }, ['recall', id], { json: true });
  assert.deepEqual(JSON.parse(output), wire(journal));
  assert.ok(output.endsWith('}\n'));
  assert.ok(!output.includes('\u001b'));
});

test('feedback on a decision explains that the reason stays with the record', async () => {
  const args = [
    'feedback',
    id,
    '-rev',
    '5',
    '-ref',
    'decision-2',
    '-mode',
    'reject',
    '-reason',
    '- 対象外ではない',
  ];
  const requests: unknown[] = [];
  const annotate = (task_: string, feedback: unknown): Promise<Task> => {
    requests.push([task_, feedback]);
    return Promise.resolve(task({ revision: 6, state: 'paused', stage: 'decide', carry_corrections: true }));
  };
  const { output } = await run({ annotate }, args);
  assert.deepEqual(requests, [
    [id, { revision: 5, ref: 'decision-2', mode: 'reject', reason: '- 対象外ではない' }],
  ]);
  assert.ok(output.startsWith(`${id}  paused  decide  r6\n`));
  assert.ok(output.includes(`revise ${id} -note`));

  const json = await run({ annotate }, args, { json: true });
  assert.equal((JSON.parse(json.output) as Task).revision, 6);
  const plain = await run({ annotate: () => Promise.resolve(task()) }, args);
  assert.ok(!plain.output.includes('revise'));
});

test('an operation on a finished change repeats the withdrawals', async () => {
  const args = ['sharing', `${id}@4`, '-rev', '5', '-mode', 'stop'];
  const held = task({
    state: 'ready',
    stage: 'decide',
    carry_corrections: true,
    outputs: [{ ref: `${id}@4`, kind: 'trial', digest: 'd', title: '試作', withdrawn: true }],
  });
  const calls: unknown[] = [];
  const sharing = (ref: string, revision: number, mode: string) => {
    calls.push([ref, revision, mode]);
    return Promise.resolve(held);
  };
  const withdrawal = { decision: 2, digest: 'd', example: '', expected: '', reason: '' };
  const found = await run(
    { sharing, detail: () => Promise.resolve(detail({ task: held, withdrawn: [withdrawal] })) },
    args,
  );
  assert.deepEqual(calls, [[`${id}@4`, 5, 'stop']]);
  assert.ok(found.output.startsWith(`${id}  ready（納品停止中）  decide  r5\n注意\u3000`));
  assert.ok(found.output.includes(`撤回 1 件\u3000decisions ${id}`));

  // The sharing has been stopped, whether or not the rest can be read.
  const unread = await run({ sharing }, args);
  assert.ok(unread.output.includes('確認できませんでした'));
});

test('an artifact shows the text that its citations count', async () => {
  const requests: unknown[] = [];
  const read = (project: string, ref: string) => {
    requests.push([project, ref]);
    return Promise.resolve(artifact);
  };
  const { output } = await run({ artifact: read }, ['artifact', artifact.ref]);
  assert.deepEqual(requests, [['', artifact.ref]]);
  assert.equal(output, artifact.source_text);

  const json = await run({ artifact: read }, ['artifact', artifact.ref], { json: true });
  assert.deepEqual(JSON.parse(json.output), wire(artifact));
  await assert.rejects(
    run({ artifact: () => Promise.resolve({ ...artifact, source_text: undefined }) }, [
      'artifact',
      artifact.ref,
    ]),
    (error: unknown) => isApplicationError(error, 'snapshot'),
  );
});
