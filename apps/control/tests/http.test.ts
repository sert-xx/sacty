import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import { StoreError } from '@sacty/contracts/store';
import type { Creator } from '@sacty/contracts/task';

import { maxBody } from '../src/http/request.js';
import {
  admin,
  local,
  localHeaders,
  loginHeaders,
  oidc,
  recorder,
  service,
  start,
  token,
} from './http/support.js';
import type { Exchange, Headers } from './http/support.js';

const id = '1'.repeat(32);
const ref = `${id}@3`;
const creator: Creator = { id: 'local', name: 'ローカル利用者', source: 'local' };
const adminHeaders: Headers = { ...localHeaders, 'X-Kouba-Admin': admin };

// The bodies have the form that the console sends.
const input = {
  project: 'stock',
  mode: 'quick',
  context: '',
  backend: 'local',
  allowed_paths: [],
  title: '在庫を超える出庫で残数が負になる',
  request: '残数の下限を 0 にしてください。',
  criteria: ['在庫より多く出庫した場合は 0 を返す'],
};
const imported = {
  project: 'stock',
  target: 'web',
  issue_url: 'https://github.com/example/warehouse/issues/42',
  preview: 'c'.repeat(64),
};
const brief = { goal: '目的', criteria: ['条件'], approach: ['方針'], excludes: [], question: '' };
const inspect = { project: 'stock', target: 'web', url: 'https://code.example.org/team/warehouse/pull/12' };
const scheduled = {
  kind: 'schedule',
  project: 'stock',
  mode: 'research',
  title: '棚卸し',
  request: '在庫を調べる',
  calendar: { frequency: 'weekly', zone: 'Asia/Tokyo', time: '09:00', weekday: 1 },
};
const recurring = { subscription: scheduled, preview: 'plan' };
const intake = {
  subscription: {
    kind: 'github',
    project: 'stock',
    event: 'pr-label',
    match: 'review',
    actors: ['reviewer'],
    post: true,
  },
  preview: 'review',
  past: ['selected'],
};
const suspend = { id: 'registration', revision: 4, action: 'pause' };
const ticket = { site: 'work', project: 'stock', ticket: 'SKU-3', report: true };
const finding = { revision: 9, selected: ['verified'] };
const append = { revision: 8, digest: 'a'.repeat(64) };
const approve = { kind: 'approve', note: '', revision: 2, brief };
const amend = { kind: 'amend', note: '', revision: 4, criterion: '条件', replace: 1, implement_now: true };
const feedback = { revision: 4, ref: 'check-1', mode: 'watch', reason: '再発を確認' };
const recipients = [{ provider: 'codex', auth: 'subscription' }];
const shown = { ...input, recipients };
const learn = { revision: 4, ref: 'decision-1', note: '', recipients };
const lookup = { ref: 'check-1', diff: true };
const edit = { profile: 'team', layer: 'team', commit: 'a'.repeat(40), file: 'rules.md', text: '本文' };
const knowledge = { revision: 4, layer: 'team', name: 'stock', preview: 'b'.repeat(64) };
const release = { revision: 4, edition: 'e'.repeat(20), stopped: true, absent: true };

