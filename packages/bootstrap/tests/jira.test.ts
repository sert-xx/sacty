import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { join } from 'node:path';
import type { Jira } from '@sacty/application/ports';
import type { Ticket, JiraSubscription } from '@sacty/contracts/automation';
import { loadSettings } from '../src/settings.js';
import {
  advance,
  connect,
  createPlace,
  createWorker,
  openWith,
  workerSettings,
  visitor,
} from './worker-support.js';
import { place, definition, url } from './registered-support.js';

const connection = `jira:
  tickets:
    edition: cloud
    url: https://tracker.example.test/jira/
    email: demo@example.test
    token: env:DEMO_JIRA
    projects: [shop, stock]
    spaces: [SHOP]
    report: true
`;
const request = { site: 'tickets', ticket: 'SHOP-7', project: 'shop' };
const subscription: JiraSubscription = {
  kind: 'jira',
  project: 'shop',
  site: 'tickets',
  space: 'SHOP',
  actors: ['author'],
  label: 'approved',
};
function issues() {
  const ticket: Ticket = {
    id: '123',
    key: request.ticket,
    url: 'https://tracker.example.test/jira/browse/SHOP-7',
    author: 'author',
    title: '調査',
    request: '数量の単位は何ですか',
    updated: 300,
    criteria: ['在庫を保つ'],
  };
  const state = { ticket, posts: [] as string[], refused: false, visible: true, actor: 'reporter' };
  const jira: Jira = {
    search: async () => [
      {
        ...ticket,
        actor: ticket.author,
        at: ticket.updated,
        eligible: true,
        fingerprint: 'event-' + ticket.updated,
      },
    ],
    read: async () => structuredClone(ticket),
    actor: async () => state.actor,
    find: async (_site, id, message, actor) =>
      id === '123' && actor === 'reporter' && state.visible && state.posts.includes(message)
        ? '1345'
        : undefined,
    post: async (_site, id, message) => {
      assert.equal(id, '123');
      if (state.refused) throw Object.assign(new Error('rejected'), { code: 'refused' });
      state.posts.push(message);
      throw new Error('lost response');
    },
  };
  return { jira, state };
}
async function fixture(t: TestContext, project = 'source: notes') {
  const { paths } = await createPlace(
    t,
    workerSettings
      .replace('orchestration: false', 'orchestration: true')
      .replace('path: ./shop, checks: [[node, --test]]', project) + connection,
  );
  const { jira, state } = issues();
  const worker = createWorker();
  worker.answer = () => ({
    response: {
      reason: '調査の依頼',
      answer: '数量を表示します。',
      evidence: [],
      assumptions: [],
      unknowns: ['コードは未確認です'],
    },
  });
  const clock = { now: Date.now() };
  const open = () => openWith(paths, worker.backend, { jira, now: () => clock.now });
  const { service, close } = await open();
  t.after(close);
  return { open, service, state, clock };
}
test('manual and automatic import keep the issue id through a move and never opt an existing task into writes', async (t) => {
  const { service, state, open } = await fixture(t);
  const { ticket } = state;
  const preview = await service.previewSubscription(subscription);
  const auto = await service.subscribe(
    { subscription, preview: preview.digest, past: [preview.matches[0].fingerprint] },
    visitor,
  );
  await assert.rejects(
    service.importTicket({ ...request, ticket: 'https://wrong.example.net/browse/SHOP-7' }, visitor),
  );
  await assert.rejects(service.importTicket({ ...request, project: 'unknown' }, visitor));
  const [inbox, manual] = await Promise.all([
    service.poll(),
    service.importTicket({ ...request, ticket: ticket.url }, visitor),
  ]);
  assert.ok('task' in manual);
  assert.equal(inbox.rules[0].latest, manual.task.id, inbox.rules[0].problem);
  assert.equal(inbox.rules[0].id, auto.id);
  assert.doesNotMatch(JSON.stringify(inbox), /env:DEMO_JIRA|demo@example/);
  assert.equal(manual.task.origin?.ticket?.author, 'author');
  assert.equal(manual.task.origin?.ticket?.id, ticket.id);
  ticket.title = 'Changed';
  ticket.request = 'New body';
  ticket.key = 'SHOP-8';
  const updated = await service.importTicket({ ...request, ticket: ticket.key, report: true }, visitor);
  assert.ok('task' in updated);
  assert.equal(updated.task.id, manual.task.id);
  const detail = await service.detail(manual.task.id);
  assert.equal(detail.source_edit?.request, 'New body');
  assert.notEqual(detail.task.input.request, ticket.request);
  assert.equal((await service.list(20)).length, 1);
  const delivered = await advance(open, manual.task.id);
  assert.equal(delivered.state, 'delivered', JSON.stringify(delivered.problem));
  await assert.rejects(service.confirmReport(delivered.id, delivered.revision, visitor));
  await service.poll();
  assert.equal(state.posts.length, 0);
});
test('lost notification is reconciled by stable issue and actor without repeating a write', async (t) => {
  const { service, open, state } = await fixture(t);
  const result = await service.importTicket({ ...request, report: true }, visitor);
  assert.ok('task' in result);
  const id = result.task.id;
  await assert.rejects(service.confirmReport(id, result.task.revision, visitor));
  const ready = await advance(open, id);
  assert.equal(ready.state, 'delivered', JSON.stringify(ready.problem));
  state.visible = false;
  const peer = await open();
  t.after(peer.close);
  await Promise.all([service.poll(), peer.service.poll()]);
  assert.equal(state.posts.length, 1);
  const unknown = await service.get(id);
  assert.equal(unknown.jira_report?.status, 'unknown');
  state.actor = 'another-account';
  await assert.rejects(service.confirmReport(id, unknown.revision, visitor), /アカウント/);
  state.visible = true;
  state.actor = 'reporter';
  await peer.service.poll();
  const sent = await service.get(id);
  assert.equal(sent.jira_report?.status, 'sent');
  assert.equal(sent.jira_report?.id, '1345');
  await service.poll();
  assert.equal(state.posts.length, 1);
});
test('only a human can retry a refused result, without re-running the task', async (t) => {
  const { service, state, open } = await fixture(t);
  const result = await service.importTicket({ ...request, report: true }, visitor);
  assert.ok('task' in result);
  const { id, runs } = await advance(open, result.task.id);
  state.refused = true;
  await service.poll();
  const refused = await service.get(id);
  assert.equal(refused.jira_report?.status, 'refused');
  state.refused = false;
  await service.poll();
  assert.equal(state.posts.length, 0);
  const sent = await service.confirmReport(id, refused.revision, visitor);
  assert.equal(sent.jira_report?.status, 'sent');
  assert.equal(sent.runs, runs);
  assert.equal(state.posts.length, 1);
});
test('two writable targets wait for a decision pinned to this ticket and requester', async (t) => {
  const { dir, put, configure } = await place(t);
  const { shop } = await createPlace(t);
  const web = 'https://github.com/example/shop.git',
    tools = 'https://github.com/example/tools.git';
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '変更は必要最小限にする',
    'repositories.yaml': `repositories:
  web: {repository: "${web}", branch: main}
  tools: {repository: "${tools}", branch: main}
`,
  });
  await configure(
    `defaults: {backend: local}
backends: {local: {kind: docker, image: 'worker:test'}}
environments: {node: {image: 'worker:test', checks: [[node, --test]]}}
git_access:
  repositories: ["${url}", "${web}", "${tools}"]
  checkouts: {"${web}": "${shop}"}
` + connection,
  );
  const paths = { config: join(dir, 'operation.yaml'), state: join(dir, 'state') };
  const { config } = await loadSettings(paths, {
    HOME: dir,
    SACTY_PROJECTS_JSON: JSON.stringify({ stock: url }),
  });
  const { jira, state } = issues();
  const { service, close } = await connect(config, paths.state, createWorker().backend, { jira });
  t.after(close);
  const input = { ...request, project: 'stock' };
  const result = await service.importTicket(input, visitor);
  assert.ok('choice' in result);
  assert.deepEqual(result.choice.targets.sort(), ['tools', 'web']);
  assert.equal((await service.list(3)).length, 0);
  assert.equal((await service.inbox()).choices.length, 1);
  const next = { ...input, receipt: result.choice.receipt, target: 'web' };
  await assert.rejects(service.importTicket({ ...next, target: 'unknown' }, visitor));
  state.ticket.title = '別の依頼';
  await assert.rejects(service.importTicket(next, visitor), /更新/);
  state.ticket.title = '調査';
  const chosen = await service.importTicket(next, { ...visitor, id: 'operator' });
  assert.ok('task' in chosen);
  assert.equal(chosen.task.input.target, 'web');
  assert.equal(chosen.task.created_by?.id, visitor.id);
  assert.equal((await service.inbox()).choices.length, 0);
});

