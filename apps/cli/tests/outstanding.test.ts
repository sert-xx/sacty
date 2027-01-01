import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';

import type { OutstandingTask } from '@sacty/application/outstanding';
import { openService, type OutstandingReport } from '@sacty/bootstrap/start';
import type { Task } from '@sacty/contracts/task';

import { outstandingLines } from '../src/outstanding.js';
import { task } from './extra/support.js';
import { directory, includes, refused, start } from './support.js';

const settings = `version: 1
defaults: {backend: local}
projects:
  app: {path: ./app, checks: [[node, --test]]}
providers:
  codex: {auth: {mode: subscription}}
backends:
  local: {kind: docker, image: worker:test}
`;
const id = 'a'.repeat(32);
/** Parts of the two conclusions. They must never appear together. */
const clear = '結果の分からない公開、処理中、実行待ち、読めないものはありません';
const unconfirmed = 'GitHub か外部の接続先での確認が必要な依頼が';

async function createPlace(t: TestContext): Promise<{ config: string; state: string; args: string[] }> {
  const path = await directory(t);
  const place = { config: join(path, 'sacty-v2.yaml'), state: join(path, 'state') };
  await writeFile(place.config, settings);
  return { ...place, args: ['-config', place.config, '-state', place.state, 'check', '-outstanding'] };
}

/** Writes past the application, which would need a project and an AI to get there. */
function insert(state: string, entry: Task): void {
  const db = new DatabaseSync(join(state, 'sacty-v2.db'));
  const statement = db.prepare(
    `INSERT INTO tasks(id,request_key,input_hash,state,rev,attempts,created,updated,body)
     VALUES(?,?,'',?,?,1,?,?,?)`,
  );
  const { id: key, revision, created, updated } = entry;
  statement.run(key, key, entry.state, revision, created, updated, JSON.stringify(entry));
  db.close();
}

test('a place without a task never passes for a finished one', async (t) => {
  const { args, config, state } = await createPlace(t);
  const missing = start(args);
  await refused(missing.done, /履歴がありません/);
  assert.deepEqual([missing.output, missing.opened.length, existsSync(state)], ['', 0, false]);

  // As if somebody had listed the wrong place before.
  await (await openService({ config, state })).close();
  const empty = start(args);
  await refused(empty.done, /1 件もない/);
  includes(empty.output, [`確認した保存先\u3000${state}`, '依頼　0 件']);
  assert.ok(!empty.output.includes('ありません。'));
});

test('the check fails until every open task is settled', async (t) => {
  const { args, config, state } = await createPlace(t);
  await (await openService({ config, state })).close();
  insert(state, task({ id: 'b'.repeat(32) }));
  const settled = start(args);
  await settled.done;
  includes(settled.output, ['内訳　delivered 1', clear, 'この確認では分からないもの', 'sacty-v2/']);
  assert.ok(!settled.output.includes(unconfirmed));
  // Neither the scheduler nor any other part of the service is set up.
  assert.equal(settled.opened.length, 0);

  const input = { ...task().input, issue: 7 };
  insert(state, task({ state: 'publishing', action_at: 1, github: 'example/app', input }));
  for (const json of [[], ['-json']]) {
    const open = start([...json, ...args]);
    await refused(open.done, /先に片付ける依頼が 1 件/);
    includes(open.output, [id, 'publishing', 'example/app']);
    assert.ok(!open.output.includes('在庫を直す'), 'the text of the request is not needed');
  }
});

test('a success still ends with the publications that only GitHub can confirm', async (t) => {
  const { args, config, state } = await createPlace(t);
  await (await openService({ config, state })).close();
  // As after a reconciliation that found the pull request, but no longer as a draft.
  insert(state, task({ state: 'approved', action_at: 1, github: 'example/app' }));
  const text = start(args);
  await text.done;
  includes(text.output, ['PR の作成を始めたが、確定せずに終わった　1 件', 'example/app']);
  assert.match(
    text.output.trimEnd().split('\n').at(-1) ?? '',
    /^GitHub か外部の接続先での確認が必要な依頼が 1 件あります/,
  );
  assert.ok(!text.output.includes(clear));

  const json = start(['-json', ...args]);
  await json.done;
  const { unsettled, unverified } = JSON.parse(json.output) as OutstandingReport;
  assert.deepEqual([unsettled, unverified], [0, 1]);
});

test('the check for open tasks stays with the operator of the service', async () => {
  const remote = ['-server', 'http://127.0.0.1:9', '-access-ref', 'env:SACTY_TEST_UNSET'];
  await refused(start([...remote, 'check', '-outstanding']).done, /遠隔 CLI では使えない/);
  await refused(start(['check', '-outstanding', 'extra']).done, /余分な引数/);
});

