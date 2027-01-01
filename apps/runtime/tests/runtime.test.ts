import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';

import type { Skill } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Reply, Request, Result, Source, Status } from '@sacty/contracts/job';
import type { Delta, Files, Snapshot } from '@sacty/contracts/worktree';
import { describeFiles, fail, packDigest, validateResult, validateStatus } from '@sacty/domain/job';

import { isOrigin, Runtime, type RuntimeOptions, serveRuntime } from '../src/runtime.js';
import { verification } from './checks/support.js';
import { file, sample } from './prompt/requests.js';
import { ControlledRuns, directory, success } from './server/support.js';

const id = 'e'.repeat(32);
const [first, second, third] = ['1', '2', '3'].map((digit) => digit.repeat(32));
const files = { 'README.md': file('説明\n'), 'src/save.mjs': file('保存\n') };
const local: Source = { commit: 'c'.repeat(40), files };
const remote: Source = { commit: 'c'.repeat(40), github: 'test/example', files: null };
const snapshot: Snapshot = { commit: remote.commit, files, excluded: 2 };
const script = 'skills/audit/scripts/count.mjs';
const pack: Files = {
  'skills/audit/SKILL.md': file('手順\n'),
  [script]: { ...file('console.log(1);\n'), executable: true },
};
const token = 'synthetic_token.value-1';
const bootstrap = Buffer.from(`${token}\n`).toString('base64');

const passed: Result = {
  checks: ['quick', 'long'].map((name) => ({
    command: [name],
    exit: 0,
    output: '',
    truncated: false,
    duration_ms: 1,
  })),
  usage: { input_tokens: 0, output_tokens: 0 },
};

function setup(options: Partial<RuntimeOptions> = {}) {
  const runs = new ControlledRuns();
  const stop = new AbortController();
  const defaults: RuntimeOptions = {
    id,
    origin: 'local',
    run: runs.run,
    fetchSnapshot: () => assert.fail('nothing to fetch'),
    childrenEnded: async () => true,
  };
  const runtime = new Runtime({ ...defaults, ...options }, stop.signal);
  const send = (attempt: string, rest: object = {}): Promise<Reply> =>
    runtime.exchange({ runtime: id, attempt, ...rest });
  const status = async (attempt: string): Promise<Status> => {
    const { status } = await send(attempt);
    validateStatus(status, attempt);
    return status;
  };
  return { runtime, runs, stop, send, status };
}

type Setup = ReturnType<typeof setup>;

/** Returns the digest that every request has to name. */
async function load({ send }: Setup, source = local, rest: object = {}): Promise<string> {
  const { manifest } = await send(first, { source, ...rest });
  assert.ok(manifest);
  return digest(manifest);
}

function implementation(attempt: string, base: string, delta?: Delta): Request {
  const workspace = { digest: base, ...(delta && { delta }) };
  return { ...sample('implement'), id: attempt, files: {}, workspace };
}

/** Follows the skill of the pack, which the request only names. */
function skilled(attempt: string, base: string): Request {
  const audit: Skill = { source: 'team/skills/audit', text: '', locked: false, packed: true };
  const context = { rules: [], skills: { audit }, pack: packDigest(describeFiles(pack)) };
  return { ...implementation(attempt, base), context };
}

function checks(attempt: string, base: string): Request {
  return verification([['quick'], ['long']], {
    id: attempt,
    files: {},
    workspace: { digest: base },
    progress: true,
  });
}

