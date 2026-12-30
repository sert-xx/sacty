import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Denial } from '@sacty/contracts/config';
import type { Request } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { short } from '@sacty/domain/policy';
import { safeSource } from '@sacty/system/worktree/paths';

import {
  type Invocation,
  prepare,
  ProhibitionError,
  type Support,
  withPermittedFiles,
} from '../../src/invocation.js';
import { file, sample } from '../prompt/requests.js';

const workspace = '/tmp/attempt/source';
const guide = '/tmp/attempt/guide';
const source = 'team/agents';

type Started = Invocation & { home: string };

/** A text is a rule for Claude Code, and a list is a command for Codex. */
function forbid(request: Request, ...rules: (string | string[] | Denial)[]): Request {
  const denials = rules.map((rule): Denial => {
    if (typeof rule === 'string') return { provider: 'claude', source, rule };
    return Array.isArray(rule) ? { provider: 'codex', source, command: rule } : rule;
  });
  return { ...request, context: { ...request.context, denials } };
}

async function temporary(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'sacty-prohibitions-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function start(t: TestContext, request: Request, support: Support = {}): Promise<Started> {
  const home = await temporary(t);
  const promise = { checksChanges: true, ...support };
  return { ...(await prepare(request, workspace, home, guide, promise)), home };
}

