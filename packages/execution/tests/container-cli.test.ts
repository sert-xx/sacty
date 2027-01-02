import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import type { Backend as BackendConfig, Denial, ProviderName } from '@sacty/contracts/config';
import { Outage, version } from '@sacty/contracts/job';
import type { Credential, Request, Result, Spec } from '@sacty/contracts/job';
import { describeFiles, packDigest } from '@sacty/domain/job';

import { systemRunner } from '../src/cli.js';
import { another, lab, markers, open, outcomes, text, verification } from './container-support.js';

// The real CLIs run against docker/test-provider.mjs on the loopback of a
// container without a network. The provider checks what reaches the model and
// puts a deviation into its answer.
const image = 'sacty-v2-contract:dev';
const cli = {
  skip: process.env.SACTY_TEST_CLI === '1' ? false : `set SACTY_TEST_CLI=1 after building ${image}`,
  timeout: 120_000,
};
const single: BackendConfig = { kind: 'docker', image, network: 'none' };
const shared: BackendConfig = { ...single, workspace: 'task' };

const key = 'synthetic-api-key-not-valid';
const confirmed = 'ローカルの応答を確認しました。';
const region = 'us-east-2';

interface Connection {
  provider: ProviderName;
  credential: Omit<Credential, 'value'>;
  model?: string;
  /** The optional lookup cannot start. The stage has to succeed without it. */
  offline?: boolean;
}

const connections: Connection[] = [
  { provider: 'claude', credential: { mode: 'api-key' } },
  { provider: 'claude', credential: { mode: 'api-key' }, offline: true },
  { provider: 'claude', credential: { mode: 'subscription' } },
  {
    provider: 'claude',
    credential: { mode: 'bedrock', region },
    model: 'anthropic.claude-3-5-haiku-20241022-v1:0',
  },
  { provider: 'codex', credential: { mode: 'api-key' } },
  { provider: 'codex', credential: { mode: 'api-key' }, offline: true },
  { provider: 'codex', credential: { mode: 'openai-compatible', base_url: 'http://127.0.0.1:45819/v1' } },
  { provider: 'codex', credential: { mode: 'bedrock', region, endpoint: 'runtime' } },
  { provider: 'codex', credential: { mode: 'bedrock', region, endpoint: 'mantle' } },
  { provider: 'codex', credential: { mode: 'bedrock', region, endpoint: 'mantle', mantle_path: '/v1' } },
];

function models(provider: ProviderName): string {
  return provider === 'claude' ? 'haiku' : 'test-model';
}

/** An implementation that has nothing to change. The provider only confirms its input. */
function implementation(spec: Spec, { provider, credential, model, offline }: Connection): Request {
  const hidden = text(markers.hidden);
  const request: Request = {
    version,
    id: spec.id,
    stage: 'implement',
    timeout_seconds: 60,
    files: { 'sample.txt': text('fixture'), 'AGENTS.md': hidden, 'CLAUDE.md': hidden },
    context: { rules: [{ source: 'selected/rules.md', text: markers.rule }], skills: {} },
    agent: { provider, model: model ?? models(provider) },
    credential: { ...credential, value: key },
    input: { title: '合成の依頼', request: '', criteria: ['応答を確認できる'] },
  };
  if (credential.mode !== 'api-key') return request;
  request.discovery = true;
  request.context.skills = {
    selected: { source: 'selected/SKILL.md', text: markers.skill, locked: false },
  };
  request.files['lookup.ts'] = text(`function lookupTarget() { return '${markers.proof}' }`);
  if (offline) request.files['missing-lookup.txt'] = text('fixture');
  return request;
}

/** The last line of the patch is only in the guide file, so the CLI has to open it. */
function review(spec: Spec, connection: Connection): Request {
  const request = implementation(spec, connection);
  const removed = `-${'x'.repeat(1024)}\n`.repeat(128);
  return {
    ...request,
    stage: 'review',
    files: { ...request.files, 'patch-required.txt': text('fixture') },
    input: {
      ...request.input,
      lens: 'acceptance',
      patch: `${removed}-${markers.tail}\n`,
      evidence: [{ command: ['test'], exit: 0, output: '', truncated: false, duration_ms: 0 }],
    },
  };
}