test('every operation of the console reaches the service with its input', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  const cases: [string, unknown, number, unknown[]][] = [
    ['GET /api/projects/stock/survey', undefined, 200, ['survey', 'stock', undefined, undefined]],
    [
      'GET /api/projects/stock/survey?target=&backend=',
      undefined,
      200,
      ['survey', 'stock', undefined, undefined],
    ],
    ['GET /api/projects/stock/survey?target=web', undefined, 200, ['survey', 'stock', 'web', undefined]],
    ['GET /api/projects/stock/survey?backend=edge', undefined, 200, ['survey', 'stock', undefined, 'edge']],
    ['GET /api/contexts/team?project=stock', undefined, 200, ['projectContext', 'stock', 'team']],
    ['GET /api/contexts/team', undefined, 200, ['projectContext', '', 'team']],
    ['GET /api/projects/stock/github?target=web', undefined, 200, ['diagnoseRepository', 'stock', 'web']],
    ['GET /api/inbox', undefined, 200, ['inbox']],
    ['POST /api/admin/intake/preview', intake.subscription, 200, ['previewSubscription', intake.subscription]],
    ['POST /api/intake/preview', scheduled, 200, ['previewSubscription', scheduled]],
    ['POST /api/schedules', recurring, 200, ['subscribe', recurring, creator]],
    ['POST /api/admin/intake', intake, 200, ['subscribe', intake, creator]],
    ['POST /api/intake/action', suspend, 200, ['changeRule', suspend, creator, 'schedule']],
    ['POST /api/admin/intake/action', suspend, 200, ['changeRule', suspend, creator]],
    ['POST /api/intake/poll', {}, 200, ['poll']],
    ['POST /api/jira', ticket, 200, ['importTicket', ticket, creator]],
    [`POST /api/tasks/${id}/jira-report`, { revision: 8 }, 200, ['confirmReport', id, 8, creator]],
    [`POST /api/tasks/${id}/issue-retry`, { revision: 7 }, 200, ['retryIssue', id, 7, creator]],
    ['POST /api/reviews', inspect, 200, ['reviewPull', inspect, creator]],
    [`POST /api/tasks/${id}/review-post`, finding, 200, ['postReview', id, finding, creator]],
    [`POST /api/tasks/${id}/review-refresh`, { revision: 6 }, 200, ['refreshReview', id, 6, creator]],
    [`POST /api/tasks/${id}/review-reconcile`, { revision: 7 }, 200, ['reconcileReview', id, 7, creator]],
    [`POST /api/tasks/${id}/review-repair`, finding, 200, ['repairPull', id, finding, creator]],
    [`POST /api/tasks/${id}/repair-append`, append, 200, ['appendRepair', id, 8, append.digest, creator]],
    ['GET /api/tasks', undefined, 200, ['rows', 500]],
    ['GET /api/older-tasks', undefined, 200, ['olderRows', undefined, undefined]],
    [
      `GET /api/older-tasks?updated=1700000000000&id=${id}`,
      undefined,
      200,
      ['olderRows', { updated: 1_700_000_000_000, id }, undefined],
    ],
    [
      `GET /api/older-tasks?group=attention&updated=0&id=${id}`,
      undefined,
      200,
      ['olderRows', { updated: 0, id }, 'attention'],
    ],
    ['POST /api/tasks', input, 201, ['create', input, 'request-1', creator]],
    ['POST /api/tasks', imported, 201, ['create', imported, 'request-1', creator]],
    ['POST /api/tasks', shown, 201, ['create', shown, 'request-1', creator]],
    [`GET /api/tasks/${id}`, undefined, 200, ['detail', id]],
    [`POST /api/tasks/${id}/actions`, approve, 200, ['act', id, approve, creator]],
    [`POST /api/tasks/${id}/actions`, amend, 200, ['act', id, amend, creator]],
    [`GET /api/tasks/${id}/context`, undefined, 200, ['snapshotContext', id]],
    [`GET /api/tasks/${id}/context/changes`, undefined, 200, ['decisionChanges', id]],
    [`POST /api/tasks/${id}/recall`, lookup, 200, ['recall', id, lookup]],
    [`POST /api/tasks/${id}/recall`, {}, 200, ['recall', id, {}]],
    [`POST /api/tasks/${id}/feedback`, feedback, 200, ['annotate', id, feedback, creator]],
    [`POST /api/tasks/${id}/learn`, learn, 201, ['learn', id, learn, 'request-1', creator]],
    [`POST /api/tasks/${id}/pages/preview`, { target: 'guide' }, 200, ['previewPage', id, 'guide']],
    [
      `POST /api/tasks/${id}/pages/publish`,
      { target: 'guide', revision: 4, preview: 'digest' },
      200,
      ['publishPage', id, 4, 'guide', 'digest', creator],
    ],
    [
      `POST /api/tasks/${id}/pages/reconcile`,
      { revision: 4, page_id: 'page-1' },
      200,
      ['reconcilePage', id, 4, 'page-1', creator],
    ],
    [`POST /api/tasks/${id}/pages/release`, release, 200, ['releasePage', id, release, creator]],
    [`GET /api/artifacts/${encodeURIComponent(ref)}`, undefined, 200, ['artifact', '', ref]],
    [`GET /api/artifacts/${ref}`, undefined, 200, ['artifact', '', ref]],
    [
      `POST /api/artifacts/${encodeURIComponent(ref)}/sharing`,
      { revision: 4, mode: 'stop' },
      200,
      ['sharing', ref, 4, 'stop', creator],
    ],
    ['GET /api/admin/contexts/team', undefined, 200, ['contextFiles', 'team']],
    ['POST /api/admin/context-edit', edit, 200, ['editContext', edit]],
    [`POST /api/admin/tasks/${id}/knowledge`, knowledge, 200, ['proposeKnowledge', id, knowledge, creator]],
  ];
  for (const [line, body, status, call] of cases) {
    calls.length = 0;
    const reply = await send({ line, body, headers: { ...adminHeaders, 'Idempotency-Key': 'request-1' } });
    assert.deepEqual([reply.status, JSON.parse(reply.body)], [status, { id }], line);
    assert.equal(reply.headers['content-type'], 'application/json; charset=utf-8');
    assert.deepEqual(calls, [call]);
  }
});

