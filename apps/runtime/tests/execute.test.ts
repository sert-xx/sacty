import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Request, Result } from '@sacty/contracts/job';
import { validateResult } from '@sacty/domain/job';

import { execute } from '../src/execute.js';
import { biomeBinary } from '../src/prompt.js';
import { shell, verification } from './checks/support.js';
import { file, sample, secret } from './prompt/requests.js';

const usage = { input_tokens: 8, output_tokens: 3 };
const answer = { summary: '登録の順序を直した', dependency: '', question: '' };

interface Sandbox {
  /** Everything an execution leaves behind would be here. */
  temporary: string;
  /** For observations of a script. */
  notes: string;
}

function setVariable(t: TestContext, name: string, value: string): void {
  const before = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

async function sandbox(t: TestContext): Promise<Sandbox> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sacty-execute-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const temporary = join(root, 'temporary');
  await mkdir(temporary);
  setVariable(t, 'TMPDIR', temporary);
  return { temporary, notes: join(root, 'notes') };
}

/** Puts a script in place of the CLI. `reply` prints a successful turn. */
async function install(
  t: TestContext,
  script: string,
  reply: object = answer,
  provider: ProviderName = 'claude',
): Promise<Sandbox> {
  const area = await sandbox(t);
  const bin = await mkdtemp(join(tmpdir(), '..', 'bin-'));
  const turn =
    provider === 'claude'
      ? { type: 'result', subtype: 'success', is_error: false, structured_output: reply, usage }
      : { type: 'turn.completed', usage };
  await writeFile(join(bin, 'reply'), `${JSON.stringify(turn)}\n`);
  const lines = ['#!/bin/sh', `notes='${area.notes}'`, `reply() { cat '${join(bin, 'reply')}'; }`, script];
  await writeFile(join(bin, provider), `${lines.join('\n')}\n`, { mode: 0o700 });
  setVariable(t, 'PATH', `${bin}:${process.env.PATH ?? ''}`);
  return area;
}

/** Checks what holds for every outcome. */
async function start(area: Sandbox, request: Request, signal?: AbortSignal): Promise<Result> {
  const result = await execute(request, signal);
  validateResult(result, request.stage);
  assert.deepEqual(await readdir(area.temporary), []);
  return result;
}

test('an implementation returns every edit and leaves nothing behind', async (t) => {
  setVariable(t, 'SACTY_TEST_MARKER', 'private-value');
  const area = await install(
    t,
    `test -z "$SACTY_TEST_MARKER" || exit 9
    printf changed > src/save.mjs
    printf added > new.txt
    rm src/old.mjs
    mkdir -p "$HOME/cache/module" && touch "$HOME/cache/module/file" && chmod 500 "$HOME/cache/module"
    reply`,
  );
  const request = sample('implement');
  request.files['src/old.mjs'] = file('old');
  request.files['src/same.mjs'] = file('same');
  assert.deepEqual(await start(area, request), {
    summary: answer.summary,
    changes: { 'src/save.mjs': file('changed'), 'new.txt': file('added'), 'src/old.mjs': null },
    usage,
  });
});

test('a rejected outcome is never a success and keeps its usage', async (t) => {
  const question = { summary: '', dependency: '', question: '対象はどちらですか' };
  const cases: [string, string, string, object?][] = [
    ['failed exit', 'reply; exit 3', 'cli'],
    ['link', 'ln -s /etc/hosts link; reply', 'workspace'],
    ['protected file', 'printf x > .npmrc; reply', 'workspace'],
    ['credential in a file', 'printf %s "$ANTHROPIC_API_KEY" > new.txt; reply', 'credential_output'],
    ['edit below a generated directory', 'printf changed > coverage/kept.txt; reply', 'scope'],
    ['deletion below a generated directory', 'rm coverage/kept.txt; reply', 'scope'],
    ['question after an edit', 'printf changed > src/save.mjs; reply', 'invalid_output', question],
    ['empty answer', 'reply', 'invalid_output', { ...answer, summary: '' }],
    ['open output', 'reply; sleep 30 & exit 0', 'process'],
  ];
  for (const [name, script, code, reply] of cases) {
    await t.test(name, async (t) => {
      const area = await install(t, script, reply);
      const request = sample('implement', { can_report_dependency: true });
      request.files['coverage/kept.txt'] = file('kept');
      const result = await start(area, request);
      assert.equal(result.problem?.code, code);
      assert.deepEqual(result.usage, usage);
    });
  }
});