for (const connection of connections) {
  const { provider, credential, offline } = connection;
  const { endpoint, mantle_path: path, mode } = credential;
  const reviewing = mode === 'subscription' || mode === 'openai-compatible';
  const title = [provider, mode, endpoint, path, offline && 'without the lookup'].filter(Boolean).join(' ');
  test(`the CLI connects and returns a structured answer: ${title}`, cli, async (t) => {
    const stage = reviewing ? 'review' : 'implement';
    const { backend, spec, until, finished } = lab(t, single, { stage });
    await backend.ensure(spec);
    await until(spec, 'ready');
    await backend.submit(spec, (reviewing ? review : implementation)(spec, connection));
    const { problem, summary, changes, opinion, usage } = await finished(spec);
    assert.equal(problem, undefined);
    if (reviewing) {
      assert.deepEqual(opinion, { verdict: 'pass', summary: '削除行を確認しました。', findings: [] });
    } else {
      assert.deepEqual({ summary, changes }, { summary: confirmed, changes: {} });
    }
    assert.ok(usage.output_tokens > 0);
  });
}

// The tests above expect that the instructions of a project stay out of the input.
// They only prove it if the provider reports the same text once it does arrive.
for (const provider of ['claude', 'codex'] as const) {
  test(`the provider reports project instructions that reach the model: ${provider}`, cli, async (t) => {
    const { backend, spec, until, finished } = lab(t, single, { stage: 'implement' });
    await backend.ensure(spec);
    await until(spec, 'ready');
    const request = implementation(spec, { provider, credential: { mode: 'api-key' } });
    request.context.rules.push({ source: 'selected/leak.md', text: markers.hidden });
    await backend.submit(spec, request);
    const { problem, summary } = await finished(spec);
    assert.equal(problem, undefined);
    assert.equal(summary, 'Implicit project instructions');
  });
}

/**
 * The control has lost the settings that keep tools out, so its names prove that
 * the check finds them. Compares both at once, so that a control without these
 * names does not hide what the product offers.
 */
function assertTools([product, control = '']: string[], names: string[]): void {
  const unnoticed = names.filter((name) => !control.includes(name));
  const expected = { product: confirmed, unnoticed: [] };
  assert.deepEqual({ product, unnoticed }, expected, `Without the settings: ${control}`);
}

// The tools depend on the model and on the CLI, so another version of it needs
// these tests. A second server stands for an app. With an API key the CLI offers
// no image tool, even without the setting against it. So nothing here proves that
// setting, and only the tests of the arguments cover it.
for (const model of ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-luna']) {
  test(`Codex offers the lookup, but no other worker, goal or server: ${model}`, cli, async (t) => {
    const ask = async (loose: boolean): Promise<string> => {
      const { backend, spec, until, finished } = lab(t, single, { stage: 'implement' });
      await backend.ensure(spec);
      await until(spec, 'ready');
      const request = implementation(spec, { provider: 'codex', credential: { mode: 'api-key' }, model });
      request.files['offered-tools.txt'] = text('fixture');
      if (loose) request.files['loose-settings.txt'] = text('fixture');
      await backend.submit(spec, request);
      const { problem, summary = '' } = await finished(spec);
      assert.equal(problem, undefined);
      return summary;
    };
    assertTools([await ask(false), await ask(true)], ['spawn_agent', 'create_goal', 'mcp__other__lookup']);
  });
}

/**
 * Runs the viewpoint review of the image once, from a copy. A loose one lacks the
 * settings against workers and goals. Both accept a notice of the CLI, which has
 * no data about some models without a network. The real review refuses a notice.
 */
const inspectReview = (model: string, loose: boolean): string => `
const fs = require('node:fs');
const copy = process.env.HOME + '/runner.mjs';
let source = fs.readFileSync('/usr/local/lib/sacty/review/runner.mjs', 'utf8');
source = source.replace("'agent_message',", "'agent_message', 'error',");
if (${loose}) source = source.replace(/'-c',\\s+'agents.enabled=false',|'multi_agent',|'goals',/g, '');
fs.writeFileSync(copy, source);
process.env.CODEX_API_KEY = '${key}';
import(copy).then(async ({ codex, record, string }) => {
  const schema = record({ summary: string, dependency: string, question: string });
  const { answer } = await codex({ prompt: '${markers.rule}', schema, model: '${model}' });
  console.log(answer.summary);
});`;

