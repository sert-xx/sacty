import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Backend as BackendConfig, ProviderName } from '@sacty/contracts/config';
import { version } from '@sacty/contracts/job';
import type { Credential, Request, Spec } from '@sacty/contracts/job';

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
