import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { describeFiles, packDigest, validateResult } from '@sacty/domain/job';
import { createFile } from '@sacty/system/worktree/files';

import { execute } from '../src/execute.js';
import { runAgent } from '../src/execute/agent.js';
import { createArea } from '../src/execute/area.js';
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
  await writeFile(join(bin, 'answer'), JSON.stringify(reply));
  // Codex writes its answer to a file instead of printing it.
  const write = provider === 'codex' ? `cp '${join(bin, 'answer')}' "$HOME/answer.json"; ` : '';
  const print = `reply() { ${write}cat '${join(bin, 'reply')}'; }`;
  const lines = ['#!/bin/sh', `notes='${area.notes}'`, print, script];
  await writeFile(join(bin, provider), `${lines.join('\n')}\n`, { mode: 0o700 });
  setVariable(t, 'PATH', `${bin}:${process.env.PATH ?? ''}`);
  return area;
}

/** Checks what holds for every outcome. */
async function start(area: Sandbox, request: Request, signal?: AbortSignal, pack?: Files): Promise<Result> {
  const result = await execute(request, signal, undefined, pack);
  validateResult(result, request.stage, { holdsUnmet: true });
  assert.deepEqual(await readdir(area.temporary), []);
  return result;
}

/** An implementation with a script in place of the formatter, which only the image has. */
async function startFormatted(
  { temporary }: Sandbox,
  request: Request,
  script: string,
  pack?: Files,
): Promise<Result> {
  const root = join(temporary, 'attempt');
  await mkdir(root, { mode: 0o700 });
  const formatter = join(temporary, 'formatter');
  await writeFile(formatter, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  const area = await createArea(root, request.files);
  const result = await runAgent(request, area, AbortSignal.timeout(15_000), pack, formatter);
  validateResult(result, request.stage, { holdsUnmet: true });
  return result;
}

function formattable(request: Request): Request {
  return { ...request, format: 'biome', files: { ...request.files, 'biome.json': file('{}') } };
}

/** Starts, but cannot format anything. */
const failingFormatter = 'test "$1" = --version || exit 127';

const table = 'skills/stock/references/table.csv';
const counter = 'skills/stock/scripts/count.sh';
const counterText = '#!/bin/sh\ncd "$(dirname "$0")" && cat ../references/table.csv ../../style/SKILL.md\n';
const pack: Files = {
  'skills/stock/SKILL.md': file('在庫の調べ方\n'),
  [table]: file('R-1,3\n'),
  [counter]: createFile(Buffer.from(counterText), true),
  'skills/style/SKILL.md': file('結論から書く\n'),
};

/** The request names the skills of the pack, but does not hold any of their files. */
function skilled(request: Request): Request {
  const skill = { source: 'team/skills', text: '', locked: false, packed: true as const };
  const skills = { stock: skill, style: skill };
  return { ...request, context: { rules: [], skills, pack: packDigest(describeFiles(pack)) } };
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

for (const provider of ['claude', 'codex'] as const) {
  test(`every attempt gets an unchanged copy of its skills: ${provider}`, async (t) => {
    const script = `../guide/${counter} > "$notes" && basename "$PWD" >> "$notes"
    printf changed > ../guide/${table}
    reply`;
    const area = await install(t, script, answer, provider);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await start(area, skilled(sample('implement', {}, provider)), undefined, pack);
      // The skills are no part of the project, so nothing there is an edit.
      assert.deepEqual(result, { summary: answer.summary, changes: {}, usage });
      assert.equal(await readFile(area.notes, 'utf8'), 'R-1,3\n結論から書く\nsource\n');
    }
    await t.test('a task without skills finds nothing of them', async (t) => {
      const other = await install(t, 'ls -A ../guide > "$notes"; reply', answer, provider);
      assert.equal((await start(other, sample('implement', {}, provider))).problem, undefined);
      assert.equal(await readFile(other.notes, 'utf8'), '');
    });
  });

  test(`a consultation reads and cites the files of its skills: ${provider}`, async (t) => {
    const source = `@guide:${table}`;
    const citation = { criterion: 0, source, line: 0, quote: 'R-1,3', fact: '表の在庫数' };
    const reply = {
      reason: '在庫の質問です。',
      evidence: [citation],
      assumptions: [],
      unknowns: [],
      unmet: [],
      answer: '表では 3 個です。',
    };
    const area = await install(t, 'cat "$HOME/sources.json" > "$notes"; reply', reply, provider);
    const request = skilled(sample('respond', { mode: 'research' }, provider));
    const { problem, response } = await start(area, request, undefined, pack);
    assert.equal(problem, undefined);
    assert.deepEqual(response?.evidence, [{ ...citation, line: 1 }]);
    const texts = JSON.parse(await readFile(area.notes, 'utf8')) as Record<string, string>;
    assert.equal(texts[source], 'R-1,3\n');
    assert.equal(texts['@guide:skills/stock/SKILL.md'], '在庫の調べ方\n');
  });
}

test('Claude Code can open, search and run the files of packed skills', async (t) => {
  const area = await install(t, 'printf "%s\\n" "$@" > "$notes"; exit 3');
  assert.equal((await start(area, skilled(sample('plan')), undefined, pack)).problem?.code, 'cli');
  const given = (await readFile(area.notes, 'utf8')).split('\n');
  const option = (name: string): string => given[given.indexOf(name) + 1] ?? '';
  assert.equal(option('--tools'), 'Read,Glob,Grep');
  assert.match(option('--add-dir'), /\/guide$/);
  assert.match(option('--allowedTools'), /mcp__sacty_helper__run/);
  assert.match(option('--mcp-config'), /helpers-[0-9a-f]{64}\.json/);
});

test('missing, altered or unexpected skills start nothing', async (t) => {
  const area = await install(t, 'touch "$notes"; reply');
  const request = skilled(sample('implement'));
  const cases: [string, Request, Files | undefined][] = [
    ['missing', request, undefined],
    ['another content', request, { ...pack, [table]: file('R-1,4\n') }],
    ['lost executable bit', request, { ...pack, [counter]: file(counterText) }],
    ['another file', request, { ...pack, 'skills/stock/new.md': file('') }],
    ['not asked for', sample('implement'), pack],
  ];
  for (const [name, asked, given] of cases) {
    assert.equal((await start(area, asked, undefined, given)).problem?.code, 'context', name);
  }
  assert.equal(existsSync(area.notes), false);
});

test('a report of unmet work keeps the edits that were already made', async (t) => {
  const unmet = [
    {
      feature: '在庫の照会',
      reason: '最新の在庫数が必要です',
      done: '登録の順序を直した',
      remaining: '実際の在庫数との照合',
    },
  ];
  const reply = { ...answer, unmet };
  const area = await install(t, 'printf changed > src/save.mjs; reply', reply);
  // A formatter that fails after the edits must not replace the report.
  const request = formattable(skilled(sample('implement')));
  assert.deepEqual(await startFormatted(area, request, failingFormatter, pack), {
    unmet,
    summary: answer.summary,
    changes: { 'src/save.mjs': file('changed') },
    usage,
  });
});

test('files that the rules protect are neither shown, lost nor changed', async (t) => {
  const protect = (rule: string): Request => {
    const request = sample('implement');
    request.files['private/plan.txt'] = file('hidden');
    request.context.denials = [{ provider: 'claude', source: 'team/agents/claude/settings.json', rule }];
    return request;
  };
  const rule = 'Read(./private/**)';
  await t.test('left out without counting as deleted', async (t) => {
    const area = await install(t, 'test ! -e private || exit 9; printf changed > src/save.mjs; reply');
    assert.deepEqual((await start(area, protect(rule))).changes, { 'src/save.mjs': file('changed') });
  });
  await t.test('written unknowingly', async (t) => {
    const area = await install(t, 'mkdir private; printf changed > private/plan.txt; reply');
    assert.equal((await start(area, protect(rule))).problem?.code, 'scope');
  });
  await t.test('a rule that leaves nothing to read', async (t) => {
    const area = await install(t, 'touch "$notes"; reply');
    const { problem } = await start(area, protect('Read'));
    assert.equal(problem?.code, 'context');
    assert.match(problem?.message ?? '', /規約の禁止を守れない/);
    assert.equal(existsSync(area.notes), false);
  });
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

test('a missing formatter stops the work before it costs', { skip: existsSync(biomeBinary) }, async (t) => {
  const area = await install(t, 'touch "$notes"; reply');
  const request = formattable(sample('implement'));
  const result = await start(area, request);
  assert.equal(result.problem?.code, 'environment');
  assert.deepEqual(result.usage, { input_tokens: 0, output_tokens: 0 });
  // An interruption is not a reason to replace the image.
  assert.equal((await start(area, request, AbortSignal.abort())).problem?.code, 'process');
  assert.equal(existsSync(area.notes), false);

  assert.equal((await start(area, { ...request, format: undefined })).problem, undefined);
  assert.equal(existsSync(area.notes), true);
});

test('the formatter is tried before the login exists and formats the edits', async (t) => {
  const area = await install(t, 'printf changed > src/save.mjs; reply');
  const script = `case "$1" in
    --version) test -z "$(ls -A home)" && test -z "$ANTHROPIC_API_KEY" ;;
    *) printf formatted ;;
  esac`;
  const { changes, formatting, problem } = await startFormatted(area, formattable(sample('implement')), script);
  assert.equal(problem, undefined);
  assert.deepEqual(changes, { 'src/save.mjs': file('formatted') });
  assert.equal(formatting?.count, 1);
});

test('a formatter that fails after the edits does not pass as success', async (t) => {
  const area = await install(t, 'printf changed > src/save.mjs; reply');
  const result = await startFormatted(area, formattable(sample('implement')), failingFormatter);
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