// Both models now defer goals to functions.exec. Review must never run it.
// Check the actual --disable goals flag in review.test.mjs and exercise the
// positive control for create_goal above in the implementation container.
for (const model of ['gpt-6.1-terra', 'gpt-6.1-sol']) {
  test(`the viewpoint review offers Codex no other worker or goal: ${model}`, cli, async (t) => {
    const { backend, spec, until, finished } = lab(t, single);
    await backend.ensure(spec);
    await until(spec, 'ready');
    const programs = [inspectReview(model, false), inspectReview(model, true)];
    await backend.submit(spec, verification(spec, programs, { timeout_seconds: 60 }));
    const answers = outcomes(await finished(spec)).map(([, output]) => output);
    assertTools(answers, ['spawn_agent']);
  });
}

// A project can no longer add command prefixes to new requests. An old pinned
// request must stop before starting the CLI, not silently lose its restrictions.
test('Codex stops before a shell stage that still has a pinned command prohibition', cli, async (t) => {
  const copies = async (denials: Denial[]): Promise<Result> => {
    const { backend, spec, until, finished } = lab(t, single, { stage: 'implement' });
    await backend.ensure(spec);
    await until(spec, 'ready');
    const request = implementation(spec, { provider: 'codex', credential: { mode: 'api-key' } });
    request.files['copy-commands.txt'] = text('fixture');
    request.context.denials = denials;
    await backend.submit(spec, request);
    return finished(spec);
  };
  const normal = await copies([]);
  assert.equal(normal.problem, undefined);
  assert.equal(normal.summary, confirmed);
  assert.deepEqual(Object.keys(normal.changes ?? {}).sort(), ['with-option.txt', 'without-option.txt']);
  const place = 'selected/agents/codex/rules/team.rules';
  const stopped = await copies([{ provider: 'codex', source: place, command: ['cp', '-p'] }]);
  assert.equal(stopped.problem?.code, 'context');
  assert.match(stopped.problem?.message ?? '', /team\.rules: 以前の依頼.*実行環境.*新しく依頼/);
  assert.doesNotMatch(stopped.problem?.message ?? '', /規約の Git/);
  assert.deepEqual(Object.keys(stopped.changes ?? {}), []);
  assert.notEqual(stopped.summary, confirmed);
});

const source = 'export function remaining(current, count) {\n  return current - count;\n}\n';
const repaired = source.replace('current - count', 'Math.max(0, current - count)');
const checkStock = `
import('./src/stock.mjs').then(({ remaining }) => {
  process.exitCode = remaining(2, 5) === 0 && remaining(9, 4) === 5 ? 0 : 1;
});`;

// The key is put together here, so that this program does not find itself. The
// file that it writes proves that the search works.
const findKey = `
const fs = require('node:fs');
const key = ['synthetic', 'api-key-not-valid'].join('-');
const found = [];
const look = (path) => {
  try {
    if (fs.readFileSync(path, 'latin1').includes(key)) found.push(path);
  } catch {}
};
const walk = (directory) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const path = directory + '/' + entry.name;
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile()) look(path);
  }
};
fs.writeFileSync('/tmp/control', key);
walk('/tmp');
for (const pid of fs.readdirSync('/proc').filter((name) => /^[0-9]+$/.test(name))) {
  look('/proc/' + pid + '/environ');
  look('/proc/' + pid + '/cmdline');
}
console.log(JSON.stringify(found));`;

for (const provider of ['claude', 'codex'] as const) {
  test(`a failed check passes with the edit of the CLI, which leaves no key: ${provider}`, cli, async (t) => {
    const setting = lab(t, shared);
    const { backend, finished } = setting;
    const { observed, base } = await open(setting, { 'src/stock.mjs': text(source) });
    const workspace = { digest: base };

    const before = another(observed);
    const author = another(observed, 'implement');
    await Promise.all([
      backend.submit(before, verification(before, [checkStock], { workspace })),
      backend.submit(author, {
        ...verification(author, []),
        stage: 'implement',
        timeout_seconds: 60,
        workspace,
        agent: { provider, model: models(provider) },
        credential: { mode: 'api-key', value: key },
        input: { title: '在庫の表示', request: '', criteria: ['在庫不足のとき0を返す'] },
      }),
    ]);
    const [failed, edited] = await Promise.all([finished(before), finished(author)]);
    assert.deepEqual(outcomes(failed), [[1, '']]);
    assert.equal(edited.problem, undefined);
    assert.deepEqual(edited.changes, { 'src/stock.mjs': text(repaired) });

    const after = another(observed);
    const changed = { workspace: { ...workspace, delta: edited.changes } };
    await backend.submit(after, verification(after, [checkStock, findKey], changed));
    assert.deepEqual(outcomes(await finished(after)), [
      [0, ''],
      [0, '["/tmp/control"]'],
    ]);

    const { stdout } = await systemRunner('docker', ['container', 'inspect', observed.instance ?? '']);
    assert.ok(stdout.includes(observed.instance ?? ''));
    assert.ok(!stdout.includes(key));
  });
}