const report = (tasks: OutstandingTask[], parts: Partial<OutstandingReport> = {}): OutstandingReport => ({
  place: '/srv/state',
  shared: false,
  total: 300,
  states: {},
  unsettled: tasks.length,
  unverified: tasks.filter(({ concerns }) => concerns.includes('earlier')).length,
  tasks,
  ...parts,
});

const open = (parts: Partial<OutstandingTask>): OutstandingTask => ({
  id,
  revision: 5,
  state: 'delivered',
  concerns: [],
  project: 'app',
  title: '出庫',
  backend: 'local',
  issue: 0,
  ...parts,
});

test('each task tells what to compare, the most urgent ones first', () => {
  const branch = `feat/issue-7-sacty-${'a'.repeat(16)}`;
  const lines = outstandingLines(
    report([
      open({ state: 'queued', concerns: ['queued', 'earlier'], issue: 7, github: 'example/app' }),
      open({ state: 'cleaning', concerns: ['environment'], containers: ['sacty-v2-1'], after: 'queued' }),
      open({ concerns: ['page'], page: { target: 'guide', edition: 'e1' } }),
      { id, revision: 2, state: 'running', concerns: ['damaged'] },
      open({ state: 'publishing', concerns: ['pull'], issue: 7, github: 'example/app' }),
      open({ state: 'approved', concerns: ['waiting'] }),
    ]),
  );
  const rows = lines.filter((line) => line.startsWith(`  ${id}`)).map((line) => line.split('\u3000'));
  assert.deepEqual(rows, [
    [`  ${id}`, 'r5', 'publishing', 'example/app', branch, 'app', '出庫'],
    [`  ${id}`, 'r5', 'delivered', 'guide', '資料版 e1', 'app', '出庫'],
    [`  ${id}`, 'r2', 'running', `feat/issue-*-sacty-${'a'.repeat(16)}`],
    [`  ${id}`, 'r5', 'cleaning', '実行先 local', 'sacty-v2-1', '片付けた後は queued', 'app', '出庫'],
    [`  ${id}`, 'r5', 'queued', 'app', '出庫'],
    [`  ${id}`, 'r5', 'queued', 'example/app', branch, 'app', '出庫'],
    [`  ${id}`, 'r5', 'approved', 'app', '出庫'],
  ]);
  includes(lines.join('\n'), ['reconcile ID -rev N', 'page-reconcile', 'cleanup ID', '読めない 1']);
  // One that waits for nobody would write to GitHub after the next start.
  includes(lines.join('\n'), ['ready で PR 方式の依頼は、up、serve、work のいずれかを起動すると']);
  // A revision keeps its pull request, and the two methods go back to different states.
  includes(lines.join('\n'), ['approved（PR 方式では ready）へ戻っても', '別の PR は作らず、版を show ID で']);
  // Neither state can be paused, and the publisher has none of the names that a task records.
  includes(lines.join('\n'), ['cleaning と stopping には pause を使えません', '--filter volume=/auth']);
  assert.ok(lines.at(-1)?.startsWith(`${unconfirmed} 1 件`), 'also while other tasks are open');
});

test('a long section tells how many tasks it leaves out', () => {
  const tasks = Array.from({ length: 53 }, () => open({ state: 'queued', concerns: ['queued'] }));
  const lines = outstandingLines(report(tasks));
  assert.equal(lines.filter((line) => line.startsWith(`  ${id}`)).length, 50);
  includes(lines.join('\n'), ['実行待ち　53 件', 'ほか 3 件。-json check -outstanding で全件']);
});

test('a shared journal cannot tell whether another host still waits', () => {
  const waiting = '順番を待っている serve';
  assert.ok(!outstandingLines(report([])).join('\n').includes(waiting));
  includes(outstandingLines(report([], { place: '共有 DB（postgres）', shared: true })).join('\n'), [waiting]);
});

test('active schedules and unresolved effects never get a clean bill of health', () => {
  const activeRules = [{ kind: 'schedule' as const, id: 'r1', revision: 4 }];
  const rule = outstandingLines(report([], { activeRules })).join('\n');
  includes(rule, ['有効な自動受付・定期予定', 'intake-action', 'r1', 'r4']);
  assert.ok(!rule.includes(clear));
  const tasks = [open({ concerns: ['review', 'append', 'operation', 'notify', 'notification', 'unchecked'] })];
  const advice = outstandingLines(report(tasks, { unverified: 1 })).join('\n');
  includes(advice, [
    'review-reconcile',
    'repair-append',
    'operation-decision',
    '送信待ち',
    'jira-report',
    'GitHub か外部の接続先',
  ]);
  assert.ok(!advice.includes(clear));
});
