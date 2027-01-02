import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Credential, Request } from '@sacty/contracts/job';

import { baseEnv, type Invocation, prepare, SourceIndexError } from '../src/invocation.js';
import { MissingConnection, runtimeConnection } from '../src/invocation/runtime-connection.js';
import { decision, document, file, sample, secret } from './prompt/requests.js';

const providers: ProviderName[] = ['claude', 'codex'];
const login = JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: secret } });

async function temporary(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'sacty-invocation-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function start(t: TestContext, request: Request): Promise<Invocation & { home: string }> {
  const home = await temporary(t);
  return { ...(await prepare(request, '/workspace', home, '/tmp/guide')), home };
}

function option({ args }: Invocation, name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

/** The settings that Codex receives on its command line. */
function settings({ args }: Invocation): string[] {
  return args.filter((_, i) => args[i - 1] === '-c');
}

test('a task-owned Codex connection survives independent parallel sessions', async (t) => {
  const root = await temporary(t);
  const directory = join(root, 'configured');
  await mkdir(directory);
  const config =
    'model_provider="local"\n[model_providers.local]\nbase_url="https://model.example/v1"\nenv_key="MODEL_ACCESS"\n';
  await writeFile(join(directory, 'config.toml'), config);
  const variables = {
    HOME: root,
    CODEX_HOME: directory,
    MODEL_ACCESS: secret,
    UNRELATED_EXAMPLE: 'not-shared',
  };
  for (const [name, value] of Object.entries(variables)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
  }
  const request: Request = { ...sample('implement', {}, 'codex'), credential: { mode: 'runtime', value: '' } };
  const [one, two] = await Promise.all([start(t, request), start(t, request)]);
  assert.notEqual(one.last, two.last);
  assert.notEqual(option(one, '--output-schema'), option(two, '--output-schema'));
  for (const run of [one, two]) {
    assert.equal(run.env.HOME, root);
    assert.equal(run.env.CODEX_HOME, directory);
    assert.equal(run.env.MODEL_ACCESS, secret);
    assert.equal(run.runtimeKey, 'MODEL_ACCESS');
    assert.equal(run.env.UNRELATED_EXAMPLE, undefined);
    assert.ok(run.args.includes('--ephemeral'));
    assert.ok(
      settings(run).some(
        (entry) => entry.startsWith('shell_environment_policy.exclude=') && entry.includes('MODEL_ACCESS'),
      ),
    );
    assert.doesNotMatch(settings(run).join(), /model_provider|base_url/);
    assert.ok(!JSON.stringify([run.args, run.input, request]).includes(secret));
    assert.ok(!(await readdir(run.home)).includes('codex'));
  }
  assert.deepEqual(await readdir(directory), ['config.toml']);
  assert.equal(await readFile(join(directory, 'config.toml'), 'utf8'), config);
});

test('runtime honours the default home and fails closed on an unusable selected provider', async (t) => {
  const HOME = await temporary(t);
  const root = join(HOME, '.codex');
  await mkdir(root);
  for (const source of [{}, { HOME }, { HOME, CODEX_HOME: 'relative' }]) {
    await assert.rejects(runtimeConnection(source), MissingConnection);
  }
  const local = { HOME, CODEX_API_KEY: secret };
  assert.deepEqual(await runtimeConnection(local), local);
  await writeFile(join(root, 'auth.json'), 'managed-by-cli');
  assert.deepEqual(await runtimeConnection({ HOME }), { HOME });
  const header = 'model_provider="private"\n[model_providers.private]\nbase_url="https://example.test"\n';
  const config = join(root, 'config.toml');
  await writeFile(config, header);
  assert.deepEqual(await runtimeConnection(local), { HOME });
  for (const body of [
    'bad[',
    'model_provider="missing"',
    header.replace('https:', 'http:'),
    header + 'env_key="MODEL_ACCESS"',
    header + 'env_key="NODE_OPTIONS"',
    header + 'env_http_headers={Authorization="MODEL_ACCESS"}',
    header + 'env_key="HOME"',
  ]) {
    await writeFile(config, body);
    await assert.rejects(runtimeConnection({ ...local, NODE_OPTIONS: secret }), (error: unknown) => {
      assert.ok(error instanceof MissingConnection);
      assert.doesNotMatch(error.message, /private|MODEL_ACCESS|NODE_OPTIONS|example\.test|synthetic/);
      return true;
    });
  }
});

test('the base environment passes on nothing but the search path', (t) => {
  process.env.SACTY_TEST_UNRELATED = 'unrelated';
  t.after(() => delete process.env.SACTY_TEST_UNRELATED);
  const { PATH, ...env } = baseEnv('/home', '/home/tmp');
  assert.equal(PATH, process.env.PATH);
  assert.deepEqual(env, {
    HOME: '/home',
    TMPDIR: '/home/tmp',
    LANG: 'C.UTF-8',
    CI: '1',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  });
});

const claudeNames = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'DISABLE_AUTOUPDATER',
];
const region = 'us-east-2';
const connections: {
  provider: ProviderName;
  credential: Omit<Credential, 'value'>;
  key: string;
  others?: string[];
  url?: string;
}[] = [
  { provider: 'claude', credential: { mode: 'subscription' }, key: 'CLAUDE_CODE_OAUTH_TOKEN' },
  { provider: 'claude', credential: { mode: 'api-key' }, key: 'ANTHROPIC_API_KEY' },
  {
    provider: 'claude',
    credential: { mode: 'bedrock', region },
    key: 'AWS_BEARER_TOKEN_BEDROCK',
    others: ['AWS_REGION', 'CLAUDE_CODE_USE_BEDROCK'],
  },
  { provider: 'codex', credential: { mode: 'api-key' }, key: 'CODEX_API_KEY' },
  {
    provider: 'codex',
    credential: { mode: 'bedrock', region },
    key: 'AWS_BEARER_TOKEN_BEDROCK',
    others: ['AWS_REGION'],
    url: 'https://bedrock-runtime.us-east-2.amazonaws.com/openai/v1',
  },
  {
    provider: 'codex',
    credential: { mode: 'bedrock', region, endpoint: 'mantle' },
    key: 'AWS_BEARER_TOKEN_BEDROCK',
    others: ['AWS_REGION'],
    url: 'https://bedrock-mantle.us-east-2.api.aws/openai/v1',
  },
  {
    provider: 'codex',
    credential: { mode: 'bedrock', region, endpoint: 'mantle', mantle_path: '/v1' },
    key: 'AWS_BEARER_TOKEN_BEDROCK',
    others: ['AWS_REGION'],
    url: 'https://bedrock-mantle.us-east-2.api.aws/v1',
  },
  {
    provider: 'codex',
    credential: { mode: 'openai-compatible', base_url: 'https://example.invalid/v1/' },
    key: 'SACTY_PROVIDER_API_KEY',
    url: 'https://example.invalid/v1',
  },
];

