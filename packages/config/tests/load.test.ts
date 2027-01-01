import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { loadConfig, parseConfig } from '../src/load.js';
import { base, edit, example, parse, rejects, sample, withDefaults, withProject } from './load/support.js';

const claude = '  claude:\n    auth: {mode: subscription, secret: synthetic-item}\n';

test('omitted settings get their defaults and paths start at the file', () => {
  const config = parse(sample);
  assert.deepEqual(config.defaults, {
    context: 'default',
    backend: 'local',
    agent: 'author',
    plan_agent: 'lead',
    review_agent: 'reviewer',
    orchestrator: 'lead',
    timeout_seconds: 900,
    concurrency: 2,
    max_reworks: 1,
  });
  assert.deepEqual(config.projects, {
    example: {
      path: `${base}/example`,
      branch: 'main',
      checks: [['node', '--test']],
      max_files: 0,
      max_lines: 0,
    },
  });
  assert.deepEqual(config.contexts, { default: {} });
  assert.deepEqual(config.backends, { local: { kind: 'docker', image: 'worker:test' } });
  assert.equal(config.database, undefined);
  assert.equal(config.environments, undefined);
});

test('the providers determine the agents', () => {
  const both = edit(sample, 'providers:\n', `providers:\n${claude}`);
  const only = edit(both, '  codex:\n    auth: {mode: subscription}\n', '');
  for (const [text, provider, other] of [
    [sample, 'codex', undefined],
    [both, 'codex', 'claude'],
    [only, 'claude', undefined],
  ] as const) {
    const { agents, alternates } = parse(text);
    for (const agent of Object.values(agents)) assert.equal(agent.provider, provider);
    assert.equal(alternates?.['lead']?.provider, other);
    if (alternates !== undefined) assert.deepEqual(Object.keys(alternates), Object.keys(agents));
  }
  rejects(`${both}alternates: {lead: {provider: claude}}\n`, /alternates は未定義の項目/);
  rejects(edit(sample, '  codex:\n    auth: {mode: subscription}\n', ''), /接続が必要です/);
  rejects(edit(sample, '  codex:', '  other:'), /providers\.other: .*claude または codex/);
});

test('fixed rules replace the orchestrator and enforce the sizes', () => {
  assert.equal(parse(withDefaults('orchestration: true')).defaults.orchestrator, 'lead');
  const text = withDefaults('orchestration: false');
  assert.equal('orchestrator' in parse(text).defaults, false);
  assert.equal('orchestration' in parse(text).defaults, false);
  assert.deepEqual([example(text).max_files, example(text).max_lines], [12, 400]);
  const limited = example(withProject('max_lines: 8'));
  assert.deepEqual([limited.max_files, limited.max_lines], [0, 8]);
  for (const limit of ['max_files: -1', 'max_files: 40001', 'max_lines: 2097153']) {
    rejects(withProject(limit), /変更量の上限/);
  }
});

test('settings for agents explain what replaces them', () => {
  const keys = 'agents agent plan_agent review_agent orchestrator models model reasoning_effort max_turns';
  for (const key of keys.split(' ')) {
    const notice = (place: string): RegExp =>
      new RegExp(`^Error: ${place}${key} は指定できません。担当とモデルは providers の接続先から`);
    for (const value of ['', ' null', " ''", ' lead', ' {provider: codex}']) {
      rejects(`${sample}${key}:${value}\n`, notice(''));
      rejects(withDefaults(`${key}:${value}`), notice('defaults\\.'));
      rejects(edit(sample, '  codex:\n', `  codex:\n    ${key}:${value}\n`), notice('providers\\.codex\\.'));
    }
  }
  rejects(withDefaults('<<: {agent: null}'), /defaults\.agent は指定できません/);
});

test('other retired settings explain what replaces them', () => {
  for (const line of ['registration:', 'registration: {notes: true}', '<<: {registration: null}']) {
    rejects(`${sample}${line}\n`, /registration は廃止しました/);
  }
  for (const build of ['', ' npm-ci']) {
    rejects(
      `${sample}environments:\n  web:\n    image: worker\n    build:${build}\n`,
      /web\.build は廃止.*build を削除/,
    );
  }
});

