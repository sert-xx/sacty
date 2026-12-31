import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import type { Definitions, FoundProposal, PreparedChange, ProposalRecord } from '@sacty/application/ports';
import { createProjectEditing } from '@sacty/application/project-editing';
import { standardConfig } from '@sacty/config/load';
import { digest } from '@sacty/contracts/digest';
import type { DefinitionTexts, ProjectEditResult, ProjectSettings } from '@sacty/contracts/project-edit';
import type { Creator } from '@sacty/contracts/task';
import type { GitRules } from '@sacty/domain/project';

import { admin, local, localHeaders, loginHeaders, oidc, recorder, service, start, token } from './support.js';
import type { Headers, Send } from './support.js';

const target = '/api/admin/projects/stock/settings';
const show = `GET ${target}`;
const change = `POST ${target}`;
const adminHeaders: Headers = { ...localHeaders, 'X-Kouba-Admin': admin };
const creator: Creator = { id: 'local', name: 'ローカル利用者', source: 'local' };

const url = 'https://github.com/example/stock-context.git';
const pull = 'https://github.com/example/stock-context/pull/7';
const older = 'c'.repeat(40);
const current: DefinitionTexts = { project: 'version: 1\nname: 在庫\n', repositories: 'repositories: {}\n' };
const edit = {
  base: digest(current),
  files: { project: 'version: 1\nname: 在庫管理\n' },
  reason: '表示名を直す',
};

/** One repository behind the real rules of the application. */
function createWorld() {
  const state = { texts: current, commit: 'd'.repeat(40), loseReply: false };
  const made: FoundProposal[] = [];
  const kept: ProposalRecord[] = [];
  const permission = { github: 'example/stock-context' };
  const version = () => ({ url, commit: state.commit, digest: digest(state.texts) });
  const find = (reference: string) => made.find((proposal) => proposal.reference === reference);
  const definitions: Definitions = {
    read: async () => ({
      ...version(),
      branch: 'main',
      files: state.texts,
      permission,
      history: [{ commit: older, at: 1, title: '登録' }],
      proposals: made,
    }),
    prepare: async (_source, { files, reason, restore }): Promise<PreparedChange> => {
      const after = restore === undefined ? { ...state.texts, ...files } : { project: current.project };
      return {
        base: version(),
        branch: 'main',
        before: state.texts,
        after,
        digest: digest(after),
        diff: '差分',
        title: 'プロジェクトの設定を変更',
        body: reason,
        impacts: [],
        permission,
      };
    },
    find: async (_source, { files }, reference) => {
      const found = find(reference);
      return found && { ...found, wanted: digest({ ...current, ...files }) };
    },
    propose: async (_source, { digest: content }, reference, permit) => {
      await permit();
      // GitHub has only one open pull request for a branch as well.
      const proposal: FoundProposal = { url: pull, state: 'open', digest: content, reference };
      if (find(reference) === undefined) made.push(proposal);
      if (state.loseReply) throw new Error('結果を確認できません');
      return proposal;
    },
  };
  const git: GitRules = {
    sameRepository: (a, b) => a === b,
    permission: () => 'granted',
    permitsDirectory: () => false,
    assignsCheckout: () => false,
  };
  const config = { ...standardConfig(), registrations: { stock: url } };
  const editing = createProjectEditing({
    now: () => 1000,
    settings: async () => ({ config, git, revision: 1 }),
    definitions,
    proposalRecords: {
      keep: async (record) => void kept.push(record),
      find: async (references) => kept.filter(({ reference }) => references.includes(reference)),
    },
  });
  return { state, made, kept, service: service(editing) };
}

async function call(send: Send, line: string, body?: object, headers = adminHeaders) {
  const reply = await send({ line, headers, ...(body !== undefined && { body }) });
  return { status: reply.status, body: JSON.parse(reply.body) as unknown };
}

async function confirm(send: Send, body: object): Promise<object> {
  const { change: checked } = (await call(send, change, body)).body as ProjectEditResult;
  assert.ok(checked?.preview);
  return { ...body, preview: checked.preview };
}