for (const { provider, credential, key, others = [], url } of connections) {
  const { endpoint, mantle_path: path, mode } = credential;
  const name = [provider, mode, endpoint, path].filter(Boolean).join(' ');
  test(`only the environment holds the key: ${name}`, async (t) => {
    const request = sample('implement', {}, provider);
    const run = await start(t, { ...request, credential: { ...credential, value: secret } });
    assert.equal(run.command, provider);

    const own = provider === 'claude' ? claudeNames : ['CODEX_HOME'];
    const expected = [...Object.keys(baseEnv('', '')), ...own, ...others, key];
    assert.deepEqual(Object.keys(run.env).sort(), expected.sort());
    assert.deepEqual(
      Object.keys(run.env).filter((entry) => run.env[entry]?.includes(secret)),
      [key],
    );
    assert.equal(run.env.AWS_REGION, credential.region);
    assert.ok(!run.args.join('\n').includes(secret));
    assert.ok(!run.input.includes(secret));

    const routes = settings(run).filter((setting) => setting.startsWith('model_provider'));
    const route = `model_providers.sacty={name="Sacty",base_url="${url}",env_key="${key}",wire_api="responses"}`;
    assert.deepEqual(routes, url === undefined ? [] : ['model_provider="sacty"', route]);
  });
}

test('only a login of Claude Code prints its whole work', async (t) => {
  const formats = { subscription: 'stream-json', 'api-key': 'json', bedrock: 'json' } as const;
  for (const [mode, format] of Object.entries(formats)) {
    const credential = { mode, value: secret, ...(mode === 'bedrock' && { region }) } as Credential;
    const run = await start(t, { ...sample('implement'), credential });
    const streamed = format === 'stream-json';
    assert.equal(option(run, '--output-format'), format, mode);
    assert.equal(run.args.includes('--verbose'), streamed, mode);
    assert.equal(run.streamed, streamed, mode);
  }
  assert.equal((await start(t, sample('implement', {}, 'codex'))).streamed, false);
});