function option({ args }: Invocation, name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

/** Everything that the CLI receives, without the place of the attempt. */
function received({ args, home, input }: Started): string {
  return JSON.stringify([args, input]).replaceAll(home, '/home');
}

const consultation = sample('respond', { mode: 'ask' });
const inlineObservation = sample('observe', { lens: 'scope', patch: '+a\n', source_paths: ['src'] }, 'codex');
/** Only the size of the files decides that this one gets a shell. */
const largeObservation: Request = { ...inlineObservation, files: { 'src/a.txt': file('a'.repeat(8192)) } };
const choice = sample(
  'choose',
  {
    options: [
      { name: 'node', context: 'team' },
      { name: 'java', context: 'team' },
    ],
  },
  'codex',
);

const pack: Files = { 'skills/audit/SKILL.md': file('手順'), 'skills/audit/table.csv': file('a,1\n') };
function packed(request: Request): Request {
  const skills = { audit: { source, text: '', locked: false, packed: true as const } };
  return { ...request, context: { ...request.context, skills, pack: 'a'.repeat(64) } };
}

test('a file that must not be read is left out for the CLI of the rule', () => {
  const files: Files = { 'private/a.txt': file('a'), 'src/a.txt': file('a') };
  const request = forbid({ ...sample('plan'), files }, 'Read(./private/**)');
  assert.deepEqual(withPermittedFiles(request), { ...request, files: { 'src/a.txt': file('a') } });
  // Other callers recognize by its identity that nothing was left out.
  const other: Request = { ...request, agent: { provider: 'codex' } };
  const editing = forbid({ ...sample('plan'), files }, 'Edit(./private/**)');
  for (const unchanged of [other, editing]) assert.equal(withPermittedFiles(unchanged), unchanged);
});

test('Claude Code receives the path rules in the notations that it applies', async (t) => {
  const rules = ['Read(/private/**)', 'Read(note.txt)', 'Write(./dist/**)', 'Read(//etc/**)', 'Bash(rm:*)'];
  const denied = async (run: Started): Promise<unknown> => {
    const path = option(run, '--settings') ?? '';
    assert.equal(path, join(run.home, 'limits.json'));
    assert.equal((await stat(path)).mode & 0o777, 0o400);
    return JSON.parse(await readFile(path, 'utf8'));
  };
  const reading = ['Read(./private/**)', 'Read(**/note.txt)', 'Read(**/note.txt/**)', 'Read(//etc/**)'];
  const planner = await start(t, forbid(sample('plan'), ...rules));
  assert.deepEqual(await denied(planner), { permissions: { deny: reading } });

  const author = await start(t, forbid(sample('implement'), ...rules));
  const deny = [
    'Read(./private/**)',
    'Edit(./private/**)',
    'Read(**/note.txt)',
    'Read(**/note.txt/**)',
    'Edit(**/note.txt)',
    'Edit(**/note.txt/**)',
    'Edit(./dist/**)',
    'Read(//etc/**)',
    'Edit(//etc/**)',
    // Otherwise the author could lift the rules.
    `Edit(/${author.home}/**)`,
  ];
  assert.deepEqual(await denied(author), { permissions: { deny } });
});

test('a tool is left out if the stage can do without it', async (t) => {
  const tools = async (request: Request, support?: Support): Promise<string | undefined> =>
    option(await start(t, request, support), '--tools');
  assert.equal(await tools(forbid(sample('implement'), 'Write')), 'Read,Glob,Grep,Edit');
  assert.equal(await tools(forbid(sample('plan'), 'Edit', 'Write')), 'Read');
  assert.equal(await tools(forbid(sample('plan'), 'Glob')), 'Read');
  assert.equal(await tools(packed(sample('plan')), { pack }), 'Read,Glob,Grep');
  assert.equal(await tools(forbid(packed(sample('plan')), 'Grep'), { pack }), 'Read');

  const plan = await start(t, { ...forbid(sample('plan'), 'Grep'), discovery: true });
  assert.ok(!received(plan).includes('sacty-runtime'));
  assert.ok(!plan.input.includes('operation=related'));
});

function review(header: string): Request {
  return sample('review', { lens: 'scope', patch: `${header}\n@@ -1 +1 @@\n-a\n+b\n` });
}
const hooks: Denial = { provider: 'claude', source, unenforceable: 'hooks は実行できません' };
const refused: [name: string, request: Request, support?: Support][] = [
  ['a rule that cannot be reproduced', forbid(sample('plan'), hooks)],
  ['such a rule without any tool', forbid(consultation, hooks)],
  ['a reason that is too long', forbid(sample('plan'), { ...hooks, unenforceable: '長'.repeat(500) })],
  ['no reading', forbid(consultation, 'Read')],
  ['no reading of any path', forbid(sample('plan'), 'Read(//**)')],
  ['no search in a consultation', forbid(consultation, 'Glob')],
  ['no search among many files', forbid(sample('implement'), 'Grep')],
  ['no editing for an author', forbid(sample('implement'), 'Edit(**)')],
  ['a hidden file in the workspace', forbid(sample('plan'), 'Read(./src/**)')],
  [
    'a hidden file in the patch',
    forbid(review('diff --git a/private/a b.txt b/private/a b.txt'), 'Read(./private/**)'),
  ],
  [
    'a hidden file with a quoted name',
    forbid(review('diff --git "a/private/\\"a\\".txt" "b/private/\\"a\\".txt"'), 'Read(**/"a".txt)'),
  ],
  ['a workspace in a forbidden place', forbid(sample('plan'), 'Read(//tmp/**)')],
  ['a workspace that cannot be edited', forbid(sample('implement'), 'Edit(//tmp/*)')],
  ['a hidden file of a skill', forbid(packed(sample('plan')), 'Read(//**/*.csv)'), { pack }],
  ['changes that nobody checks', forbid(sample('implement'), 'Edit(./dist/**)'), { checksChanges: false }],
  ['no shell for the author', forbid(sample('implement', {}, 'codex'), ['bash'])],
  ['no shell for a reader', forbid(sample('plan', {}, 'codex'), ['git', 'push'], ['sh', '-c'])],
  ['a command of three words', forbid(sample('plan', {}, 'codex'), ['git', 'push', '-f'])],
  ['a command by its path', forbid(sample('review', { lens: 'scope' }, 'codex'), ['/usr/bin/git', 'push'])],
  ['no shell for a large observation', forbid(largeObservation, ['bash'])],
  ...['Read(./[ab]/**)', 'Read(a/../b)', 'Edit(!a)', 'Read(./{a,b})', 'Skill(audit)', 'Read(', ''].map(
    (rule): [string, Request] => [`the notation ${rule}`, forbid(sample('plan'), rule)],
  ),
];

for (const [name, request, support] of refused) {
  test(`the CLI is not started with ${name}`, async (t) => {
    await assert.rejects(start(t, request, support), (error) => {
      assert.ok(error instanceof ProhibitionError);
      // It becomes the message of a problem, which must not quote a rule.
      assert.ok(short(error.message, 400), error.message);
      for (const text of ['**', 'private', 'push', 'audit']) assert.ok(!error.message.includes(text), text);
      return true;
    });
  });
}

test('the reason names the source of a rule that cannot be reproduced', async (t) => {
  await assert.rejects(start(t, forbid(sample('plan'), hooks)), /team\/agents: hooks は実行できません。/);
  // An accepted request keeps its CLI and its rules, so only a new one can go on.
  await assert.rejects(
    start(t, forbid(consultation, 'Read')),
    /team\/agents: すべてのファイル.*新しく依頼してください。$/,
  );
});

test('a rule without an effect on the stage changes nothing', async (t) => {
  const unaffected: [Request, ...(string | string[])[]][] = [
    [sample('implement'), 'Bash(git push:*)', 'WebFetch', 'mcp__stock__*', 'Task', 'Edit(~/notes/**)', ['git']],
    [sample('implement', {}, 'codex'), 'Read', 'Edit(./dist/**)', 'Bash', 'unclear ('],
    [consultation, 'Edit', 'Write', 'Bash'],
    // Without a shell, even a rule that the CLI could not keep has no effect.
    [sample('respond', { mode: 'ask' }, 'codex'), ['git', 'push'], ['bash']],
    [inlineObservation, ['git', 'push'], ['bash']],
    [choice, ['git', 'push'], ['bash']],
  ];
  for (const [request, ...rules] of unaffected) {
    const plain = received(await start(t, request));
    const run = await start(t, forbid(request, ...rules));
    assert.equal(received(run), plain, request.stage);
    await assert.rejects(stat(join(run.home, 'codex', 'rules')), { code: 'ENOENT' });
  }
});

test('Codex receives nothing but the prohibitions for the commands of its shell', async (t) => {
  const commands = [['mkdir', '-p'], ['touch'], ['cp', '-r'], ['cp', '-a'], ['ln', '-s']];
  // The real CLI was seen to refuse the direct calls with exactly this file.
  const expected = `prefix_rule(pattern = ["mkdir","-p"], decision = "forbidden")
prefix_rule(pattern = ["touch"], decision = "forbidden")
prefix_rule(pattern = ["cp","-r"], decision = "forbidden")
prefix_rule(pattern = ["cp","-a"], decision = "forbidden")
prefix_rule(pattern = ["ln","-s"], decision = "forbidden")
`;
  const launch = ({ args, home }: Started): string => JSON.stringify(args).replaceAll(home, '/home');
  for (const request of [sample('plan', {}, 'codex'), sample('implement', {}, 'codex'), largeObservation]) {
    const plain = await start(t, request);
    const run = await start(t, forbid(request, ...commands, 'Bash(rm:*)'));
    const folder = join(run.env.CODEX_HOME ?? '', 'rules');
    assert.deepEqual(await readdir(folder), ['prohibitions.rules']);
    const path = join(folder, 'prohibitions.rules');
    assert.equal(await readFile(path, 'utf8'), expected);
    assert.equal((await stat(path)).mode & 0o777, 0o600);

    // No other setting may change with it.
    assert.equal(launch(run), launch(plain), request.stage);
    assert.deepEqual(Object.keys(run.env), Object.keys(plain.env));
    assert.ok(run.input.includes('["mkdir -p","touch","cp -r","cp -a","ln -s"]'), request.stage);
    assert.ok(run.input.includes('できなかったこととして伝えてください'));
  }
});

test('a consultation is not told what a hidden file contains', async (t) => {
  const files = { 'src/a.txt': file('visible text'), 'private/b.txt': file('hidden text') };
  const run = await start(t, forbid({ ...consultation, files }, 'Read(./private/**)'));
  const index = await readFile(join(run.home, 'sources.json'), 'utf8');
  assert.ok(index.includes('visible text'));
  for (const text of [index, received(run)]) {
    assert.ok(!text.includes('hidden text'));
    assert.ok(!text.includes('private/b.txt'));
  }
  assert.ok(run.input.includes('読み取りを禁止された対象'));
});

const helpers = '/tmp/attempt/home/helpers.json';

test('approved helpers get a server of their own', async (t) => {
  const reviewing = sample('review', { lens: 'scope', patch: '+a\n' });
  const stages = [consultation, sample('plan'), sample('implement'), reviewing];
  const command = '/usr/local/bin/sacty-runtime';
  for (const request of stages) {
    const guarded = forbid(request, 'Read(./private/**)', 'Edit(./dist/**)', 'mcp__stock__*');
    const claude = await start(t, guarded, { helpers });
    const { mcpServers: servers } = JSON.parse(option(claude, '--mcp-config') ?? '');
    assert.deepEqual(servers.sacty_helper, { type: 'stdio', command, args: ['helpers', helpers] });
    assert.equal(Object.hasOwn(servers, 'sacty'), request.stage === 'respond');
    assert.ok(option(claude, '--allowedTools')?.endsWith('mcp__sacty_helper__run'), request.stage);

    const codex = await start(t, { ...guarded, agent: { provider: 'codex' } }, { helpers });
    const setting = `mcp_servers.sacty_helper={command="${command}",args=["helpers","${helpers}"],required=true,default_tools_approval_mode="approve"}`;
    assert.ok(codex.args.includes(setting), request.stage);
  }
});

const runnable: Files = {
  ...pack,
  'skills/audit/scripts/audit.mjs': { ...file('#!/usr/bin/env node\n'), executable: true },
};
const codexConsultation = sample('respond', { mode: 'ask' }, 'codex');

test('rules for other commands leave the helpers to every stage that starts', async (t) => {
  const rules = ['Bash(rm:*)', 'Bash(git push:*)', 'Read(./private/**)', 'WebFetch', ['rm'], ['git', 'push']];
  const authors = [sample('implement'), sample('implement', {}, 'codex')];
  for (const request of [consultation, sample('plan'), ...authors, codexConsultation]) {
    const run = await start(t, forbid(packed(request), ...rules), { helpers, pack: runnable });
    assert.ok(run.args.join('\n').includes('sacty_helper'), request.stage);
    assert.ok(run.input.includes('sacty_helper の run で起動できます'), request.stage);
    // They must not become the way around a rule.
    assert.ok(run.input.includes('禁止された操作の代わりに、補助を使わないで'), request.stage);
  }
  const free = await start(t, packed(sample('implement')), { helpers, pack: runnable });
  assert.ok(!free.input.includes('禁止された操作'));
});

test('no helper can get around a rule for itself, its start, a shell or the container', async (t) => {
  const withheld = [
    ...['Bash', 'Bash(node:*)', 'Bash(./scripts/audit.mjs)', 'Bash(git*)', 'Read(//etc/**)'].map((rule) =>
      forbid(packed(sample('implement')), rule),
    ),
    ...[['bash'], ['node']].map((command) => forbid(packed(codexConsultation), command)),
    forbid(packed(sample('implement', {}, 'codex')), ['node']),
  ];
  for (const request of withheld) {
    const run = await start(t, request, { helpers, pack: runnable });
    assert.ok(!received(run).includes('sacty_helper'));
    assert.ok(run.input.includes('スキルの補助を起動できません'));
  }
  const chosen = await start(t, choice, { helpers });
  assert.equal(received(chosen), received(await start(t, choice)));
});

// No argument of Codex keeps it from reading its settings in the workspace.
test('a project cannot bring settings for a CLI', () => {
  for (const name of [
    '.codex/config.toml',
    '.codex/rules/allow.rules',
    'src/.codex/config.toml',
    '.agents/skills/a/SKILL.md',
    '.claude/settings.json',
    '.mcp.json',
  ]) {
    assert.ok(!safeSource(name), name);
  }
});