test('a review request cannot claim a different creator, automatic posting or an arbitrary ref', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  for (const [route, body] of [
    ['intake/poll', { automatic: true }],
    ['schedules', { ...recurring, creator }],
    ['schedules', { ...recurring, subscription: { ...scheduled, mode: 'quick' } }],
    ['intake/action', { ...suspend, admin: true }],
    ['jira', { ...ticket, endpoint: 'https://elsewhere.example' }],
    ['reviews', { ...inspect, auto: true }],
    ['reviews', { ...inspect, creator }],
    ['tasks/' + id + '/review-post', { ...finding, actor: 'owner' }],
    ['tasks/' + id + '/repair-append', { ...append, ref: 'main' }],
    ['tasks/' + id + '/repair-append', { revision: 4 }],
  ] as const)
    assert.equal((await send({ line: 'POST /api/' + route, headers: localHeaders, body })).status, 400);
  assert.deepEqual(calls, []);
});

test('a patch is text, and the displayed version can be requested', async (t) => {
  const { calls, service: recorded } = recorder('--- a/x\n+++ b/x\n');
  const send = await start(t, { service: recorded });
  const read = (target: string) => send({ line: `GET /api/tasks/${id}/${target}`, headers: localHeaders });

  const diff = await read('diff?digest=abc');
  assert.deepEqual([diff.status, diff.body], [200, '--- a/x\n+++ b/x\n']);
  assert.equal(diff.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(diff.headers['content-disposition'], undefined);

  const patch = await read('patch?digest=abc');
  assert.equal(patch.headers['content-disposition'], 'attachment; filename="sacty-v2-111111111111.patch"');
  await read('patch');
  assert.deepEqual(calls, [
    ['patchAt', id, false, 'abc'],
    ['patchAt', id, true, 'abc'],
    ['patch', id, true],
  ]);
  assert.equal((await read('patch?digest=abc&digest=def')).status, 400);
});

test('a survey without a clear target tells which ones there are', async (t) => {
  const message = '対象を1件に決められません。target を指定してください。選べる対象: api、web';
  const survey = async (): Promise<never> => {
    throw new ApplicationError('scope', message);
  };
  const send = await start(t, { service: service({ survey }) });
  const line = 'GET /api/projects/stock/survey';
  const refused = await send({ line, headers: localHeaders });
  assert.deepEqual([refused.status, JSON.parse(refused.body)], [400, { error: message }]);

  const repeated = await send({ line: `${line}?target=api&target=web`, headers: localHeaders });
  assert.equal(repeated.status, 400);
  assert.match(repeated.body, /同じ条件が複数/);
});

test('a place or a group that nobody can follow is refused instead of ignored', async (t) => {
  const { calls, service: recorded } = recorder({ rows: [] });
  const send = await start(t, { service: recorded });
  for (const query of [
    'updated=1',
    `id=${id}`,
    `updated=-1&id=${id}`,
    `updated=1.5&id=${id}`,
    `updated=1e3&id=${id}`,
    `updated=9999999999999999&id=${id}`,
    'updated=1&id=%00',
    `updated=1&id=${'a'.repeat(129)}`,
    `updated=1&updated=2&id=${id}`,
    'group=waiting',
    'group=constructor',
    'group=active&group=result',
  ]) {
    const reply = await send({ line: `GET /api/older-tasks?${query}`, headers: localHeaders });
    assert.equal(reply.status, 400, query);
  }
  assert.equal((await send({ line: 'GET /api/older-tasks' })).status, 401);
  assert.deepEqual(calls, []);
});

test('requests without a key are never mistaken for a repetition', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  for (let count = 0; count < 2; count++) {
    await send({ line: 'POST /api/tasks', body: input, headers: localHeaders });
  }
  const keys = calls.map(([, , key]) => key);
  assert.equal(new Set(keys).size, 2);
  for (const key of keys) assert.match(String(key), /^[0-9a-f]{32}$/);
});