test('unknown names and wrong types are rejected with their position', () => {
  rejects(`${sample}unexpected: field\n`, /unexpected は未定義の項目/);
  rejects(withDefaults('retries: 3'), /defaults\.retries は未定義の項目/);
  rejects(withProject('constructor: 1'), /projects\.example\.constructor は未定義の項目/);
  rejects(edit(sample, 'version: 1', 'version: "1"'), /version には整数/);
  rejects(edit(sample, 'version: 1', 'version: 2'), /version: 1/);
  rejects(withDefaults('timeout_seconds: "60"'), /defaults\.timeout_seconds には整数/);
  rejects(withDefaults('concurrency: 1.5'), /defaults\.concurrency には整数/);
  rejects(withDefaults('orchestration: sometimes'), /defaults\.orchestration には true または false/);
  for (const blank of ['', ' null', ' ~', " ''"]) {
    rejects(withDefaults(`orchestration:${blank}`), /defaults\.orchestration の値がありません/);
  }
  rejects(withProject('branch: [main]'), /projects\.example\.branch には文字列/);
  rejects(withProject('source: remote'), /projects\.example\.source には local、github、notes のいずれか/);
  rejects(edit(sample, '[[node, --test]]', '[node, --test]'), /checks\[1\] には一覧/);
  rejects(edit(sample, '[[node, --test]]', '[[node, null]]'), /checks\[1\]\[2\] には文字列/);
  rejects(edit(sample, '  example:', '  __proto__:'), /projects に不正な名前/);
  rejects(edit(sample, '  example:', '  "bad name":'), /projects に不正な名前/);
});

test('limits and references of the defaults are checked', () => {
  for (const limit of [
    'timeout_seconds: 0',
    'timeout_seconds: 4',
    'timeout_seconds: 7201',
    'concurrency: 0',
    'concurrency: 17',
    'max_reworks: -1',
    'max_reworks: 9',
  ]) {
    rejects(withDefaults(limit), /期限は5〜7200秒/);
  }
  assert.equal(parse(withDefaults('max_reworks: 0')).defaults.max_reworks, 0);
  rejects(edit(sample, '  backend: local', '  backend: constructor'), /既定の実行先/);
  rejects(withDefaults('context: missing'), /既定のコンテキスト/);
  rejects(`${sample}contexts: {team: {}}\n`, /既定のコンテキスト/);
  rejects(edit(sample, 'backends:\n  local: {kind: docker, image: worker:test}\n', ''), /backends も1つ以上/);
});

test('only one plain YAML document is accepted', () => {
  rejects(`${sample}version: 1\n`, /重複した項目.*13 行目/);
  rejects(`${sample}---\nversion: 1\n`, /1つだけ/);
  rejects('', /内容がありません/);
  rejects('# comment\n', /内容がありません/);
  rejects(edit(sample, 'version: 1', 'version: !custom 1'), /タグ/);
  rejects(edit(sample, 'version: 1', 'version: !!binary MQ=='), /タグ/);
  rejects(`${sample}contexts: &loop {team: *loop}\n`, /参照先/);
  rejects(`${sample}contexts: ${'['.repeat(100)}${']'.repeat(100)}\n`, /入れ子/);
  rejects(withProject('branch: "\\ud800"'), /不正な文字|構文/);
});

test('an error never repeats a value that could be a secret', () => {
  for (const auth of [
    '{mode: api-key, secret: "synthetic value"}',
    '{mode: api-key, secret: "synthetic}',
    '{mode: synthetic, secret: item}',
    '{mode: api-key, secret: [synthetic]}',
  ]) {
    assert.throws(
      () => parse(edit(sample, '{mode: subscription}', auth)),
      (error) => error instanceof Error && !`${error.stack} ${String(error.cause)}`.includes('synthetic'),
      auth,
    );
  }
});

test('aliases and merged maps are resolved before the settings are read', () => {
  const text = edit(
    sample,
    '  example:\n    path: ./example\n    checks: [[node, --test]]\n',
    '  first: &common\n    path: ./first\n    checks: [[node, --test]]\n  second:\n    <<: *common\n    path: ./second\n',
  );
  const { first, second } = parse(text).projects;
  assert.deepEqual(second, { ...first, path: `${base}/second` });
});