test('the settings reach the service with the edit and the person of the connection', async (t) => {
  const { calls, service: recorded } = recorder({ digest: 'd' });
  const send = await start(t, { service: recorded });
  const restore = { base: edit.base, restore: older, reason: '元に戻す' };
  for (const [line, body, expected] of [
    [show, undefined, ['projectSettings', 'stock']],
    [change, edit, ['editProject', 'stock', edit, creator]],
    [change, { ...edit, preview: 'p' }, ['editProject', 'stock', { ...edit, preview: 'p' }, creator]],
    [change, restore, ['editProject', 'stock', restore, creator]],
  ] as const) {
    calls.length = 0;
    assert.deepEqual(await call(send, line, body), { status: 200, body: { digest: 'd' } });
    assert.deepEqual(calls, [expected]);
  }
});

test('the person is the one who logged in, and a body cannot name anybody or any destination', async (t) => {
  const { calls, service: recorded } = recorder({});
  const send = await start(t, { service: recorded, settings: oidc });
  const headers = { ...loginHeaders('subject-1'), 'X-Kouba-Admin': admin };
  const me = (await call(send, 'GET /api/me', undefined, headers)).body as Creator;
  const claimed = { ...headers, 'X-Forwarded-User': 'subject-2', 'If-Sacty-Actor': me.id };
  assert.equal((await call(send, change, edit, claimed)).status, 200);
  assert.deepEqual(calls, [['editProject', 'stock', edit, me]]);
  assert.doesNotMatch(JSON.stringify(calls), /subject-|issuer|synthetic/);

  for (const extra of [
    { by: creator },
    { created_by: creator },
    { requested_by: [creator] },
    { url: 'https://github.com/example/other.git' },
    { branch: 'main' },
    { project: 'other' },
    { files: { ...edit.files, 'README.md': '本文' } },
    { files: { project: null } },
    { files: [] },
    { restore: 1 },
    { preview: null },
    { base: undefined },
    { reason: undefined },
  ]) {
    const reply = await call(send, change, { ...edit, ...extra }, headers);
    const expected = { status: 400, body: { error: '入力の項目と形式を確認してください' } };
    assert.deepEqual(reply, expected, JSON.stringify(extra));
  }
  const other = { ...loginHeaders('subject-2'), 'X-Kouba-Admin': admin, 'If-Sacty-Actor': me.id };
  assert.equal((await call(send, change, edit, other)).status, 412);
  assert.equal(calls.length, 1);
});

test('reading and changing both need the login and the additional permission', async (t) => {
  const { calls, service: recorded } = recorder({});
  const send = await start(t, { service: recorded });
  const disabled = await start(t, { service: recorded, settings: { ...local, admin: undefined } });
  for (const [line, body] of [
    [show, undefined],
    [change, edit],
  ] as const) {
    for (const headers of [localHeaders, { ...localHeaders, 'X-Kouba-Admin': token }]) {
      assert.equal((await call(send, line, body, headers)).status, 403, line);
    }
    assert.equal((await call(send, line, body, { 'X-Kouba-Admin': admin })).status, 401, line);
    assert.equal((await call(disabled, line, body)).status, 403, line);
  }
  assert.deepEqual(calls, []);
});

test('two files of the full length fit, and a longer body is refused', async (t) => {
  const { calls, service: recorded } = recorder({});
  const send = await start(t, { service: recorded });
  // JSON needs six bytes for each of these characters.
  const longest = '\u0001'.repeat(48 * 1024);
  const files = { project: longest, repositories: longest };
  assert.equal((await call(send, change, { ...edit, files })).status, 200);
  const larger = await send({ line: change, headers: adminHeaders, body: 'x'.repeat(640 * 1024 + 1) });
  assert.equal(larger.status, 413);
  assert.equal(calls.length, 1);
});

test('only a registered name leads to a repository', async (t) => {
  const send = await start(t, { service: createWorld().service });
  for (const name of ['other', 'constructor', '..']) {
    const reply = await call(send, `GET /api/admin/projects/${name}/settings`);
    assert.equal(reply.status, 400, name);
    assert.match(JSON.stringify(reply.body), /Git の URL で登録したプロジェクト/);
  }
  for (const name of ['', 'a%2Fb', '%E5%9C%A8', 'stock/x', 'a'.repeat(201)]) {
    assert.equal((await call(send, `GET /api/admin/projects/${name}/settings`)).status, 404, name);
  }
  assert.equal((await call(send, `DELETE ${target}`)).status, 405);
});