test('nothing under /api answers without the token', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  for (const target of [
    '/api',
    '/api/',
    '/api/me',
    '/api/tasks',
    `/api/tasks?token=${token}`,
    '/api/unknown',
    '/api/admin/contexts/team',
  ]) {
    const reply = await send({ line: `GET ${target}` });
    assert.equal(reply.status, 401, target);
    assert.match(reply.body, /^\{"error":"[^"]+"\}$/);
  }
  const wrong = { Authorization: 'Bearer wrong' };
  assert.equal((await send({ line: 'POST /api/tasks', body: input, headers: wrong })).status, 401);
  assert.deepEqual(calls, []);
});

test('another spelling of a path never reaches an operation', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  for (const target of [
    '/%61pi/tasks',
    '/api%2Ftasks',
    '//api/tasks',
    '/other/../api/tasks',
    '/API/tasks',
    '/api/tasks/',
    '/api//tasks',
    '/api/./tasks',
    '/api/%74asks',
    '/api/%61dmin/contexts/team',
    '/api/x/../admin/contexts/team',
    '/api/unknown',
    '/api/tasks/%2e%2e%2fadmin',
    '/api/tasks/%00',
    '/api/tasks/%ff',
    `/api/tasks/${'a'.repeat(201)}`,
  ]) {
    assert.equal((await send({ line: `GET ${target}`, headers: localHeaders })).status, 404, target);
  }
  assert.deepEqual(calls, []);
});

test('a known path tells which methods it has', async (t) => {
  const { calls, service: recorded } = recorder([]);
  const send = await start(t, { service: recorded });
  for (const [line, allowed] of [
    ['DELETE /api/tasks', 'GET, HEAD, POST'],
    ['POST /api/catalog', 'GET, HEAD'],
    [`GET /api/tasks/${id}/actions`, 'POST'],
    ['OPTIONS /api/tasks', 'GET, HEAD, POST'],
  ]) {
    const reply = await send({ line, headers: localHeaders });
    assert.deepEqual([reply.status, reply.headers.allow], [405, allowed], line);
  }
  assert.deepEqual(calls, []);
  const head = await send({ line: 'HEAD /api/tasks', headers: localHeaders });
  assert.deepEqual([head.status, head.body], [200, '']);
});

test('administration is closed to the ordinary permission', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  const disabled = await start(t, { service: recorded, settings: { ...local, admin: undefined } });
  const requests: Exchange[] = [
    { line: 'GET /api/admin/contexts/team' },
    { line: 'POST /api/admin/context-edit', body: edit },
    { line: `POST /api/admin/tasks/${id}/knowledge`, body: knowledge },
    { line: 'POST /api/admin/intake/preview', body: intake.subscription },
    { line: 'POST /api/admin/intake', body: intake },
    { line: 'POST /api/admin/intake/action', body: suspend },
    { line: 'GET /api/admin/unknown' },
  ];
  const insufficient: Headers[] = [{}, { 'X-Kouba-Admin': token }, { 'X-Kouba-Admin': [admin, admin] }];
  for (const exchange of requests) {
    for (const extra of insufficient) {
      const reply = await send({ ...exchange, headers: { ...localHeaders, ...extra } });
      assert.equal(reply.status, 403, exchange.line);
    }
    // The additional token does not replace the login.
    const alone = await send({ ...exchange, headers: { 'X-Kouba-Admin': admin } });
    assert.equal(alone.status, 401);
    assert.equal((await disabled({ ...exchange, headers: adminHeaders })).status, 403);
  }
  assert.deepEqual(calls, []);
});