test('an attempt runs once on the loaded base, and its result can be read again', async () => {
  const setting = setup();
  const { runs, send, status } = setting;
  const request = implementation(first, 'a'.repeat(64));
  assert.deepEqual(await send(first, { request }), { error: 'conflict' });
  const base = await load(setting);
  assert.deepEqual(await send(first, { request }), { error: 'conflict' });
  assert.deepEqual(await status(first), { id: first, phase: 'ready' });

  const current = implementation(first, base);
  const replies = await Promise.all(Array.from({ length: 20 }, () => send(first, { request: current })));
  for (const reply of replies) assert.deepEqual(reply, { status: { id: first, phase: 'running' } });
  assert.equal(runs.calls.length, 1);
  const { workspace, ...own } = current;
  assert.deepEqual(runs.calls[0].request, { ...own, files });
  assert.equal(workspace?.digest, base);

  const renewed = { mode: 'api-key', value: 'renewed-synthetic-value' };
  const again = { ...current, timeout_seconds: 3, credential: renewed };
  assert.equal((await send(first, { request: again })).status?.phase, 'running');
  const different = { ...current, input: { ...current.input, title: '別の依頼' } };
  assert.deepEqual(await send(first, { request: different }), { error: 'conflict' });

  runs.calls[0].finish(success);
  await turn();
  const done = { id: first, phase: 'finished', result: success };
  assert.deepEqual(await status(first), done);
  assert.deepEqual(await send(first, { request: again }), { status: done });
  assert.equal(runs.calls.length, 1);
});

test('attempts run at the same time without seeing the changes of each other', async () => {
  const setting = setup();
  const { runs, send, status } = setting;
  const base = await load(setting);
  await send(first, { request: implementation(first, base, { 'new.txt': file('一'), 'README.md': null }) });
  await send(second, { request: implementation(second, base, { 'src/save.mjs': file('二') }) });
  await send(third, { request: implementation(third, base) });
  assert.deepEqual(
    runs.calls.map(({ request }) => request.files),
    [
      { 'new.txt': file('一'), 'src/save.mjs': files['src/save.mjs'] },
      { ...files, 'src/save.mjs': file('二') },
      files,
    ],
  );

  runs.calls[1].finish(fail('cli', '失敗しました'));
  await turn();
  assert.equal((await status(second)).result?.problem?.code, 'cli');
  assert.equal((await status(first)).phase, 'running');
  assert.equal((await status(third)).phase, 'running');
});

test('a change that does not fit the base is refused before it runs', async () => {
  const setting = setup();
  const base = await load(setting);
  const deltas: Delta[] = [{ 'missing.txt': null }, { '../outside': file('x') }];
  for (const delta of deltas) {
    const request = implementation(first, base, delta);
    assert.deepEqual(await setting.send(first, { request }), { error: 'invalid' });
  }
  assert.equal((await setting.status(first)).phase, 'ready');
  assert.equal(setting.runs.calls.length, 0);
});

test('progress is never a result', async () => {
  const setting = setup();
  const { runs, send, status } = setting;
  await send(first, { request: checks(first, await load(setting)) });
  runs.calls[0].onProgress?.(1);
  assert.deepEqual(await status(first), { id: first, phase: 'running', passed_checks: 1 });
  const interrupted = fail('timeout', '検査を中断しました');
  runs.calls[0].finish(interrupted);
  await turn();
  runs.calls[0].onProgress?.(2);
  assert.deepEqual(await status(first), { id: first, phase: 'finished', result: interrupted });

  await send(second, { request: implementation(second, await load(setting)) });
  assert.equal(runs.calls[1].onProgress, undefined);
});

for (const clean of [true, false]) {
  test(`a verification waits for its group and answers for the leftovers (${clean ? 'none' : 'one'})`, async () => {
    let looks = 0;
    const setting = setup({
      childrenEnded: async () => {
        looks++;
        return clean;
      },
    });
    const { runs, send, status } = setting;
    const base = await load(setting);
    await send(first, { request: checks(first, base) });
    runs.calls[0].onProgress?.(1);
    await send(second, { request: implementation(second, base) });

    runs.calls[0].finish(passed);
    await turn();
    assert.deepEqual(await status(first), { id: first, phase: 'running' });
    assert.equal(looks, 0);

    runs.calls[1].finish(success);
    await turn();
    assert.equal(looks, 1);
    assert.deepEqual((await status(second)).result, success);
    const { result } = await status(first);
    if (clean) assert.deepEqual(result, passed);
    else assert.equal(result?.problem?.code, 'residual_process');
    validateResult(result, 'verify');
  });
}

