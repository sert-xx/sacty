// Registers requests through the real proxy, acts on them, and checks who the
// record names for both. test.sh runs "register", replaces the control process,
// and runs "reopen".
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import type { OutgoingHttpHeaders } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import { askProvider, field, login, logout, origin, textField, waitForServices } from './browser.ts';
import type { Browser, Creator, Person, Reply } from './browser.ts';

interface Registered {
  id: string;
  creator: Creator;
  /** The events of the history that come from people, in order. */
  acts: unknown[];
}

interface Action {
  kind: string;
  mode?: string;
  note: string;
}

const saved = '/run/state/tasks.json';
// Both people send exactly the same request with the same key.
const key = 'same-key';
const title = '在庫の数え方を確認する';
const request = { project: 'notes', mode: 'ask', title, request: '合成の依頼です。' };
const correction: Action = { kind: 'redirect', mode: 'ask', note: '返品した分も数に含めてください' };
const cancellation: Action = { kind: 'cancel', note: '数え方が決まったので不要です' };

function expectStatus(reply: Reply, status: number): void {
  // The body of a failure is written for people and contains no credential.
  const problem = `応答が ${status} ではなく ${reply.status} です: ${reply.body.slice(0, 300)}`;
  assert.equal(reply.status, status, problem);
}

function listField(value: unknown, name: string): unknown[] {
  const found = field(value, name);
  assert.ok(Array.isArray(found), `${name} が一覧ではありません`);
  return found;
}

/** Names nobody by itself. Only the login of the browser tells who sends it. */
function post(
  browser: Browser,
  path: string,
  value: unknown,
  headers: OutgoingHttpHeaders = {},
): Promise<Reply> {
  return browser.send(new URL(path, origin), {
    method: 'POST',
    headers: { ...headers, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
}

/** Like the console, names the person for whom the page was opened. */
function openedBy({ creator }: Person): OutgoingHttpHeaders {
  return { 'If-Sacty-Actor': creator.id };
}

/** Claims to be this person in the headers that only the proxy may write. */
function forge({ subject }: Person): OutgoingHttpHeaders {
  return { 'X-Sacty-Subject': subject, 'X-Sacty-Name': 'forged' };
}

function create(browser: Browser, page: Person, headers: OutgoingHttpHeaders = {}): Promise<Reply> {
  return post(browser, '/api/tasks', request, { ...headers, ...openedBy(page), 'Idempotency-Key': key });
}

async function register(browser: Browser, person: Person, headers?: OutgoingHttpHeaders): Promise<Registered> {
  const { creator } = person;
  const reply = await create(browser, person, headers);
  expectStatus(reply, 201);
  const task: unknown = JSON.parse(reply.body);
  assert.deepEqual(field(task, 'created_by'), creator, '作成者がログインした本人ではありません');
  return { id: textField(task, 'id'), creator, acts: [] };
}

async function readTask(browser: Browser, id: string): Promise<unknown> {
  const reply = await browser.send(new URL(`/api/tasks/${id}`, origin));
  expectStatus(reply, 200);
  return JSON.parse(reply.body);
}

/**
 * The events that name a person, or tell that the name is missing. Neither the
 * registration nor a step of the scheduler may be among them.
 */
function actsOf(detail: unknown): unknown[] {
  return listField(detail, 'history').filter((event) => field(event, 'by') !== undefined);
}

/**
 * There is no image for the work here, so the scheduler stops every request. Only
 * then can a request be corrected, and its revision no longer changes by itself.
 */
async function waitForPerson(browser: Browser, id: string): Promise<unknown> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const detail = await readTask(browser, id);
    if (listField(detail, 'actions').includes(correction.kind)) return detail;
    if (Date.now() > deadline) throw new Error('依頼が、人の操作を待つ状態になりません');
    await delay(100);
  }
}

/** Acts as the person who has logged in, while the request claims to come from someone else. */
async function act(
  browser: Browser,
  { person, other }: { person: Person; other: Person },
  task: Registered,
  action: Action,
): Promise<void> {
  const path = `/api/tasks/${task.id}/actions`;
  const revision = field(field(await waitForPerson(browser, task.id), 'task'), 'revision');
  const body = { ...action, revision };
  // If one of these were stored, the revision would no longer fit the last request.
  expectStatus(await post(browser, path, { ...body, by: other.creator }), 400);
  expectStatus(await post(browser, path, body, openedBy(other)), 412);
  expectStatus(await post(browser, path, body, forge(other)), 200);

  const added = actsOf(await readTask(browser, task.id)).at(-1);
  assert.equal(textField(added, 'kind'), action.kind, '操作が履歴にありません');
  assert.ok(textField(added, 'detail').endsWith(action.note), '操作に付けた補足が履歴にありません');
  assert.deepEqual(field(added, 'by'), person.creator, '操作した人がログインした本人ではありません');
  task.acts.push(added);
}

async function expectTask(browser: Browser, { id, creator, acts }: Registered): Promise<void> {
  const detail = await readTask(browser, id);
  const task = field(detail, 'task');
  assert.equal(textField(task, 'id'), id);
  assert.equal(textField(field(task, 'input'), 'title'), title);
  assert.deepEqual(field(task, 'created_by'), creator, '保存した作成者が変わりました');
  assert.deepEqual(actsOf(detail), acts, '操作した人の履歴が、行った操作と違います');
}

/** The person sees these tasks and no other, whoever registered them. */
async function expectTasks(browser: Browser, expected: readonly Registered[]): Promise<void> {
  const reply = await browser.send(new URL('/api/tasks', origin));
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
  await expectTasks(browser, [own]);

  await logout(browser);
  await login('second', browser);
  // A page that the first person left open still sends for that person.
  expectStatus(await create(browser, first), 412);
  await expectTasks(browser, [own]);

  const other = await register(browser, second, forge(first));
  assert.notEqual(other.id, own.id, '同じキーで、ほかの人の依頼を受け取りました');
  await expectTasks(browser, [own, other]);

  // The creator does not tell who acts, because everyone may act on every request.
  await act(browser, { person: second, other: first }, own, correction);
  await expectTasks(browser, [own, other]);
  await writeFile(saved, JSON.stringify([own, other]));
}

/** Only the database still knows the tasks and what people did with them. */
async function reopenBoth(first: Person, second: Person): Promise<void> {
  const rows: unknown = JSON.parse(await readFile(saved, 'utf8'));
  const restore = (index: string, { creator }: Person): Registered => {
    const row = field(rows, index);
    return { id: textField(row, 'id'), creator, acts: listField(row, 'acts') };
  };
  const own = restore('0', first);
  const other = restore('1', second);
  const people = [
    { connector: 'first', person: first, other: second, task: own },
    { connector: 'second', person: second, other: first, task: other },
  ];
  for (const { connector, task, ...pair } of people) {
    const browser = await login(connector);
    await expectTasks(browser, [own, other]);
    const again = await register(browser, pair.person);
    assert.equal(again.id, task.id, '再起動の後に、同じ依頼を二重に受け付けました');
    // The first task then has an operation of each person, one from before the restart.
    await act(browser, pair, task, cancellation);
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
  console.log('Operation: another person, claimed identity refused, creator unchanged OK');
} else if (phase === 'reopen') {
  await reopenBoth(first, second);
  console.log('Restart: both people read both tasks, creators, keys and operations kept OK');
} else {
  throw new Error('register か reopen を指定してください');
}