test('the creator is the person who logged in, whatever the request claims', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded, settings: oidc });
  const me = await send({ line: 'GET /api/me', headers: loginHeaders('subject-1') });
  const person = JSON.parse(me.body) as Creator;
  assert.deepEqual(Object.keys(person).sort(), ['id', 'name', 'source']);
  assert.equal(person.source, 'oidc');
  assert.doesNotMatch(me.body, /subject-1|issuer|synthetic/);

  const claims = { 'X-Forwarded-User': 'subject-2', Cookie: 'user=subject-2', 'If-Sacty-Actor': person.id };
  const headers = { ...loginHeaders('subject-1'), ...claims, 'Idempotency-Key': 'request-1' };
  assert.equal((await send({ line: 'POST /api/tasks', body: input, headers })).status, 201);
  assert.deepEqual(calls, [['create', input, 'request-1', person]]);

  const claimed = { ...input, created_by: { id: 'other', name: 'Other', source: 'oidc' } };
  assert.equal((await send({ line: 'POST /api/tasks', body: claimed, headers })).status, 400);
  assert.equal(calls.length, 1);
});

test('every operation on a task belongs to the person who logged in for it', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded, settings: oidc });
  const knownAs = async (subject: string): Promise<Creator> => {
    const me = await send({ line: 'GET /api/me', headers: loginHeaders(subject) });
    return JSON.parse(me.body) as Creator;
  };
  const operations: Exchange[] = [
    { line: `POST /api/tasks/${id}/actions`, body: approve },
    { line: `POST /api/tasks/${id}/feedback`, body: feedback },
    { line: `POST /api/artifacts/${ref}/sharing`, body: { revision: 4, mode: 'stop' } },
    {
      line: `POST /api/tasks/${id}/pages/publish`,
      body: { target: 'guide', revision: 4, preview: 'digest' },
    },
    { line: `POST /api/tasks/${id}/pages/reconcile`, body: { revision: 4, page_id: '' } },
    { line: `POST /api/tasks/${id}/pages/release`, body: release },
    { line: `POST /api/admin/tasks/${id}/knowledge`, body: knowledge },
  ];
  for (const subject of ['subject-1', 'subject-2']) {
    const person = await knownAs(subject);
    const headers = { ...loginHeaders(subject), 'X-Forwarded-User': 'subject-3', 'X-Kouba-Admin': admin };
    for (const { line, body } of operations) {
      calls.length = 0;
      assert.equal((await send({ line, body, headers })).status, 200, line);
      assert.deepEqual(
        calls.map((call) => call.at(-1)),
        [person],
        line,
      );
      // The credentials and the subject end at the gate.
      assert.doesNotMatch(JSON.stringify(calls), /subject-|issuer|synthetic/);

      for (const claim of [{ by: creator }, { acts: [{ revision: 5, by: creator }] }]) {
        const claimed = await send({ line, body: { ...(body as object), ...claim }, headers });
        assert.equal(claimed.status, 400, line);
      }
      assert.equal(calls.length, 1, line);
    }
  }
  assert.notEqual((await knownAs('subject-1')).id, (await knownAs('subject-2')).id);
});

test('a request of a page that another person opened is refused', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded, settings: oidc });
  const me = await send({ line: 'GET /api/me', headers: loginHeaders('subject-1') });
  const { id: first } = JSON.parse(me.body) as Creator;
  const other = loginHeaders('subject-2');
  const requests: Exchange[] = [
    { line: 'POST /api/tasks', body: input },
    { line: `POST /api/tasks/${id}/actions`, body: approve },
    { line: 'POST /api/admin/context-edit', body: edit, headers: { 'X-Kouba-Admin': admin } },
    { line: 'GET /api/tasks' },
  ];
  for (const { headers, ...exchange } of requests) {
    for (const actor of [first, '', [first, first]]) {
      const reply = await send({ ...exchange, headers: { ...other, ...headers, 'If-Sacty-Actor': actor } });
      assert.equal(reply.status, 412, exchange.line);
      assert.equal(reply.body.includes(first), false);
    }
  }
  // It is a precondition only. It gives nobody access.
  const unproven = { Host: 'factory.test', 'If-Sacty-Actor': first };
  assert.equal((await send({ line: 'GET /api/tasks', headers: unproven })).status, 403);
  assert.deepEqual(calls, []);
});