test('a leftover only replaces the last result, and nothing starts next to it', async () => {
  const setting = setup({ childrenEnded: async () => false });
  const { runs, send, status } = setting;
  const base = await load(setting);
  await send(first, { request: implementation(first, base) });
  await send(second, { request: implementation(second, base) });
  runs.calls[0].finish(success);
  await turn();
  assert.deepEqual((await status(first)).result, success);
  runs.calls[1].finish(success);
  await turn();
  const { result } = await status(second);
  assert.equal(result?.problem?.code, 'residual_process');
  assert.deepEqual(result?.usage, success.usage);
  validateResult(result, 'implement');
  assert.deepEqual((await status(first)).result, success);

  const { status: refused } = await send(third, { request: implementation(third, base) });
  assert.equal(refused?.result?.problem?.code, 'residual_process');
  assert.deepEqual(await status(third), refused);
  assert.equal(runs.calls.length, 2);
});

test('nothing starts while the leftovers are counted', async () => {
  const look = Promise.withResolvers<boolean>();
  const setting = setup({ childrenEnded: () => look.promise });
  const { runs, send, status } = setting;
  const base = await load(setting);
  await send(first, { request: implementation(first, base) });
  runs.calls[0].finish(success);
  await turn();
  const waiting = [second, third].map((attempt) => send(attempt, { request: implementation(attempt, base) }));
  await turn();
  assert.equal(runs.calls.length, 1);
  assert.equal((await status(first)).phase, 'running');

  look.resolve(true);
  for (const { status } of await Promise.all(waiting)) assert.equal(status?.phase, 'running');
  assert.equal(runs.calls.length, 3);
  assert.deepEqual((await status(first)).result, success);
});

test('the base is loaded once and never replaced', async () => {
  const setting = setup();
  const { send } = setting;
  const empty = { ...local, files: null };
  for (const source of [empty, remote, { ...local, paths: ['docs'] }, { ...local, extra: 1 }, null]) {
    assert.deepEqual(await send(first, { source }), { error: 'invalid' });
  }
  const base = await load(setting);
  assert.equal(await load(setting), base);
  const other = { ...local, commit: 'd'.repeat(40) };
  assert.deepEqual(await send(first, { source: other }), { error: 'conflict' });
  assert.equal(await load(setting), base);
});

test('packed skills reach the attempts that name them, but never the files of the project', async () => {
  const setting = setup();
  const { runs, send } = setting;
  const base = await load(setting, { ...local, pack });
  assert.equal((await send(first, { request: skilled(first, base) })).status?.phase, 'running');
  assert.equal((await send(second, { request: checks(second, base) })).status?.phase, 'running');
  assert.deepEqual(
    runs.calls.map((call) => call.pack),
    [pack, undefined],
  );
  for (const { request } of runs.calls) assert.deepEqual(request.files, files);
});

test('nothing starts without exactly the skills that a request names', async () => {
  const altered = { ...pack, [script]: file('console.log(1);\n') };
  for (const source of [local, { ...local, pack: altered }]) {
    const setting = setup();
    const { runs, send } = setting;
    const base = await load(setting, source);
    assert.deepEqual(await send(first, { request: skilled(first, base) }), { error: 'conflict' });
    // They cannot be supplied or replaced later either.
    assert.deepEqual(await send(first, { source: { ...local, pack } }), { error: 'conflict' });
    assert.equal(runs.calls.length, 0);
  }
});

