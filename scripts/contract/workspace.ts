import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

import { digest, newId } from '@sacty/contracts/digest';
import { version } from '@sacty/contracts/job';
import type { Phase, Request, Result, Source, Spec, Status } from '@sacty/contracts/job';
import type { File } from '@sacty/contracts/worktree';
import { sampleKey } from '@sacty/domain/job';

import { Client } from './client.js';
import { checkIsolation, checkRemoved } from './container.js';
import { checkProtocol, unregisteredImage } from './protocol.js';

export interface WorkspaceOptions {
  socket: string;
  image: string;
  /** 実体 ID がローカル Docker のコンテナ ID なら、Docker からも確かめる。 */
  docker: boolean;
  signal: AbortSignal;
  /** Manager を強制終了して起動し直す。起動方法が分からなければ省略する。 */
  restart?: (() => Promise<void>) | undefined;
  /** 失敗した後の回収に備え、止まっていれば Manager を起動する。 */
  recover?: (() => Promise<void>) | undefined;
  report: (line: string) => void;
}

const cleanupMs = 60_000;

const inputCheck = `
const fs = require('node:fs');
if (fs.existsSync('/auth/hosts.yml') || process.env.GH_TOKEN || process.env.GITHUB_TOKEN) process.exit(9);
JSON.parse(fs.readFileSync('package.json', 'utf8'));
fs.writeFileSync('generated', 'build');
console.log('ready');`;
const tamper = `require('node:fs').writeFileSync('package.json', 'tampered');`;
// 作業領域の外に書き、同じ試行が二度実行されていないかを後の試行で数える。
const slowCheck = `
require('node:fs').appendFileSync('/tmp/contract-runs', 'x');
setTimeout(() => console.log('ready'), 3000);`;
const countRuns = `console.log(require('node:fs').readFileSync('/tmp/contract-runs', 'utf8'));`;
const leaveProcess = `
require('node:child_process').spawn('sleep', ['20'], { detached: true, stdio: 'ignore' }).unref();`;
const operation = `
const fs = require('node:fs');
const { ticket } = JSON.parse(fs.readFileSync(0, 'utf8'));
const side = fs.existsSync('edited.txt') ? 'candidate' : 'original';
console.log(JSON.stringify({ side, ticket }));`;

function file(text: string): File {
  return { data: Buffer.from(text).toString('base64') };
}

/** 資格情報もモデルも使わない、合成の検証の要求。 */
function verification({ id }: Spec, base: string, code: string): Request {
  return {
    version,
    id,
    stage: 'verify',
    timeout_seconds: 30,
    files: {},
    workspace: { digest: base },
    context: { rules: [], skills: {} },
    agent: { provider: '' },
    input: { title: '', request: '', criteria: [] },
    checks: [['node', '-e', code]],
  };
}

function passed({ checks = [], problem }: Result, output: string): void {
  assert.equal(problem, undefined);
  assert.deepEqual(
    checks.map(({ exit, output: text }) => ({ exit, output: text })),
    [{ exit: 0, output }],
  );
}