test('ambiguous or unknown input starts nothing', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  const actions = `POST /api/tasks/${id}/actions`;
  const cases: [string, unknown][] = [
    ['POST /api/tasks', ''],
    ['POST /api/tasks', 'null'],
    ['POST /api/tasks', '[]'],
    ['POST /api/tasks', '{}'],
    ['POST /api/tasks', '{"project":"stock"}{}'],
    ['POST /api/tasks', '{"project":"stock","project":"other"}'],
    ['POST /api/tasks', '{"project":"stock","Project":"other"}'],
    ['POST /api/tasks', '\ufeff{"project":"stock"}'],
    ['POST /api/tasks', Buffer.from([0x7b, 0xff, 0x7d])],
    ['POST /api/tasks', { ...input, checks: [['id']] }],
    ['POST /api/tasks', { ...input, study: { ref: 'decision-1' } }],
    ['POST /api/tasks', { ...input, mode: 'deploy' }],
    ['POST /api/tasks', { ...input, criteria: '条件' }],
    ['POST /api/tasks', { ...input, issue: 1.5 }],
    ['POST /api/tasks', { ...input, title: null }],
    ['POST /api/tasks', { ...input, target: ['web'] }],
    ['POST /api/tasks', { ...imported, issue_url: 42 }],
    ['POST /api/tasks', { ...imported, preview: null }],
    ['POST /api/tasks', { ...imported, issue_author: creator }],
    ['POST /api/tasks', { ...input, recipients: null }],
    ['POST /api/tasks', { ...input, recipients: [{ provider: 'codex' }] }],
    ['POST /api/tasks', { ...input, recipients: [{ provider: 'other', auth: 'api-key' }] }],
    [actions, { state: 'approved', kind: 'publish', revision: 1 }],
    [actions, { kind: 'accept' }],
    [actions, { kind: 'merge', revision: 1 }],
    [actions, { ...approve, brief: { ...brief, approved: true } }],
    [`POST /api/tasks/${id}/recall`, { ref: 'check-1', limit: 100 }],
    [`POST /api/tasks/${id}/feedback`, { ...feedback, mode: 'approve' }],
    [`POST /api/tasks/${id}/learn`, { ...learn, project: 'other' }],
    [`POST /api/tasks/${id}/pages/publish`, { target: 'guide', revision: 4, preview: 'x', url: 'x' }],
    [`POST /api/tasks/${id}/pages/release`, { ...release, absent: undefined }],
    [`POST /api/tasks/${id}/pages/release`, { ...release, stopped: 'true' }],
    [`POST /api/tasks/${id}/pages/release`, { ...release, publish: true }],
    [`POST /api/artifacts/${ref}/sharing`, { revision: 4, mode: 'delete' }],
    ['POST /api/admin/context-edit', { ...edit, path: '/etc' }],
    [`POST /api/admin/tasks/${id}/knowledge`, { ...knowledge, repository: 'other/rules' }],
  ];
  for (const [line, body] of cases) {
    const reply = await send({ line, body, headers: adminHeaders });
    assert.equal(reply.status, 400, `${line} ${JSON.stringify(body)}`);
    assert.deepEqual(JSON.parse(reply.body), { error: '入力の項目と形式を確認してください' });
  }
  assert.deepEqual(calls, []);
});

test('the type, the size and the key of a request are limited', async (t) => {
  const { calls, service: recorded } = recorder({ id });
  const send = await start(t, { service: recorded });
  const create = (headers: Headers, body: unknown = input) =>
    send({ line: 'POST /api/tasks', body, headers: { ...localHeaders, ...headers } });
  const json = 'application/json';
  for (const type of ['text/plain', 'application/jsonp', '', [json, json]]) {
    assert.equal((await create({ 'Content-Type': type })).status, 415, String(type));
  }
  for (const key of ['', ' ', 'a'.repeat(161), '\xff', ['one', 'one']]) {
    assert.equal((await create({ 'Idempotency-Key': key })).status, 400, String(key));
  }
  assert.equal((await create({}, 'x'.repeat(maxBody + 1))).status, 413);
  assert.deepEqual(calls, []);

  assert.equal((await create({ 'Content-Type': 'Application/JSON; charset=utf-8' })).status, 201);
  assert.equal((await create({ 'Idempotency-Key': 'a'.repeat(160) })).status, 201);
  // The editor sends a whole document.
  const document = { ...edit, text: 'x'.repeat(maxBody) };
  const saved = await send({ line: 'POST /api/admin/context-edit', body: document, headers: adminHeaders });
  assert.equal(saved.status, 200);
});