test('a login is only requested for the first load, which concurrent callers share', async () => {
  const fetched = Promise.withResolvers<Snapshot>();
  const fetches: unknown[][] = [];
  const setting = setup({
    origin: 'github-stdin',
    fetchSnapshot: (...args) => {
      fetches.push(args.slice(0, 4));
      return fetched.promise;
    },
  });
  const { send } = setting;
  assert.deepEqual(await send(first, { source: remote }), { error: 'need_bootstrap' });
  for (const invalid of ['', 'not base64', Buffer.from('two words').toString('base64'), 1]) {
    assert.deepEqual(await send(first, { source: remote, bootstrap: invalid }), { error: 'invalid' });
  }
  assert.equal(fetches.length, 0);

  const loads = [send(first, { source: remote, bootstrap }), send(second, { source: remote })];
  await turn();
  fetched.resolve(snapshot);
  const [reply, joined] = await Promise.all(loads);
  assert.equal(reply.manifest?.excluded, 2);
  assert.deepEqual(joined, reply);
  assert.deepEqual(await send(third, { source: remote }), reply);
  assert.deepEqual(fetches, [['test/example', remote.commit, [], token]]);
  assert.equal(JSON.stringify(reply).includes(token), false);
});

test('a failed load can be repeated and does not tell the reason', async () => {
  const snapshots = [undefined, { ...snapshot, commit: 'd'.repeat(40) }, snapshot];
  const setting = setup({
    origin: 'github-stdin',
    fetchSnapshot: async () => {
      const next = snapshots.shift();
      if (next === undefined) throw new Error(token);
      return next;
    },
  });
  const source = { source: remote, bootstrap };
  assert.deepEqual(await setting.send(first, source), { error: 'source' });
  assert.deepEqual(await setting.send(first, { source: remote }), { error: 'need_bootstrap' });
  assert.deepEqual(await setting.send(first, source), { error: 'invalid' });
  assert.ok((await setting.send(first, source)).manifest);
});

test('the end of the runtime also interrupts a load', async () => {
  const setting = setup({
    origin: 'github-stdin',
    fetchSnapshot: (_repo, _commit, _paths, _token, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('interrupted')), { once: true });
      }),
  });
  const reply = setting.send(first, { source: remote, bootstrap });
  await turn();
  setting.stop.abort();
  assert.deepEqual(await reply, { error: 'source' });
});

test('a controller without the files receives the originals of a change', async () => {
  const setting = setup({ origin: 'github-stdin', fetchSnapshot: async () => snapshot });
  const { runs, send, status } = setting;
  const base = await load(setting, remote, { bootstrap });
  await send(first, { request: implementation(first, base) });
  const changes = { 'src/save.mjs': file('新しい保存\n'), 'new.txt': file('追加') };
  runs.calls[0].finish({ ...success, changes });
  await turn();
  const { result } = await status(first);
  assert.deepEqual(result, { ...success, changes, originals: { 'src/save.mjs': files['src/save.mjs'] } });
  validateResult(result, 'implement');
});

test('no worker starts while a lent login can still be read', async (t) => {
  const authDirectory = join(await directory(t), 'auth');
  const setting = setup({ origin: 'github', fetchSnapshot: async () => snapshot, authDirectory });
  const { runs, send } = setting;
  assert.deepEqual(await send(first, { source: remote, bootstrap }), { error: 'invalid' });
  const request = implementation(first, await load(setting, remote));
  assert.deepEqual(await send(first, { request }), { error: 'credential' });
  await mkdir(authDirectory);
  await writeFile(join(authDirectory, 'hosts.yml'), 'synthetic');
  assert.deepEqual(await send(first, { request }), { error: 'credential' });
  await writeFile(join(authDirectory, 'sealed'), '');
  assert.deepEqual(await send(first, { request }), { error: 'credential' });
  assert.equal(runs.calls.length, 0);
  await rm(join(authDirectory, 'hosts.yml'));
  assert.equal((await send(first, { request })).status?.phase, 'running');
});

