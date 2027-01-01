import assert from 'node:assert/strict';
import { cp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import type { ProviderName } from '@sacty/contracts/config';

import { Controller, execute, keyNames, root } from './controller.js';
import { findInJournal } from './journal.js';
import { checkHandover, working } from './scenario.js';

// 担当の切替の通し試験。scripts/test-handover.sh が、隔離した環境で起動する。

const limitMs = 20 * 60_000;

/** 依頼の対象だけを持つリポジトリ。利用者のリポジトリと Git の設定は使わない。 */
async function createRepository(repo: string): Promise<void> {
  const git = (...args: string[]) => execute('git', ['-C', repo, ...args]);
  const author = ['-c', 'user.name=Sacty v2 Test', '-c', 'user.email=test@example.invalid'];
  const plain = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false'];
  await cp(path.join(root, 'examples/stock'), repo, { recursive: true });
  await git('init', '-q', '--template=', '-b', 'work');
  await git('add', '--', 'README.md', 'src/stock.mjs', 'test/stock.test.mjs');
  await git(...author, ...plain, 'commit', '-qm', 'test: 出庫後の残数の合成サンプル');
  await git('branch', 'main', 'HEAD');
}

/** JSON は YAML としても読める。パスは設定ファイルの場所から解釈される。 */
async function writeSettings(file: string, image: string, providers: ProviderName[]): Promise<void> {
  const layer = (name: string): string =>
    path.relative(path.dirname(file), path.join(root, 'examples/contexts', name));
  const connect = (name: ProviderName) => [
    name,
    { auth: { mode: 'api-key', secret: `env:${keyNames[name]}` } },
  ];
  const settings = {
    version: 1,
    defaults: { context: 'stock', backend: 'local', concurrency: 3, timeout_seconds: 60 },
    projects: {
      stock: {
        path: './stock',
        branch: 'main',
        checks: [['node', '--test']],
        source_paths: ['src', 'test'],
        allowed_paths: ['src/stock.mjs'],
      },
    },
    contexts: { stock: { layers: [layer('shared'), layer('stock')] } },
    providers: Object.fromEntries(providers.map(connect)),
    backends: { local: { kind: 'docker', workspace: 'task', image, network: 'none' } },
  };
  await writeFile(file, JSON.stringify(settings, undefined, 2));
}

/**
 * 停止中も含む、このイメージのコンテナの名前。製品は名前でなく ID に固定した
 * イメージで起動するので、一覧に出る名前を比べても見つからない。
 */
async function containersOf(image: string): Promise<string[]> {
  const own = ['--filter', `ancestor=${image}`, '--format', '{{.Names}}'];
  const { stdout } = await execute('docker', ['container', 'ls', '--all', ...own]);
  return stdout.split('\n').filter((name) => name !== '');
}

function confirmNoKey(state: string): void {
  const file = path.join(state, 'sacty-v2.db');
  // 依頼の題名が見つからなければ、検索できていない。
  assert.notDeepEqual(findInJournal(file, '出庫後の残数を表示する'), [], '保存先を検索できません');
  for (const key of ['synthetic-codex-', 'synthetic-claude-']) {
    assert.deepEqual(findInJournal(file, key), [], '保存先に鍵が残っています');
  }
}

async function main(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { dir: { type: 'string' }, image: { type: 'string' } } });
  const { dir, image } = values;
  if (!dir || !image) throw new Error('scripts/test-handover.sh から起動してください');

  const stop = new AbortController();
  for (const name of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
    process.once(name, () => stop.abort(new Error('試験を中断しました')));
  }
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(limitMs)]);
  const repo = path.join(dir, 'stock');
  const open = async (name: string, providers: ProviderName[]) => {
    const config = path.join(dir, `${name}.yaml`);
    const state = path.join(dir, `${name}-state`);
    await writeSettings(config, image, providers);
    const controller = new Controller(config, state, signal);
    process.once('exit', () => controller.abandon());
    return { controller, state };
  };
  await createRepository(repo);
  const both = await open('both', ['codex', 'claude']);
  const codexOnly = await open('codex-only', ['codex']);
  const containers = () => containersOf(image);

  // 回収を確かめるまで残す目印。残っていれば、起動元は保存先を消さない。
  const unsettled = path.join(dir, 'unsettled');
  await writeFile(unsettled, '');
  const failures: unknown[] = [];
  try {
    await checkHandover({
      both: both.controller,
      codexOnly: codexOnly.controller,
      repo,
      dir,
      containers,
      report: (line) => console.log(line),
    });
    for (const { state } of [both, codexOnly]) confirmNoKey(state);
  } catch (error) {
    failures.push(error);
  }
  try {
    for (const { controller } of [both, codexOnly]) await controller.settle(working);
    assert.deepEqual(await containers(), [], '試験のコンテナが残っています');
    await rm(unsettled);
  } catch (error) {
    failures.push(error);
  }
  for (const error of failures) console.error(error instanceof Error ? error.message : error);
  if (failures.length > 0) process.exitCode = 1;
}

try {
  await main(process.argv.slice(2));
  if (process.exitCode === undefined) {
    console.log('OK　両方向の切替、両方の停止と再開、強制終了、費用、片付けを確認しました。');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