test('each failure tells whether the input or the outcome has to be checked, and quotes neither', async (t) => {
  for (const [error, status, message] of [
    [new ApplicationError('invalid', '変更はありません'), 400, /変更はありません/],
    [new ApplicationError('scope', '許可がありません'), 400, /許可がありません/],
    [new ApplicationError('conflict', '差分を確認し直してください'), 409, /確認し直して/],
    [new ApplicationError('settings', '表示、変更できません'), 503, /変更できません/],
    [new ApplicationError('external', '結果を確認できません'), 503, /結果を確認できません/],
    [new DOMException('synthetic', 'TimeoutError'), 504, /期限/],
    [new Error('synthetic'), 500, /完了できません/],
  ] as const) {
    const editProject = async (): Promise<never> => {
      throw error;
    };
    const send = await start(t, { service: service({ editProject }) });
    const reply = await send({ line: change, headers: adminHeaders, body: edit });
    assert.deepEqual([reply.status, reply.headers['x-sacty-error']], [status, '1']);
    assert.match(reply.body, message);
    assert.doesNotMatch(reply.body, /synthetic|在庫管理/);
  }
});

test('a change is checked, confirmed once and found again after a lost reply', async (t) => {
  const world = createWorld();
  const send = await start(t, { service: world.service });
  const shown = (await call(send, show)).body as ProjectSettings;
  assert.deepEqual([shown.digest, shown.files, shown.proposals], [edit.base, current, []]);

  const confirmed = await confirm(send, edit);
  assert.deepEqual([world.made, world.kept], [[], []]);
  world.state.loseReply = true;
  assert.equal((await call(send, change, confirmed)).status, 503);
  world.state.loseReply = false;
  // An unrelated commit in between does not matter, because the pull request exists.
  world.state.commit = 'e'.repeat(40);
  const { status, body } = await call(send, change, confirmed);
  const { proposal } = body as ProjectEditResult;
  assert.deepEqual([status, proposal?.url, proposal?.state], [200, pull, 'open']);
  assert.deepEqual(proposal?.requested_by, [creator]);
  assert.deepEqual([world.made.length, world.kept.length], [1, 1]);
  assert.deepEqual(((await call(send, show)).body as ProjectSettings).proposals, [proposal]);
});

test('a double click leads to one pull request', async (t) => {
  const world = createWorld();
  const send = await start(t, { service: world.service });
  const confirmed = await confirm(send, edit);
  const replies = await Promise.all([call(send, change, confirmed), call(send, change, confirmed)]);
  assert.deepEqual(replies[0], replies[1]);
  assert.deepEqual([replies[0].status, world.made.length], [200, 1]);
});

test('an input that was edited after its pull request is a conflict, not a success', async (t) => {
  const world = createWorld();
  const send = await start(t, { service: world.service });
  const confirmed = await confirm(send, edit);
  assert.equal((await call(send, change, confirmed)).status, 200);
  const other = { ...confirmed, files: { project: 'version: 1\nname: 別\n' } };
  const { status, body } = await call(send, change, other);
  assert.equal(status, 409);
  assert.match(JSON.stringify(body), /pull\/7: .*送っていません/);
  assert.deepEqual([world.made.length, world.kept.length], [1, 1]);
});

test('an earlier version is restored in the same two steps', async (t) => {
  const world = createWorld();
  const send = await start(t, { service: world.service });
  const confirmed = await confirm(send, { base: edit.base, restore: older, reason: '元に戻す' });
  assert.equal((await call(send, change, confirmed)).status, 200);
  assert.equal(world.made[0].digest, digest({ project: current.project }));
});

test('a definition that has changed since is a conflict and sends nothing', async (t) => {
  const world = createWorld();
  const send = await start(t, { service: world.service });
  const confirmed = await confirm(send, edit);
  world.state.texts = { ...current, project: 'version: 1\nname: 別\n' };
  for (const body of [edit, confirmed]) {
    const reply = await call(send, change, body);
    assert.equal(reply.status, 409);
    assert.match(JSON.stringify(reply.body), /入力を残したまま/);
  }
  assert.deepEqual([world.made, world.kept], [[], []]);
});