test('activation excludes old unselected issues after subsequent edits; JQL cannot exit the fixed project', async (t) => {
  const { state, service, clock } = await fixture(t);
  for (const query of ['status=Open) OR (project=OTHER', 'x = 2 ORDER BY updated', 'text ~ "abc'])
    await assert.rejects(service.previewSubscription({ ...subscription, query }), /JQL/);
  const preview = await service.previewSubscription({
    ...subscription,
    query: "status in (Open, 'New') AND text ~ '()'",
  });
  assert.equal(preview.matches.length, 1);
  const initial = await service.previewSubscription(subscription);
  await service.subscribe({ subscription, preview: initial.digest }, visitor);
  state.ticket.updated = ++clock.now;
  state.ticket.request += '\nnew comment';
  await service.poll();
  assert.equal((await service.list(3)).length, 0);
  const ticket = await service.importTicket(request, visitor);
  assert.ok('task' in ticket);
});
test('long descriptions show an omission instead of a permanent intake failure', async (t) => {
  const { state, service } = await fixture(t);
  state.ticket.title = '🐟'.repeat(200);
  state.ticket.criteria = Array.from({ length: 6 }, (_, i) => '数量' + i);
  state.ticket.request =
    state.ticket.url + '\n' + state.ticket.criteria.join('\n') + '\n' + '長文'.repeat(10000);
  const result = await service.importTicket(request, visitor);
  assert.ok('task' in result);
  assert.equal(result.task.origin?.shortened, true);
  assert.equal([...result.task.input.title].length, 180);
  assert.match(result.task.input.request, /数量5[\s\S]*省略/);
  await service.importTicket(request, visitor);
  assert.equal((await service.detail(result.task.id)).source_edit, undefined);
});
test('an explicit resend first looks for a delayed receipt and never repeats a visible notification', async (t) => {
  const { service, open, state, clock } = await fixture(t);
  const result = await service.importTicket({ ...request, report: true }, visitor);
  assert.ok('task' in result);
  const id = result.task.id;
  await advance(open, id);
  state.visible = false;
  await service.poll();
  const unknown = await service.get(id);
  await assert.rejects(service.confirmReport(id, unknown.revision, visitor, undefined, true), /10分/);
  clock.now += 610000;
  state.visible = true;
  const done = await service.confirmReport(id, unknown.revision, visitor, undefined, true);
  assert.equal(done.jira_report?.status, 'sent');
  assert.equal(state.posts.length, 1);
});