test('a Codex login is only written to a private file', async (t) => {
  const request = sample('implement', {}, 'codex');
  const run = await start(t, { ...request, credential: { mode: 'subscription', value: login } });
  const path = join(run.home, 'codex', 'auth.json');
  assert.equal(run.env.CODEX_HOME, join(run.home, 'codex'));
  assert.equal(await readFile(path, 'utf8'), login);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(join(run.home, 'codex'))).mode & 0o777, 0o700);
  assert.ok(!JSON.stringify([run.args, run.env, run.input]).includes(secret));
});

test('an unusable connection is rejected before anything is written', async (t) => {
  const invalid: Request[] = [
    { ...sample('implement'), credential: undefined },
    { ...sample('verify'), agent: { provider: '' } },
    { ...sample('implement', {}, 'codex'), credential: { mode: 'subscription', value: secret } },
    {
      ...sample('implement'),
      credential: { mode: 'openai-compatible', value: secret, base_url: 'https://example.invalid/v1' },
    },
  ];
  for (const request of invalid) {
    const home = await temporary(t);
    await assert.rejects(prepare(request, '/workspace', home, '/tmp/guide'), (error) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(secret));
      return true;
    });
    assert.deepEqual(await readdir(home), []);
  }
});

test('the model and the effort are exactly those of the request', async (t) => {
  for (const provider of providers) {
    const request = sample('plan', {}, provider);
    const chosen = await start(t, {
      ...request,
      agent: { provider, model: 'test-model', reasoning_effort: 'medium' },
    });
    assert.equal(option(chosen, '--model'), 'test-model');
    const effort =
      provider === 'claude'
        ? option(chosen, '--effort')
        : settings(chosen).find((setting) => setting.startsWith('model_reasoning_effort'));
    assert.equal(effort, provider === 'claude' ? 'medium' : 'model_reasoning_effort="medium"');

    const unspecified = await start(t, request);
    assert.ok(!unspecified.args.includes('--model'));
    assert.ok(!unspecified.args.includes('--effort'));
    assert.ok(!unspecified.args.join('\n').includes('model_reasoning_effort'));
  }
});

test('Codex reads the prompt from its input and writes a separate answer file', async (t) => {
  const run = await start(t, sample('implement', {}, 'codex'));
  assert.equal(run.args[0], 'exec');
  assert.deepEqual(run.args.slice(-2), ['--', '-']);
  assert.equal(run.last, join(run.home, 'answer.json'));
  assert.equal(option(run, '--output-last-message'), run.last);
  assert.equal(option(run, '--sandbox'), 'danger-full-access');
  const schema = await readFile(option(run, '--output-schema') ?? '', 'utf8');
  assert.ok(run.input.endsWith(schema));
  for (const setting of [
    'approval_policy="never"',
    'web_search="disabled"',
    'project_doc_max_bytes=0',
    'skills.include_instructions=false',
    'skills.bundled.enabled=false',
  ]) {
    assert.ok(settings(run).includes(setting), setting);
  }
});

test('Codex starts without apps, images, agents or questions but keeps the runtime servers', async (t) => {
  const helpers = '/tmp/helpers.json';
  const credentials: Credential[] = [
    { mode: 'subscription', value: login },
    ...connections
      .filter(({ provider }) => provider === 'codex')
      .map(({ credential }) => ({ ...credential, value: secret })),
  ];
  const requests = [
    sample('respond', { mode: 'ask' }, 'codex'),
    sample('plan', {}, 'codex'),
    sample('implement', {}, 'codex'),
    // Has no shell, because the prompt holds the whole input.
    sample('observe', { lens: 'scope', patch: '+a\n', source_paths: ['src'] }, 'codex'),
  ];
  for (const credential of credentials) {
    for (const request of requests) {
      const name = `${credential.mode} ${request.stage}`;
      const home = await temporary(t);
      const received = { ...request, credential };
      const run = await prepare(received, '/workspace', home, '/tmp/guide', { helpers });
      const switches = settings(run).filter((setting) => /^(features|agents|tools)\./.test(setting));
      const features = ['multi_agent', 'goals', 'apps', 'plugins', 'image_generation'];
      const off = [
        ...features.map((feature) => `features.${feature}=false`),
        'agents.enabled=false',
        'tools.experimental_request_user_input.enabled=false',
      ];
      assert.deepEqual(switches.sort(), off.sort(), name);
      assert.ok(!run.args.includes('--enable'), name);

      const servers = settings(run)
        .filter((setting) => setting.startsWith('mcp_servers.'))
        .map((setting) => setting.slice('mcp_servers.'.length, setting.indexOf('=')));
      const own = request.stage === 'respond' ? ['sacty', 'sacty_helper'] : ['sacty_helper'];
      assert.deepEqual(servers, own, name);
    }
  }
});