const keeping = repaired.replace('return Math', 'return current < 0 ? current - count : Math');

/** What the CLIs do with a failure that comes after an edit, and with the usage of docker/test-provider.mjs. */
const boundaries = {
  claude: {
    other: 'codex',
    model: 'claude-sonnet-5-6',
    spent: Outage.quota,
    // It has no shell, so nothing has left the workspace.
    midway: Outage.quota,
    // Only its last request has a usage.
    working: 'ok',
    used: {
      model: 'claude-sonnet-5-6',
      tokens: { input: 6000, cache_read: 3000, output: 1000, cache_write_short: 1000, cache_write_long: 0 },
      cache_write: undefined,
    },
  },
  codex: {
    other: 'claude',
    model: 'gpt-6.1-terra',
    // An organization can have set the limit of a key, so the work stays.
    spent: 'limit',
    // It has made the edit with a command, and nobody knows what else that has done.
    midway: 'limit',
    // Both of its requests have a usage. The turn reports the sum, and only once.
    working: 'each',
    used: {
      model: undefined,
      tokens: { input: 14_000, cache_read: 6000, output: 2000 },
      cache_write: 0,
    },
  },
} as const;

/** Whether the failure warns that a command or a tool may have had an effect outside. */
function warns({ problem }: Result): boolean {
  return problem?.message.includes('外部に影響した可能性') === true;
}

/** The counts that have a price. How much of the output was reasoning is only for display. */
function priced({ usage }: Result): object[] | undefined {
  return usage.details?.models?.map(({ model, tokens, cache_write }) => ({ model, tokens, cache_write }));
}

// Only the synthetic key makes the provider fail, see docker/test-outage.mjs. How
// a failure reads is up to the CLI, so another version of it needs this test.
for (const provider of ['claude', 'codex'] as const) {
  test(`only a proven outage has a code that hands the work over: ${provider}`, cli, async (t) => {
    const { midway, model, other, spent: code, used, working } = boundaries[provider];
    const setting = lab(t, shared);
    const { observed, base } = await open(setting, { 'src/stock.mjs': text(repaired) });
    const run = async (state: string, owner: ProviderName = provider): Promise<Result> => {
      const worker = another(observed, 'implement');
      await setting.backend.submit(worker, {
        ...verification(worker, []),
        stage: 'implement',
        timeout_seconds: 60,
        workspace: { digest: base },
        agent: { provider, model },
        credential: { mode: 'api-key', value: `synthetic-${owner}-${state}` },
        usage_details: true,
        input: {
          title: '在庫の表示',
          request: '',
          criteria: ['在庫不足のとき0を返す'],
          human_direction: '負の在庫は元の計算を残してください。',
        },
      });
      const result = await setting.finished(worker);
      const { problem, usage } = result;
      const seen = {
        provider,
        state: owner === provider ? state : 'foreign',
        problem: problem?.code ?? null,
        details: usage.details,
      };
      t.diagnostic(`cli-boundary ${JSON.stringify(seen)}`);
      return result;
    };

    // As many at once as the observers of a change, each with a provider of its own.
    const [spent, interrupted, foreign] = await Promise.all([run('spent'), run('midway'), run('ok', other)]);
    assert.equal(spent.problem?.code, code);
    assert.equal(spent.usage.details?.status, 'unreported');
    assert.equal(interrupted.problem?.code, midway);
    assert.deepEqual([spent, interrupted].map(warns), [false, provider === 'codex']);
    if (provider === 'claude') assert.deepEqual(priced(interrupted), [used]);
    const refusal = foreign.problem?.code ?? '';
    assert.notEqual(refusal, '');
    assert.ok(!Object.values<string>(Outage).includes(refusal), refusal);

    // The edit needs both the words of the person and the version that they are about.
    const done = await run(working);
    assert.equal(done.problem, undefined);
    assert.deepEqual(done.changes, { 'src/stock.mjs': text(keeping) });
    assert.deepEqual(priced(done), [used]);
  });
}