test('re-registering a rule can explicitly include earlier excluded tickets and does not duplicate a rule', async (t) => {
  const { service } = await fixture(t);
  const preview = await service.previewSubscription(subscription);
  const input = { subscription, preview: preview.digest };
  await service.subscribe(input, visitor);
  assert.equal((await service.poll()).rules[0].latest, undefined);
  await service.subscribe({ ...input, past: [preview.matches[0].fingerprint] }, visitor);
  const active = await service.poll();
  assert.equal(active.rules.length, 1);
  assert.ok(active.rules[0].latest);
  assert.equal((await service.list(2)).length, 1);
});

test('a backfill selection cannot silently import a newer version', async (t) => {
  const { service, state, clock } = await fixture(t);
  const preview = await service.previewSubscription(subscription);
  await service.subscribe(
    { subscription, preview: preview.digest, past: [preview.matches[0].fingerprint] },
    visitor,
  );
  state.ticket.request = 'updated while the scan was pending';
  state.ticket.updated = ++clock.now;
  const changed = await service.poll();
  assert.equal(changed.rules[0].latest, undefined);
  assert.match(changed.rules[0].history[0].detail, /再確認/);
  state.ticket.updated = ++clock.now;
  await service.poll();
  assert.equal((await service.list(10)).length, 0);
  const fresh = await service.previewSubscription(subscription);
  await service.subscribe(
    { subscription, preview: fresh.digest, past: [fresh.matches[0].fingerprint] },
    visitor,
  );
  const accepted = await service.poll();
  assert.ok(accepted.rules[0].latest);
  assert.equal((await service.list(10)).length, 1);
});
