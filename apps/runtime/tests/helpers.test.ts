import assert from 'node:assert/strict';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Files } from '@sacty/contracts/worktree';
import { createFile } from '@sacty/system/worktree/files';

import { helperIndex, helperRuns } from '../src/helpers.js';
import { baseEnv } from '../src/invocation/environment.js';
import { file, secret } from './prompt/requests.js';

const node = `#!${process.execPath}\n`;
const table = 'skills/stock/data/table.csv';
const audit = 'skills/stock/scripts/audit.mjs';
const wait = 'skills/stock/scripts/wait.mjs';

// Changes its own table, so that a second run shows whether it was kept.
const auditText = `${node}import { readFileSync, writeFileSync } from 'node:fs';
const path = new URL('../data/table.csv', import.meta.url);
const rows = readFileSync(path, 'utf8').trim().split('\\n').slice(1);
const style = readFileSync(new URL('../../style/SKILL.md', import.meta.url), 'utf8').trim();
writeFileSync(path, 'changed');
const { argv, env } = process;
console.log(JSON.stringify({ rows, style, args: argv.slice(2), cwd: process.cwd(), env }));
`;

const waitText = `${node}import { appendFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
setInterval(() => appendFileSync(process.argv[2], '.'), 20);
`;

const pack: Files = {
  'skills/stock/SKILL.md': file('在庫を調べる。\n'),
  [table]: file('品番,在庫\nR-356,25\n'),
  [audit]: createFile(Buffer.from(auditText), true),
  [wait]: createFile(Buffer.from(waitText), true),
  'skills/style/SKILL.md': file('結論から書く。\n'),
};

interface Client {
  child: ChildProcessWithoutNullStreams;
  /** Returns the next line that the server writes. */
  ask: (method: string, params?: object) => Promise<string>;
}

async function temporary(t: TestContext): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'sacty-helpers-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, 'tmp'));
  return home;
}

/** Starts the program as a CLI does, which passes on its own environment with the login. */
function connect(t: TestContext, home: string, index = ''): Client {
  const program = join(import.meta.dirname, '..', 'src', 'main.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', program, 'helpers', index], {
    cwd: import.meta.dirname,
    env: { ...process.env, TMPDIR: join(home, 'tmp'), ANTHROPIC_API_KEY: secret },
  });
  t.after(() => child.kill('SIGKILL'));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const ask = async (method: string, params: object = {}): Promise<string> => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
    const { value } = await lines.next();
    return String(value);
  };
  return { child, ask };
}

const call = (path: string, args: string[]): object => ({ name: 'run', arguments: { path, args } });

async function size(path: string): Promise<number> {
  return stat(path).then(
    (info) => info.size,
    () => 0,
  );
}

test('a helper runs next to its files, with nothing from this process', { timeout: 60_000 }, async (t) => {
  const home = await temporary(t);
  const { ask } = connect(t, home, await helperIndex(pack, home));
  const list = await ask('tools/list');
  assert.ok(list.includes(JSON.stringify([audit, wait])), list);

  const args = ['a b', '$(id)', '; exit 1', '--flag'];
  for (const number of [1, 2]) {
    const line = await ask('tools/call', call(audit, args));
    assert.ok(!line.includes(secret));
    const { result } = JSON.parse(line) as { result: { isError: boolean; content: { text: string }[] } };
    assert.equal(result.isError, false, line);
    const [{ text }] = result.content;
    const [title, output = ''] = text.split('\n');
    assert.equal(title, `[run ${number}: ${audit} exit=0]`);

    const seen = JSON.parse(output) as Record<string, unknown> & { cwd: string; env: Record<string, string> };
    assert.deepEqual([seen.rows, seen.style, seen.args], [['R-356,25'], '結論から書く。', args]);
    assert.match(seen.cwd, /\/guide\/skills\/stock$/);
    // macOS adds this variable to every process.
    const names = Object.keys(seen.env).filter((name) => name !== '__CF_USER_TEXT_ENCODING');
    assert.deepEqual(names.sort(), Object.keys(baseEnv('', '')).sort());
    assert.notEqual(seen.env.HOME, process.env.HOME);

    // The record holds the same text, so that a quote can be compared with it.
    const runs = await helperRuns(home);
    assert.equal(runs.length, number);
    assert.deepEqual(runs[number - 1], { path: audit, args, exit: 0, output: `${output}\n`, truncated: false });
  }
  const left = await readdir(join(home, 'tmp'));
  assert.deepEqual(
    left.filter((name) => name.startsWith('sacty-helper-')),
    [],
  );
});

test('no server is prepared for skills without a program', async (t) => {
  const home = await temporary(t);
  const documents = { ...pack, [audit]: file(auditText), [wait]: file(waitText) };
  assert.equal(await helperIndex(documents, home), undefined);
  assert.deepEqual(await readdir(home), ['tmp']);
});

test('files that were changed after they were frozen are not offered', { timeout: 60_000 }, async (t) => {
  const changes: Files[] = [
    { ...pack, [table]: file('品番,在庫\nR-356,26\n') },
    { ...pack, 'skills/stock/SKILL.md': createFile(Buffer.from('在庫を調べる。\n'), true) },
    { ...pack, 'skills/stock/scripts/new.mjs': createFile(Buffer.from(node), true) },
  ];
  for (const changed of changes) {
    const home = await temporary(t);
    const index = await helperIndex(pack, home);
    assert.ok(index);
    assert.deepEqual(JSON.parse(await readFile(index, 'utf8')), pack);
    await chmod(index, 0o600);
    await writeFile(index, JSON.stringify(changed));
    const { child, ask } = connect(t, home, index);
    child.stdin.on('error', () => undefined);
    const exited = once(child, 'exit');
    assert.equal(await ask('tools/list'), 'undefined');
    assert.equal((await exited)[0], 1);
  }
});

for (const reason of ['its input ends', 'it is stopped'] as const) {
  test(`a running helper ends with its server when ${reason}`, { timeout: 60_000 }, async (t) => {
    const home = await temporary(t);
    const beat = join(home, 'beat');
    const { child, ask } = connect(t, home, await helperIndex(pack, home));
    void ask('tools/call', call(wait, [beat]));
    while ((await size(beat)) === 0) await sleep(20);

    const exited = once(child, 'exit');
    if (reason === 'it is stopped') child.kill('SIGTERM');
    else child.stdin.end();
    await exited;
    const last = await size(beat);
    await sleep(300);
    assert.equal(await size(beat), last);
  });
}
