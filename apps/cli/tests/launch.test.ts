import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { parseJson } from '@sacty/contracts/json';

import { readText } from '../src/input.js';
import { continueAs } from '../src/launch.js';
import { directory, refused } from './support.js';

const run = promisify(execFile);

const program = `
process.on('SIGTERM', () => process.exit(0));
const { pid, argv, env } = process;
console.log(JSON.stringify({ pid, args: argv.slice(2), value: env.SACTY_TEST_VALUE }));
setInterval(() => {}, 1000);
`;

test('the other program takes over the process and its signals', { timeout: 60_000 }, async (t) => {
  const path = await directory(t);
  await writeFile(join(path, 'sacty-manager'), program);
  const fixture = join(import.meta.dirname, 'fixtures/launch.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', fixture, path], {
    cwd: import.meta.dirname,
    env: { ...process.env, SACTY_TEST_VALUE: '在庫' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill('SIGKILL'));
  const lines = createInterface({ input: child.stdout });
  const line = await new Promise<string>((resolve, reject) => {
    lines.once('line', resolve);
    child.once('exit', (code) => reject(new Error(`ended with ${code}`)));
  });
  assert.deepEqual(parseJson(line), {
    pid: child.pid,
    args: ['-config=a b.yaml', 'manager'],
    value: '在庫',
  });
  const ended = once(child, 'exit');
  child.kill('SIGTERM');
  assert.deepEqual(await ended, [0, null]);
});

test('the prices reach the control process but not the manager', { timeout: 60_000 }, async (t) => {
  const path = await directory(t);
  const fixture = join(import.meta.dirname, 'fixtures/launch.ts');
  const prices = { SACTY_PRICING_FILE: '/synthetic/prices.yaml', SACTY_PRICING_JSON: '{"version":1}' };
  const other = { SACTY_TEST_VALUE: '在庫' };
  const cwd = import.meta.dirname;
  const env = { ...process.env, ...prices, ...other };
  const report = `
const { SACTY_PRICING_FILE, SACTY_PRICING_JSON, SACTY_TEST_VALUE } = process.env;
console.log(JSON.stringify({ SACTY_PRICING_FILE, SACTY_PRICING_JSON, SACTY_TEST_VALUE }));
`;
  for (const [name, expected] of [
    ['sacty-control', { ...prices, ...other }],
    ['sacty-manager', other],
  ] as const) {
    await writeFile(join(path, name), report);
    const { stdout } = await run(process.execPath, ['--import', 'tsx', fixture, path, name], { cwd, env });
    assert.deepEqual(parseJson(stdout), expected, name);
  }
});

test('an incomplete installation is explained', async (t) => {
  const { signal } = new AbortController();
  // Whoever copied only the main program learns what to do instead.
  const expected = /sacty-control が見つかりません.*コピーせず、シンボリックリンク/;
  await refused(continueAs(await directory(t), 'sacty-control', [], signal), expected);
});

test('the standard input stays unchanged and limited', async () => {
  const { signal } = new AbortController();
  const text = '\ufeff在庫\r\n';
  const bytes = Buffer.from(text);
  // The first part ends inside a character.
  assert.equal(await readText(Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]), signal), text);
  await refused(readText(Readable.from([Buffer.from([0xff])]), signal), /UTF-8/);
  await refused(readText(Readable.from([Buffer.alloc(64 * 1024 + 1)]), signal), /64 KiB/);
  const longer = Buffer.alloc(64 * 1024 + 1, 'a');
  assert.equal((await readText(Readable.from([longer]), signal, 128 * 1024)).length, longer.length);
  await refused(readText(Readable.from([longer, longer]), signal, 128 * 1024), /128 KiB/);

  const stop = new AbortController();
  const waiting = readText(new Readable({ read: () => {} }), stop.signal);
  stop.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
});