test('output below a generated directory is not an edit', async (t) => {
  const area = await install(t, 'printf report > coverage/report.txt; reply');
  const request = sample('implement');
  request.files['coverage/kept.txt'] = file('kept');
  assert.deepEqual((await start(area, request)).changes, {});
});

test('a turn that ends at the time limit is not a success but keeps its usage', async (t) => {
  const area = await install(t, 'printf changed > src/save.mjs; reply; sleep 30', answer, 'codex');
  const result = await start(area, { ...sample('implement', {}, 'codex'), timeout_seconds: 3 });
  assert.equal(result.problem?.code, 'timeout');
  assert.deepEqual(result.usage, usage);
});

test('a cancelled run has no outcome', async (t) => {
  const area = await install(t, 'sleep 30; reply');
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort();
  }, 300);
  assert.equal((await start(area, sample('implement'), controller.signal)).problem?.code, 'process');
  assert.equal((await start(area, sample('implement'), AbortSignal.abort())).problem?.code, 'process');
});

test('a missing CLI is reported', async (t) => {
  const area = await sandbox(t);
  setVariable(t, 'PATH', area.temporary);
  assert.equal((await start(area, sample('implement'))).problem?.code, 'process');
});

test('a consultation finds no files in its workspace', async (t) => {
  const area = await install(t, 'ls -A > "$notes"; exit 3');
  const request = sample('respond', { mode: 'ask', source_paths: ['src'] });
  assert.equal((await start(area, request)).problem?.code, 'cli');
  assert.equal(await readFile(area.notes, 'utf8'), '');
});

test('the edits of a planner never become changes', async (t) => {
  const plan = {
    goal: '順に登録する',
    criteria: ['登録した順に入る'],
    approach: ['明細を順に処理する'],
    excludes: [],
    parallel: false,
    question: '',
  };
  const area = await install(t, 'printf changed > src/save.mjs; reply', plan);
  const result = await start(area, sample('plan'));
  assert.equal(result.brief?.goal, plan.goal);
  assert.equal(result.changes, undefined);
});

test('an unusable formatter does not pass as success', { skip: existsSync(biomeBinary) }, async (t) => {
  const area = await install(t, 'printf changed > src/save.mjs; reply');
  const request: Request = { ...sample('implement'), format: 'biome' };
  request.files['biome.json'] = file('{}');
  const result = await start(area, request);
  assert.equal(result.problem?.code, 'environment');
  assert.deepEqual(result.usage, usage);
});

test('checks run in a workspace and a home of their own', async (t) => {
  const area = await sandbox(t);
  const request = verification([
    shell('test "$(cat source.txt)" = fixture && test -z "$(ls -A "$HOME")" && touch built "$HOME/seen"'),
    shell('test -f built && test -f "$HOME/seen"; exit 4'),
  ]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { checks, problem } = await start(area, request);
    assert.equal(problem, undefined);
    assert.deepEqual(
      checks?.map(({ exit }) => exit),
      [0, 4],
    );
  }
});

test('checks that alter the workspace or take too long give no evidence', async (t) => {
  const area = await sandbox(t);
  const altered = await start(area, verification([shell('echo other > source.txt')]));
  assert.equal(altered.problem?.code, 'workspace_changed');
  const late = await start(area, verification([shell('sleep 30')], { timeout_seconds: 1 }));
  assert.equal(late.problem?.code, 'timeout');
});

test('progress is announced before the last check', async (t) => {
  await sandbox(t);
  const announced: number[] = [];
  await execute(verification([shell('exit 0'), shell('exit 1')], { progress: true }), undefined, (passed) => {
    announced.push(passed);
  });
  assert.deepEqual(announced, [1]);
});

test('an invalid request starts nothing', async (t) => {
  const area = await install(t, 'touch "$notes"; reply');
  const invalid: Request[] = [
    { ...sample('implement'), timeout_seconds: 0 },
    { ...sample('implement'), credential: undefined },
    { ...sample('implement'), files: {}, workspace: { digest: 'a'.repeat(64) } },
    verification([shell('touch "$notes"')], { credential: { mode: 'api-key', value: secret } }),
  ];
  for (const request of invalid) {
    assert.equal((await start(area, request)).problem?.code, 'invalid_request');
  }
  assert.equal(existsSync(area.notes), false);
});

test('a missing temporary directory is reported', async (t) => {
  setVariable(t, 'TMPDIR', join(import.meta.dirname, 'missing'));
  assert.equal((await execute(sample('implement'))).problem?.code, 'workspace');
});