test('the role decides the number of turns unless the operator sets it', async (t) => {
  const turns = async (stage: Request['stage'], max?: number): Promise<string | undefined> => {
    const request = sample(stage);
    const agent = { provider: 'claude' as const, ...(max !== undefined && { max_turns: max }) };
    return option(await start(t, { ...request, agent }), '--max-turns');
  };
  assert.equal(await turns('implement'), '24');
  assert.equal(await turns('plan'), '12');
  assert.equal(await turns('implement', 9), '9');
});

test('Claude Code receives only the tools that its stage needs', async (t) => {
  const tools = async (request: Request): Promise<(string | undefined)[]> => {
    const run = await start(t, request);
    assert.equal(run.last, '');
    return [option(run, '--tools'), option(run, '--allowedTools')];
  };
  const large = { 'large.txt': file('a'.repeat(65 * 1024)) };
  assert.deepEqual(await tools(sample('plan')), ['Read', 'Read']);
  assert.deepEqual(await tools({ ...sample('plan'), files: large }), ['Read,Glob,Grep', 'Read,Glob,Grep']);
  const all = 'Read,Glob,Grep,Edit,Write';
  assert.deepEqual(await tools(sample('implement')), [all, all]);
  // The whole input is in the prompt. The empty list must still be passed on.
  const inline = sample('review', { source_paths: ['src'], lens: 'scope', patch: '+a\n' });
  assert.deepEqual(await tools(inline), ['', undefined]);
});

test('Codex has no shell when the prompt holds the whole input', async (t) => {
  const input = { lens: 'scope', patch: '+a\n' };
  const inline = await start(t, sample('observe', { ...input, source_paths: ['src'] }, 'codex'));
  const partial = await start(t, sample('observe', input, 'codex'));
  for (const feature of ['shell_tool', 'unified_exec', 'shell_snapshot']) {
    assert.ok(inline.args.includes(feature), feature);
    assert.ok(!partial.args.includes(feature), feature);
  }
});

test('Claude Code can open the guide directory only if it holds a guide', async (t) => {
  const request = sample('review', { lens: 'scope', patch: '+a\n' });
  assert.ok(!(await start(t, request)).args.includes('--add-dir'));
  const guided = { ...request, context: { rules: [], skills: { style: document('書き方') } } };
  assert.equal(option(await start(t, guided), '--add-dir'), '/tmp/guide');
});

test('an approved API uses the runtime CLI on both providers without enabling a shell', async (t) => {
  for (const provider of providers) {
    const request = sample(
      'respond',
      {
        mode: 'ask',
        services: [
          { project: 'stock', name: 'confluence-api', url: 'https://sample.invalid/wiki', write: true },
        ],
      },
      provider,
    );
    const run = await start(t, request);
    const args = run.args.join('\n');
    assert.ok(args.includes(JSON.stringify(['api', '--mcp', request.id])));
    assert.ok(run.input.includes('confluence-api') && run.input.includes('sacty_api'));
    if (provider === 'codex')
      assert.ok(run.args.includes('shell_tool') && args.includes('mcp_servers.sacty_api'));
    else {
      assert.equal(option(run, '--tools'), '');
      assert.match(option(run, '--allowedTools') ?? '', /mcp__sacty_api__request/);
      assert.equal(option(run, '--max-turns'), '24');
      const again = await start(t, {
        ...request,
        input: {
          ...request.input,
          services: request.input.services!.map((s) => ({ ...s, write: false })),
          previous_service_calls: [{ name: 'confluence-api', method: 'PUT', status: 200 }],
        },
      });
      assert.equal(option(again, '--max-turns'), '12');
      assert.ok(again.input.includes('更新許可は前回の試行で終了') && again.input.includes('PUT'));
      assert.ok(!again.input.includes('次回の依頼でそのサービスにチェック'));
    }
  }
});