test('arguments keep the text that was written', () => {
  const text = edit(sample, '[[node, --test]]', "[[tool, 1.0, 010, true, 0x1F, 'null', '']]");
  assert.deepEqual(example(text).checks, [['tool', '1.0', '010', 'true', '0x1F', 'null', '']]);
});

test('a login file is resolved but its content is not read', () => {
  const file = (name: string): string =>
    edit(sample, '{mode: subscription}', `{mode: subscription, auth_file: ${name}}`);
  assert.equal(parse(file('./login/auth.json')).providers['codex']?.auth.auth_file, `${base}/login/auth.json`);
  rejects(file('./login/.env.json'), /providers\.codex: auth_file/);
});

test('the database only takes a reference to its connection string', () => {
  const database = (fields: string): string => `${sample}database: {${fields}}\n`;
  assert.deepEqual(parse(database('driver: postgres, dsn: env:DATABASE')).database, {
    driver: 'postgres',
    dsn: 'env:DATABASE',
  });
  assert.deepEqual(parse(database('driver: sqlite')).database, { driver: 'sqlite', dsn: '' });
  for (const fields of [
    'driver: postgres',
    'driver: sqlite, dsn: env:DATABASE',
    'driver: other, dsn: env:DATABASE',
    'driver: mysql, dsn: "user:synthetic@tcp(db)/app"',
  ]) {
    rejects(database(fields), /保存先に/);
  }
});

test('every example is valid', async () => {
  const root = new URL('../../../examples/', import.meta.url);
  const files: string[] = [];
  for (const directory of ['', 'cloud/']) {
    for (const name of await readdir(new URL(directory, root))) {
      // The service manifest belongs to Kubernetes.
      if (name.endsWith('.yaml') && name !== 'service.yaml') files.push(directory + name);
    }
  }
  assert.ok(files.length >= 5, files.join());
  for (const file of files) {
    const text = await readFile(new URL(file, root), 'utf8');
    const config = parseConfig(text, file.startsWith('cloud/') ? '/sample/examples/cloud' : '/sample/examples');
    assert.equal(config.defaults.orchestrator, 'lead', file);
    assert.equal(config.agents['lead']?.provider, 'codex', file);
  }
});

test('scripts/demo.sh provides or keeps the secrets of the demos', async () => {
  const read = (name: string): Promise<string> =>
    readFile(new URL(`../../../${name}`, import.meta.url), 'utf8');
  const secrets = async (name: string): Promise<string[]> => {
    const found = (await read(`examples/${name}`)).matchAll(/\benv:(\w+)/g);
    return [...new Set(Array.from(found, (match) => match[1] ?? ''))].sort();
  };
  assert.deepEqual(await secrets('sacty-v2.demo.yaml'), ['DEMO_API_KEY']);
  assert.match(await read('scripts/demo.sh'), /^export DEMO_API_KEY=/m);
  // The script also starts the bridge for this client. It clears every SACTY_ variable of the caller.
  const remote = await secrets('sacty-v2.http-demo.yaml');
  assert.deepEqual(remote, ['DEMO_API_KEY', 'DEMO_BRIDGE_TOKEN']);
  const guide = await read('docs/runtime.md');
  for (const name of remote) assert.ok(guide.includes(`${name}=`), name);
});

test('loadConfig reads one regular YAML file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-load-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (name: string, data: string | Uint8Array): Promise<string> => {
    await writeFile(join(dir, name), data);
    return join(dir, name);
  };
  const file = await put('settings.yaml', `\ufeff${sample}`);
  assert.equal((await loadConfig(file)).projects['example']?.path, join(dir, 'example'));

  await symlink(file, join(dir, 'link.yaml'));
  await assert.rejects(loadConfig(join(dir, 'link.yaml')), /読み取れません/);
  await assert.rejects(loadConfig(join(dir, 'missing.yaml')), /読み取れません/);
  await assert.rejects(loadConfig(await put('large.yaml', '#'.repeat(512 * 1024 + 1))), /読み取れません/);
  await assert.rejects(loadConfig(await put('bytes.yaml', Buffer.from([0x23, 0xff]))), /UTF-8/);
  await assert.rejects(loadConfig(await put('settings.json', '{}')), /専用の YAML/);
  await assert.rejects(loadConfig(await put('.env.yaml', sample)), /専用の YAML/);
});