/** 一つの環境を確保し、取得、実行、観測、回収までを Manager API だけで確かめる。 */
export async function checkWorkspace(options: WorkspaceOptions): Promise<void> {
  const { socket, image, docker, signal, restart, recover, report } = options;
  const client = new Client(socket, signal);
  const spec: Spec = { runtime: newId(), id: newId(), image, stage: 'verify', ttl_seconds: 120 };
  const attempt = (): Spec => ({ ...spec, id: newId() });
  const source: Source = { commit: 'c'.repeat(40), files: { 'package.json': file('{}') } };
  let base = '';

  const step = async (name: string, action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      // 後の回収も失敗すると、呼び出し元には回収の失敗だけが伝わる。
      report(`失敗: ${name}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    report(`合格: ${name}`);
  };
  const until = async (target: Spec, phase: Phase): Promise<Status> => {
    for (;;) {
      const status = await client.inspect(target);
      if (status.phase === phase) return status;
      const gone = status.phase === 'lost' || status.phase === 'missing';
      assert.ok(!gone || phase === 'missing', `${phase} を待つ間に環境が ${status.phase} になりました`);
      await sleep(200, undefined, { signal });
    }
  };
  const finished = async (target: Spec): Promise<Result> => {
    const { result } = await until(target, 'finished');
    assert.ok(result !== undefined);
    return result;
  };

  await step('契約外の要求の拒否', () => checkProtocol(client));
  try {
    await step('確保の重複', async () => {
      await Promise.all([client.ensure(spec), client.ensure(spec)]);
      const { instance } = await until(spec, 'ready');
      assert.ok(instance !== undefined);
      spec.instance = instance;
      await client.ensure(spec);
      if (docker) await checkIsolation(instance);
    });

    await step('別の実体の保護', async () => {
      const other: Spec = { ...spec, instance: 'different-instance' };
      await client.refused('inspect', { spec: other }, 409, 'conflict');
      await client.refused('load', { spec: other, source }, 409, 'conflict');
      await client.refused('remove', { spec: other }, 409, 'conflict');
      assert.equal((await client.inspect(spec)).phase, 'ready');
    });

    await step('未登録のイメージの後片付け', async () => {
      // 起動を断られた依頼も、環境がないことを確かめられなければ終われない。
      const { stage, ttl_seconds } = spec;
      const refused: Spec = { runtime: newId(), id: newId(), image: unregisteredImage, stage, ttl_seconds };
      await client.refused('ensure', { spec: refused }, 403, 'access');
      await client.remove(refused);
      assert.equal((await client.inspect(refused)).phase, 'missing');
      // 片付けを受け付けても、別のイメージで動く環境は消せない。
      const renamed: Spec = { ...spec, image: unregisteredImage };
      await client.refused('remove', { spec: renamed }, 409, 'conflict');
      assert.equal((await client.inspect(spec)).phase, 'ready');
    });

    await step('基準版の取得と重複', async () => {
      const [manifest, again] = await Promise.all([client.load(spec, source), client.load(spec, source)]);
      assert.deepEqual(again, manifest);
      const replaced: Source = { ...source, commit: 'b'.repeat(40) };
      await client.refused('load', { spec, source: replaced }, 409, 'conflict');
      base = digest(manifest);
    });

    await step('検証と再送', async () => {
      const request = verification(spec, base, inputCheck);
      await Promise.all([client.submit(spec, request), client.submit(spec, request)]);
      const first = await finished(spec);
      passed(first, 'ready');

      const changed = verification(spec, base, tamper);
      await client.refused('submit', { spec, request: changed }, 409, 'conflict');

      const next = attempt();
      await client.submit(next, verification(next, base, tamper));
      assert.equal((await finished(next)).problem?.code, 'workspace_changed');
      assert.deepEqual(await finished(spec), first, '以前の結果が変わりました');
      assert.deepEqual((await client.submit(spec, request)).result, first, '再送で結果が変わりました');
    });

    await step('操作の実測', async () => {
      // 候補に重ねた差分が、後の原版の実測に残ってはいけない。
      for (const side of ['original', 'candidate', 'original']) {
        const target = attempt();
        const command = ['/usr/local/bin/node', '-e', operation];
        const probe = '{"ticket":1}';
        const plain = verification(target, base, operation);
        const request: Request = {
          ...plain,
          input: { ...plain.input, mode: 'measure' },
          workspace: { digest: base, ...(side === 'candidate' && { delta: { 'edited.txt': file('edit') } }) },
          probe_input: probe,
          checks: [command],
        };
        await Promise.all([client.submit(target, request), client.submit(target, request)]);
        const { sample, problem, checks = [] } = await finished(target);
        assert.deepEqual({ problem, checks }, { problem: undefined, checks: [] });
        const key = sampleKey(target.id, command, probe);
        assert.deepEqual(sample, { key, status: 'ok', value: `{"side":"${side}","ticket":1}` });
      }
    });

    const interruption = restart === undefined ? '切断' : '切断と Manager の強制終了';
    await step(`${interruption}の後の再接続`, async () => {
      const target = attempt();
      const request = verification(target, base, slowCheck);
      await client.abandon('submit', { spec: target, request });
      await client.submit(target, request);
      await restart?.();
      await client.submit(target, request);
      passed(await finished(target), 'ready');

      const counter = attempt();
      await client.submit(counter, verification(counter, base, countRuns));
      passed(await finished(counter), 'x');
    });

    // 残留を見つけた環境は、以後の試行を受け付けない。ほかの検査の後に行う。
    await step('残留プロセスの検出', async () => {
      const target = attempt();
      await client.submit(target, verification(target, base, leaveProcess));
      assert.equal((await finished(target)).problem?.code, 'residual_process');
    });

    await step('回収と再送', async () => {
      const { instance } = spec;
      assert.ok(instance !== undefined);
      await client.remove(attempt());
      await until(spec, 'missing');
      await client.remove(spec);
      // 観測済みの環境を、中身のない別の環境に置き換えてはいけない。
      await client.refused('ensure', { spec }, 404, 'missing');
      if (docker) await checkRemoved(instance);
    });
  } finally {
    await recover?.();
    // 検査が中断されていても回収する。すでになければ何も起きない。
    const cleaner = new Client(socket, AbortSignal.timeout(cleanupMs));
    await cleaner.remove(spec).catch((error: unknown) => {
      report(`環境 ${spec.runtime} の回収を確認できません。残っていれば手動で削除してください`);
      throw error;
    });
  }
}
