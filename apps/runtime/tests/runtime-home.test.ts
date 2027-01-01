import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { Request } from '@sacty/contracts/job';
import { fail } from '@sacty/domain/job';

import { execute } from '../src/execute.js';
import { bindRuntimeConnection } from '../src/invocation/runtime-connection.js';
import { sample } from './prompt/requests.js';

async function temporary(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'sacty-home-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function request(): Request {
  return {
    ...sample('plan', { criteria: ['在庫不足のとき0を返す'] }, 'codex'),
    agent: { provider: 'codex', model: 'gpt-5.4' },
    credential: { mode: 'runtime', value: '' },
    usage_details: true,
    timeout_seconds: 35,
  };
}

test('a worker does not adopt a changed connection or global instructions', async (t) => {
  const HOME = await temporary(t);
  const directory = join(HOME, '.codex');
  await mkdir(directory);
  const config = join(directory, 'config.toml');
  let calls = 0;
  const run = await bindRuntimeConnection(
    async () => {
      calls++;
      await writeFile(join(directory, 'AGENTS.md'), 'changed');
      return fail('cli', 'unexpected');
    },
    { HOME },
  );
  await writeFile(config, 'model_provider="other"');
  assert.equal((await run(request())).problem?.code, 'context');
  assert.equal(calls, 0);
  await rm(config);
  assert.equal((await run(request())).problem?.code, 'context');
  assert.equal(calls, 1);
  assert.equal((await run(request())).problem?.code, 'context');
  assert.equal(calls, 1);
});

const onlyDocker = {
  skip: process.env.SACTY_TEST_RUNTIME_HOME !== '1' && 'requires the isolated contract image',
};
test('Codex CLI uses the preconfigured connection and leaves task-owned rules alone', onlyDocker, async (t) => {
  const HOME = await temporary(t);
  const CODEX_HOME = join(HOME, 'managed');
  const rules = join(CODEX_HOME, 'rules');
  await mkdir(rules, { recursive: true });
  const config = join(CODEX_HOME, 'config.toml');
  const contents = [
    'model_provider="managed"',
    '[model_providers.managed]',
    'name="Fixture"',
    'base_url="http://127.0.0.1:45819/v1"',
    'wire_api="responses"',
    'env_key="SACTY_RUNTIME_FIXTURE_KEY"',
    '',
  ].join('\n');
  await writeFile(config, contents, { mode: 0o400 });
  await writeFile(join(rules, 'managed.rules'), '# fixture\n', { mode: 0o400 });
  const key = 'synthetic-api-key-not-valid';
  Object.assign(process.env, { HOME, CODEX_HOME, SACTY_RUNTIME_FIXTURE_KEY: key });
  const run = await bindRuntimeConnection(execute, process.env);
  const custom = await run(request());
  assert.equal(custom.problem, undefined, JSON.stringify(custom.problem));
  assert.ok(custom.usage.input_tokens > 0);
  assert.ok(!JSON.stringify(custom).includes(key));
  assert.equal(await readFile(config, 'utf8'), contents);
  assert.deepEqual(await readdir(rules), ['managed.rules']);
  assert.equal(await readFile(join(rules, 'managed.rules'), 'utf8'), '# fixture\n');

  // A separate task has its own home. The CLI uses its default connection in this one.
  process.env.HOME = await temporary(t);
  delete process.env.CODEX_HOME;
  delete process.env.SACTY_RUNTIME_FIXTURE_KEY;
  process.env.CODEX_API_KEY = key;
  const second = await bindRuntimeConnection(execute, process.env);
  const parallel = await Promise.all([second(request()), second(request())]);
  for (const result of parallel) {
    assert.equal(result.problem, undefined, JSON.stringify(result.problem));
    assert.ok(result.usage.input_tokens > 0);
  }
});
