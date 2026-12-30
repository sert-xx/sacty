// Registers requests through the real proxy and checks to whom they belong.
// test.sh runs "register", replaces the control process, and runs "reopen".
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import type { OutgoingHttpHeaders } from 'node:http';

import { askProvider, field, login, logout, origin, textField, waitForServices } from './browser.ts';
import type { Browser, Creator, Person, Reply } from './browser.ts';

interface Registered {
  id: string;
  creator: Creator;
}

const tasks = new URL('/api/tasks', origin);
const saved = '/run/state/tasks.json';
// Both people send exactly the same request with the same key.
const key = 'same-key';
const title = '在庫の数え方を確認する';
const body = JSON.stringify({ project: 'notes', mode: 'ask', title, request: '合成の依頼です。' });

function expectStatus(reply: Reply, status: number): void {
  // The body of a failure is written for people and contains no credential.
  const problem = `応答が ${status} ではなく ${reply.status} です: ${reply.body.slice(0, 300)}`;
  assert.equal(reply.status, status, problem);
}

/** Like the console, names the person for whom the page was opened. */
function create(browser: Browser, page: Person, headers: OutgoingHttpHeaders = {}): Promise<Reply> {
  return browser.send(tasks, {
    method: 'POST',
    headers: {
      ...headers,
      Origin: origin,
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      'If-Sacty-Actor': page.creator.id,
    },
    body,
  });
}

async function register(browser: Browser, person: Person, headers?: OutgoingHttpHeaders): Promise<Registered> {
  const { creator } = person;
  const reply = await create(browser, person, headers);
  expectStatus(reply, 201);
  const task: unknown = JSON.parse(reply.body);
  assert.deepEqual(field(task, 'created_by'), creator, '作成者がログインした本人ではありません');
  const registered = { id: textField(task, 'id'), creator };
  await expectTask(browser, registered);
  return registered;
}

async function expectTask(browser: Browser, { id, creator }: Registered): Promise<void> {
  const reply = await browser.send(new URL(`/api/tasks/${id}`, origin));
  expectStatus(reply, 200);
  const task = field(JSON.parse(reply.body), 'task');
  assert.equal(textField(task, 'id'), id);
  assert.equal(textField(field(task, 'input'), 'title'), title);
  assert.deepEqual(field(task, 'created_by'), creator, '保存した作成者が変わりました');
}

/** The person sees these tasks and no other, whoever registered them. */
async function expectTasks(browser: Browser, expected: readonly Registered[]): Promise<void> {
  const reply = await browser.send(tasks);
  expectStatus(reply, 200);
  const rows: unknown = JSON.parse(reply.body);
  assert.ok(Array.isArray(rows), '一覧の形式が不正です');
  const found = new Map(rows.map((row: unknown) => [textField(row, 'id'), field(row, 'created_by')]));
  assert.equal(rows.length, expected.length, '依頼の件数が登録した数と違います');
  assert.deepEqual(found, new Map(expected.map(({ id, creator }) => [id, creator])));
  for (const task of expected) await expectTask(browser, task);
}

/** Two people use one browser, one after the other. */
async function registerBoth(first: Person, second: Person): Promise<void> {
  const browser = await login('first');
  const own = await register(browser, first);
  const again = await register(browser, first);
  assert.equal(again.id, own.id, '同じ依頼を二重に受け付けました');

  await logout(browser);
  await login('second', browser);
  // A page that the first person left open still sends for that person.
  expectStatus(await create(browser, first), 412);
  await expectTasks(browser, [own]);

  const forged = { 'X-Sacty-Subject': first.subject, 'X-Sacty-Name': 'forged' };
  const other = await register(browser, second, forged);
  assert.notEqual(other.id, own.id, '同じキーで、ほかの人の依頼を受け取りました');
  await expectTasks(browser, [own, other]);
  await writeFile(saved, JSON.stringify([own.id, other.id]));
}

/** Only the database still knows the tasks. */
async function reopenBoth(first: Person, second: Person): Promise<void> {
  const ids: unknown = JSON.parse(await readFile(saved, 'utf8'));
  const own = { id: textField(ids, '0'), creator: first.creator };
  const other = { id: textField(ids, '1'), creator: second.creator };
  const people = [
    { connector: 'first', person: first, task: own },
    { connector: 'second', person: second, task: other },
  ];
  for (const { connector, person, task } of people) {
    const browser = await login(connector);
    await expectTasks(browser, [own, other]);
    const again = await register(browser, person);
    assert.equal(again.id, task.id, '再起動の後に、同じ依頼を二重に受け付けました');
    await expectTasks(browser, [own, other]);
  }
}

const phase = process.argv[2];
await waitForServices();
const first = await askProvider('first');
const second = await askProvider('second');
if (phase === 'register') {
  await registerBoth(first, second);
  console.log('Tasks: creator, repeated request, change of person, outdated page, same key OK');
} else if (phase === 'reopen') {
  await reopenBoth(first, second);
  console.log('Restart: both people read both tasks, creators and keys kept OK');
} else {
  throw new Error('register か reopen を指定してください');
}