test('a failure tells a person what to do, and nothing internal', async (t) => {
  const cases: [unknown, number, RegExp][] = [
    [new ApplicationError('invalid', '補足は短くしてください'), 400, /補足は短くしてください/],
    [new StoreError('not_found'), 404, /見つかりません/],
    [new ApplicationError('action'), 409, /この操作はできません/],
    [new StoreError('conflict'), 409, /再読み込み/],
    [new ApplicationError('external', undefined, { cause: new Error('synthetic') }), 503, /連携先/],
    [new DOMException('synthetic', 'TimeoutError'), 504, /期限/],
    [new Error('synthetic secret at /private/path'), 500, /履歴を確認/],
    ['synthetic', 500, /履歴を確認/],
  ];
  for (const [error, status, message] of cases) {
    const detail = async (): Promise<never> => {
      throw error;
    };
    const send = await start(t, { service: service({ detail }) });
    const reply = await send({ line: `GET /api/tasks/${id}`, headers: localHeaders });
    assert.equal(reply.status, status);
    assert.equal(reply.headers['x-sacty-error'], '1');
    assert.equal(reply.headers['content-type'], 'application/json; charset=utf-8');
    assert.match(reply.body, message);
    assert.deepEqual(Object.keys(JSON.parse(reply.body) as object), ['error']);
    assert.doesNotMatch(reply.body, /synthetic|private/);
  }
});

test('only an explained failure carries the mark of the service', async (t) => {
  const send = await start(t, { service: recorder([]).service, ready: () => false });
  const mark = async (exchange: Exchange) => {
    const { status, headers } = await send(exchange);
    return [status, headers['x-sacty-error']];
  };
  assert.deepEqual(await mark({ line: 'GET /api/tasks', headers: localHeaders }), [200, undefined]);
  assert.deepEqual(await mark({ line: 'GET /readyz' }), [503, undefined]);
  assert.deepEqual(await mark({ line: 'GET /api/tasks' }), [401, '1']);
  assert.deepEqual(await mark({ line: 'GET /api/admin/contexts/team', headers: localHeaders }), [403, '1']);
  assert.deepEqual(await mark({ line: 'DELETE /api/tasks', headers: localHeaders }), [405, '1']);
});

test('a closed connection interrupts the call', async (t) => {
  const started = Promise.withResolvers<AbortSignal>();
  const detail = async (_: string, signal?: AbortSignal): Promise<never> => {
    assert.ok(signal);
    started.resolve(signal);
    await once(signal, 'abort');
    throw signal.reason;
  };
  const send = await start(t, { service: service({ detail }) });
  const client = new AbortController();
  const exchange = { line: `GET /api/tasks/${id}`, headers: localHeaders, signal: client.signal };
  const rejected = assert.rejects(send(exchange), { name: 'AbortError' });
  const signal = await started.promise;
  assert.equal(signal.aborted, false);
  const interrupted = once(signal, 'abort');
  client.abort();
  await Promise.all([interrupted, rejected]);
});

test('the platform learns only whether the process is ready', async (t) => {
  let ready = false;
  const send = await start(t, { ready: () => ready });
  const probe = (line: string) => send({ line, headers: { Host: '192.0.2.1:8080' } });
  assert.deepEqual([(await probe('GET /readyz')).status, (await probe('GET /readyz')).body], [503, '']);
  ready = true;
  assert.equal((await probe('GET /readyz')).status, 204);
  assert.equal((await probe('GET /readyz?a')).status, 403);
  assert.equal((await probe('POST /readyz')).status, 403);
  assert.equal((await (await start(t))({ line: 'GET /readyz' })).status, 204);
});
