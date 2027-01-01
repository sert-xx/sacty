import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { File, Files } from '@sacty/contracts/worktree';
import { createFile } from '@sacty/system/worktree/files';

import { type HelperRun, helperRuns } from '../../src/helpers.js';
import { createHelperTool } from '../../src/helpers/tool.js';
import type { ToolReply } from '../../src/sources/protocol.js';

const node = `#!${process.execPath}\n`;
const program = (content: string): File => createFile(Buffer.from(content), true);

const pack: Files = {
  'skills/stock/SKILL.md': createFile(Buffer.from('在庫を調べる。\n')),
  'skills/stock/broken.mjs': program(`${node}console.log('途中'); console.error('失敗'); process.exit(3);\n`),
  'skills/stock/bytes.mjs': program(`${node}process.stdout.write(Buffer.from([0xff, 0xfe]));\n`),
  'skills/stock/long.mjs': program(`${node}process.stdout.write('在'.repeat(20_000));\n`),
  'skills/stock/missing.sh': program('#!/nonexistent/interpreter\n'),
  'skills/stock/plain.sh': program('echo started\n'),
  'skills/stock/read-only.mjs': createFile(Buffer.from(`${node}console.log('started');\n`)),
  'skills/stock/silent.mjs': program(node),
};

interface Outcome {
  reply: ToolReply | undefined;
  runs: HelperRun[];
}

async function use(t: TestContext, args: unknown): Promise<Outcome> {
  const home = await mkdtemp(join(tmpdir(), 'sacty-helper-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reply = await createHelperTool(pack, home, new AbortController().signal).call(args);
  return { reply, runs: await helperRuns(home) };
}

test('only a program that its skill marks as executable is offered', () => {
  const { definition } = createHelperTool(pack, '/unused', new AbortController().signal);
  const offered = ['broken.mjs', 'bytes.mjs', 'long.mjs', 'missing.sh', 'silent.mjs'];
  const names = JSON.stringify(offered.map((name) => `skills/stock/${name}`));
  assert.ok(JSON.stringify(definition).includes(`"enum":${names}`), JSON.stringify(definition));
  assert.match(JSON.stringify(definition), /Never use it in place of a command that the project forbids/);
});

test('nothing but an offered path is started, and the reply says why', async (t) => {
  const cases: [string, RegExp][] = [
    ['skills/stock/read-only.mjs', /can only be read/],
    ['skills/stock/plain.sh', /without a shell/],
    ['skills/stock/other.mjs', /not a helper/],
    ['skills/stock/../stock/broken.mjs', /not a helper/],
    ['skills/stock/silent.mjs; id', /not a helper/],
    ['/bin/sh', /not a helper/],
    ['toString', /not a helper/],
    ['', /not a helper/],
  ];
  for (const [path, reason] of cases) {
    const { reply, runs } = await use(t, { path });
    assert.equal(reply?.isError, true, path);
    assert.match(reply?.text ?? '', reason, path);
    assert.match(reply?.text ?? '', /This step is not done/, path);
    assert.deepEqual(runs, [], path);
  }
});

test('arguments that do not fit the definition are not guessed', async (t) => {
  const path = 'skills/stock/silent.mjs';
  const bad = [undefined, [], {}, { path: 1 }, { path, args: 'a' }, { path, args: [1] }];
  for (const args of [...bad, { path, args: ['a\0b'] }, { path, cwd: '/' }, { path, env: {} }]) {
    const { reply, runs } = await use(t, args);
    assert.equal(reply, undefined, JSON.stringify(args));
    assert.deepEqual(runs, []);
  }
  const { reply } = await use(t, { path, args: null });
  assert.deepEqual(reply, { isError: false, text: `[run 1: ${path} exit=0]\n[no output]` });
});

test('a failed helper shows what it wrote and never counts as done', async (t) => {
  const failed = await use(t, { path: 'skills/stock/broken.mjs' });
  assert.equal(failed.reply?.isError, true);
  assert.match(failed.reply?.text ?? '', /exit=3\]\n途中\n[^]*\[stderr\]\n失敗\n[^]*This step is not done/);
  assert.deepEqual(
    failed.runs.map(({ exit, output }) => [exit, output]),
    [[3, '途中\n']],
  );

  const missing = await use(t, { path: 'skills/stock/missing.sh' });
  assert.match(missing.reply?.text ?? '', /could not start[^]*This step is not done/);
  assert.deepEqual(missing.runs, []);

  const bytes = await use(t, { path: 'skills/stock/bytes.mjs' });
  assert.match(bytes.reply?.text ?? '', /not UTF-8 text[^]*This step is not done/);
  assert.deepEqual(bytes.runs, []);
});

test('long output is cut between characters and says so', async (t) => {
  const { reply, runs } = await use(t, { path: 'skills/stock/long.mjs' });
  const [run] = runs;
  assert.equal(run.truncated, true);
  assert.equal(run.output, '在'.repeat(Math.floor((32 * 1024) / 3)));
  assert.ok(reply?.text.includes(run.output));
  assert.match(reply?.text ?? '', /\[Incomplete output/);
});
