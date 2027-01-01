import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { root } from '../bundle.js';

// 本体と Docker は、何もしない代役に替える。コンテナも接続も使わない。
async function setup(t: TestContext) {
  const base = await mkdtemp(path.join(tmpdir(), 'sacty-demo-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const name of ['scripts', 'bin', 'tools']) await mkdir(path.join(base, name));
  await copyFile(path.join(root, 'scripts/demo.sh'), path.join(base, 'scripts/demo.sh'));
  await symlink(path.join(root, 'examples'), path.join(base, 'examples'));
  await writeFile(path.join(base, 'bin/sacty-v2'), '#!/bin/sh\nenv > seen\necho "$*" > called\n', {
    mode: 0o755,
  });
  await writeFile(
    path.join(base, 'tools/docker'),
    '#!/bin/sh\necho "${DOCKER_HOST:-unix:///synthetic.sock}"\n',
    { mode: 0o755 },
  );

  // 呼び出し元の Git の設定と作業場所を引き継がない。
  const PATH = [path.join(base, 'tools'), process.env.PATH ?? ''].join(path.delimiter);
  const options = { cwd: base, env: { PATH, HOME: base }, encoding: 'utf8' } as const;
  return { base, options };
}

test('デモのコミットは Sacty Demo の名前で 1 度だけ作る', async (t) => {
  const { base, options } = await setup(t);
  for (let i = 0; i < 2; i++) execFileSync('sh', ['scripts/demo.sh', 'list'], options);

  const repo = path.join(base, '.local/demo/stock');
  const people = execFileSync('git', ['-C', repo, 'log', '--all', '--format=%an <%ae>, %cn <%ce>'], options);
  const person = 'Sacty Demo <demo@example.invalid>';
  assert.equal(people, `${person}, ${person}\n`);
});

test('デモは専用の設定と保存先を選び、呼び出し元の認証や設定を渡さない', async (t) => {
  const { base, options } = await setup(t);
  const names = [
    'SACTY_CONFIG SACTY_PROJECTS_JSON SACTY_PRICING_FILE SACTY_PRICING_JSON SACTY_ADDED_LATER',
    'SACTY_V2_STATE SACTY_V2_SETTINGS SACTY_V2_DB_DRIVER SACTY_V2_DSN_REF SACTY_V2_SERVER SACTY_V2_ACCESS_REF',
    'SACTY_V2_ADMIN_REF SACTY_V2_IDENTITY_REF SACTY_V2_LISTEN SACTY_V2_PUBLIC_ORIGIN DEMO_API_KEY',
    'HOME XDG_CONFIG_HOME GH_TOKEN GITHUB_TOKEN GH_CONFIG_DIR KUBECONFIG AWS_PROFILE HTTPS_PROXY OP_SERVICE_ACCOUNT_TOKEN',
  ]
    .join(' ')
    .split(' ');
  const caller = Object.fromEntries(names.map((name) => [name, '/caller.invalid/' + name]));
  const env = { ...options.env, DOCKER_CONFIG: '/synthetic/docker', ...caller };
  execFileSync('sh', ['scripts/demo.sh', 'list'], { ...options, env });
  assert.doesNotMatch(await readFile(path.join(base, 'seen'), 'utf8'), /caller\.invalid|^SACTY_/m);
  assert.equal(
    await readFile(path.join(base, 'called'), 'utf8'),
    '-config examples/sacty-v2.demo.yaml -state .local/demo/sacty-v2 list\n',
  );
});

test('接続先が手元以外の Docker ならデモの本体を起動しない', async (t) => {
  const { base, options } = await setup(t);
  const env = { ...options.env, DOCKER_HOST: 'ssh://caller.invalid' };
  const result = spawnSync('sh', ['scripts/demo.sh', 'list'], { ...options, env });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /手元の Docker/);
  await assert.rejects(readFile(path.join(base, 'called')), { code: 'ENOENT' });
});