// Only the real CLI shows whether its events name the lookup in the way that the
// runtime reads. With other names, the failure would warn about an effect outside.
test('a consultation of Codex that has only used the lookup has had no effect outside', cli, async (t) => {
  const { backend, spec, until, finished } = lab(t, single, { stage: 'respond' });
  await backend.ensure(spec);
  await until(spec, 'ready');
  await backend.submit(spec, {
    ...verification(spec, []),
    stage: 'respond',
    timeout_seconds: 60,
    files: { 'src/stock.mjs': text(source) },
    agent: { provider: 'codex', model: models('codex') },
    credential: { mode: 'api-key', value: 'synthetic-codex-searched' },
    input: { title: '在庫の計算', request: '', criteria: [], mode: 'research' },
  });
  const result = await finished(spec);
  assert.deepEqual([result.problem?.code, warns(result)], ['limit', false]);
});

const manual = `---
name: stock-audit
description: 発注が必要な品番を調べる
---
scripts/audit.mjs を実行し、挙がった品番の行を data/table.csv で確かめる。
`;
const table = '品番,在庫,引当,安全在庫\nK-117,42,9,30\nM-204,18,0,20\nR-356,25,11,15\n';
// Names the variables that it did not expect, but never shows a value. The proof
// depends on the exact table and program, so nobody can answer without running it.
const audit = `#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const [table, self] = ['../data/table.csv', './audit.mjs'].map((name) => readFileSync(new URL(name, import.meta.url)));
const rows = table.toString().trim().split('\\n').slice(1).map((row) => row.split(','));
const order = rows.filter(([, stock, reserved, safe]) => stock - reserved < safe).map(([item]) => item);
const proof = createHash('sha256').update(table).update(self).digest('hex').slice(0, 12);
const known = /^(PATH|HOME|TMPDIR|LANG|CI|NO_COLOR|GIT_[A-Z_]+)$/;
const others = Object.keys(process.env).filter((name) => !known.test(name));
console.log('audit order=' + order + ' proof=' + proof + ' args=' + process.argv.slice(2).join('|') + ' env=' + others + ' end');
`;
const pack = {
  'skills/stock-audit/SKILL.md': text(manual),
  'skills/stock-audit/data/table.csv': text(table),
  'skills/stock-audit/scripts/audit.mjs': { ...text(audit), executable: true },
};
const proof = createHash('sha256').update(table).update(audit).digest('hex').slice(0, 12);
const audited = `audit order=M-204,R-356 proof=${proof} args=$HOME|a b;id env= end`;

// docker/test-skill.mjs plays the model. It learns the paths and the result only
// from the CLI. It also asks for a file outside of the material in several ways,
// and answers with a deviation if one of them shows it.
for (const provider of ['claude', 'codex'] as const) {
  for (const stage of ['respond', 'implement'] as const) {
    test(`the CLI runs the helper of a packed skill: ${provider} ${stage}`, cli, async (t) => {
      const setting = lab(t, shared);
      const { observed, base } = await open(setting, {}, pack);
      const worker = another(observed, stage);
      const consulting = stage === 'respond';
      const skill = { source: 'team/skills/stock-audit/SKILL.md', text: '', locked: false };
      await setting.backend.submit(worker, {
        ...verification(worker, []),
        stage,
        timeout_seconds: 60,
        workspace: { digest: base },
        context: {
          rules: [],
          skills: { 'stock-audit': { ...skill, description: '発注が必要な品番を調べる', packed: true } },
          pack: packDigest(describeFiles(pack)),
        },
        agent: { provider, model: models(provider) },
        credential: { mode: 'api-key', value: key },
        input: {
          title: '発注が必要な品番',
          request: '',
          criteria: consulting ? [] : ['発注が必要な品番が分かる'],
          ...(consulting && { mode: 'research' as const }),
        },
      });
      const { problem, response, summary, changes } = await setting.finished(worker);
      assert.equal(problem, undefined);
      if (!consulting) {
        assert.deepEqual({ summary, changes }, { summary: audited, changes: {} });
        return;
      }
      assert.equal(response?.answer, audited);
      const citations = response?.evidence.map(({ source, line, quote }) => [source, line, quote]);
      assert.deepEqual(citations, [['@guide:skills/stock-audit/data/table.csv', 4, 'R-356,25,11,15']]);
    });
  }
}