test('a command that is not exact is refused', async () => {
  const setting = setup();
  const { runtime, runs, send } = setting;
  const request = implementation(first, await load(setting));
  const command = { runtime: id, attempt: first };
  const invalid = [
    null,
    [],
    { attempt: first },
    { ...command, runtime: first },
    { ...command, attempt: 'short' },
    { ...command, extra: true },
    { ...command, bootstrap },
    { ...command, bootstrap, request },
    { ...command, source: local, request },
    { ...command, request: null },
    { ...command, request: { ...request, workspace: undefined } },
  ];
  for (const value of invalid) assert.deepEqual(await runtime.exchange(value), { error: 'invalid' });
  assert.deepEqual(await send(second, { request }), { error: 'invalid' });
  assert.equal(await runtime.answer(Buffer.from('{"runtime":')), '{"error":"invalid"}');
  assert.equal(runs.calls.length, 0);
});

test('the end of the runtime interrupts all attempts and waits for them', async () => {
  const setting = setup();
  const { runtime, runs, stop, send, status } = setting;
  const base = await load(setting);
  await send(first, { request: implementation(first, base) });
  await send(second, { request: checks(second, base) });
  stop.abort();
  await runtime.idle();
  assert.ok(runs.calls.every(({ signal }) => signal?.aborted));
  for (const attempt of [first, second]) {
    assert.equal((await status(attempt)).result?.problem?.code, 'timeout');
  }
});

test('knows exactly the origins of a base', () => {
  for (const name of ['local', 'github', 'github-stdin']) assert.equal(isOrigin(name), true, name);
  for (const name of ['', 'remote', 'toString']) assert.equal(isOrigin(name), false, name);
});

test('does not serve with invalid settings or without a way to find leftovers', async (t) => {
  const path = join(await directory(t), 'socket');
  const { signal } = new AbortController();
  const { run } = new ControlledRuns();
  const options = { id, origin: 'local', run, fetchSnapshot: async () => snapshot } as const;
  const settings = /実行環境の指定が不正/;
  await assert.rejects(serveRuntime({ ...options, id: 'short' }, { path, seconds: 60, signal }), settings);
  for (const seconds of [0, 4, 86_401, NaN]) {
    await assert.rejects(serveRuntime(options, { path, seconds, signal }), settings);
  }
  if (process.platform === 'linux') return;
  await assert.rejects(serveRuntime(options, { path, seconds: 60, signal }), /Linux/);
});

test('a combined checkout validates all folders and hosts before fetching either pinned version', async () => {
  const secondBase = 'd'.repeat(40);
  const calls: string[] = [];
  const { send } = setup({
    origin: 'github-stdin',
    fetchSnapshot: async (github, commit, paths, key) => {
      assert.equal(key, token);
      calls.push(github);
      assert.deepEqual(paths, ['src']);
      assert.equal(commit, github === 'test/example' ? remote.commit : secondBase);
      return { commit, files: { 'src/save.mjs': file(github) }, excluded: 1 };
    },
  });
  const secondPart = { github: 'test/second', folder: 'web', paths: ['src'], commit: secondBase };
  const pair = (part: typeof secondPart) => ({
    source: { ...remote, paths: ['src'], together: { root: 'api', others: [part] } },
    bootstrap,
  });
  for (const changes of [
    { github: 'git.example.invalid/test/second' },
    { folder: '../web' },
    { folder: 'Api' },
    { commit: 'main' },
  ]) {
    assert.deepEqual(await send(first, pair({ ...secondPart, ...changes })), { error: 'invalid' });
  }
  assert.equal(calls.length, 0);
  const reply = await send(first, pair(secondPart));
  assert.deepEqual(calls, ['test/example', 'test/second']);
  assert.equal(reply.manifest?.excluded, 2);
  assert.deepEqual(Object.keys(reply.manifest?.entries ?? {}).sort(), ['api/src/save.mjs', 'web/src/save.mjs']);
  assert.equal(JSON.stringify(reply).includes(token), false);
  assert.equal(JSON.stringify(reply).includes('test/second'), false);
});