test('a consultation reads nothing but the frozen text', async (t) => {
  for (const provider of providers) {
    const request: Request = {
      ...sample('respond', { mode: 'ask' }, provider),
      context: { rules: [], skills: { report: document('スキルの本文') } },
    };
    const run = await start(t, request);
    const args = run.args.join('\n');
    const index = join(run.home, 'sources.json');
    assert.ok(args.includes(JSON.stringify(['sources', index])));
    assert.ok(args.includes('/usr/local/bin/sacty-runtime'));
    assert.ok(run.input.includes('/guide/report/SKILL.md'));
    assert.ok(!run.input.includes('/tmp/guide'));
    assert.ok(!(await readFile(index, 'utf8')).includes(secret));
    if (provider === 'codex') {
      assert.equal(option(run, '--sandbox'), 'read-only');
      assert.ok(run.args.includes('shell_tool'));
      assert.ok(args.includes('required=true'));
    } else {
      assert.equal(option(run, '--tools'), '');
      assert.equal(option(run, '--allowedTools'), 'mcp__sacty__lookup');
      assert.equal(option(run, '--setting-sources'), '');
      assert.ok(run.args.includes('--strict-mcp-config'));
      assert.ok(!run.args.includes('--add-dir'));
    }
  }
});

test('every worker that reads a part of the repository learns that there can be more', async (t) => {
  const parts = [
    'リポジトリのうち source_paths の範囲だけです',
    '使われていないと判断する根拠にしないでください',
    '範囲が限られることだけを理由に、作業を止めたり、質問や保留にしたりしないでください',
    'source_paths は変更の許可ではありません',
  ];
  const patch = '+a\n';
  const requests = [
    sample('respond', { mode: 'ask' }),
    sample('plan'),
    sample('replan'),
    sample('implement'),
    sample('observe', { lens: 'scope', patch }),
    sample('review', { lens: 'scope', patch }),
    decision(),
  ];
  for (const provider of providers) {
    for (const base of requests) {
      const whole: Request = { ...base, agent: { provider } };
      const limited: Request = { ...whole, input: { ...whole.input, source_paths: ['src'] } };
      const name = `${provider} ${base.stage}`;
      const { input } = await start(t, limited);
      for (const part of parts) assert.equal(input.split(part).length, 2, `${name}: ${part}`);
      assert.ok(input.includes('"source_paths":["src"]'), name);
      const unlimited = (await start(t, whole)).input;
      assert.ok(!unlimited.includes('source_paths'), name);
    }
  }
});

test('discovery adds a lookup without replacing the usual tools', async (t) => {
  const modes = { respond: 'discovery', plan: 'candidates', implement: 'candidates' } as const;
  for (const provider of providers) {
    for (const [stage, mode] of Object.entries(modes)) {
      const consulting = stage === 'respond';
      const base = sample(stage as keyof typeof modes, consulting ? { mode: 'research' } : {}, provider);
      const run = await start(t, { ...base, discovery: true });
      const args = run.args.join('\n');
      assert.ok(run.input.includes('operation=related'), stage);
      assert.ok(args.includes(JSON.stringify([mode, join(run.home, 'sources.json')])), stage);
      if (provider === 'codex') assert.ok(args.includes(`required=${consulting}`), stage);
      if (provider === 'claude' && stage === 'implement') {
        assert.equal(option(run, '--allowedTools'), 'Read,Glob,Grep,Edit,Write,mcp__sacty__lookup');
      }
      const plain = await start(t, base);
      assert.ok(!plain.input.includes('operation=related'), stage);
      assert.equal(plain.args.join('\n').includes('sacty-runtime'), consulting, stage);
    }
  }
});

test('only a consultation depends on the frozen text', async (t) => {
  const prepareBlocked = async (request: Request): Promise<Invocation> => {
    const home = await temporary(t);
    await mkdir(join(home, 'sources.json'));
    return prepare({ ...request, discovery: true }, '/workspace', home, '/tmp/guide');
  };
  await assert.rejects(prepareBlocked(sample('respond', { mode: 'research' })), SourceIndexError);
  const run = await prepareBlocked(sample('implement'));
  assert.ok(!run.args.join('\n').includes('sacty-runtime'));
  assert.ok(!run.input.includes('operation=related'));

  const empty = await start(t, { ...sample('respond', { mode: 'research' }), files: {}, discovery: true });
  assert.ok(!empty.args.join('\n').includes('sacty-runtime'));
  assert.ok(empty.input.includes('参照できるファイルはありません'));
});
