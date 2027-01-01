import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { root } from '../bundle.js';

// プログラムを記録だけの代役に置き換える。Docker もクラスタも使わない。
const programs = ['docker', 'kind', 'kubectl', 'node', 'curl', 'jq', 'git', 'openssl'];
const recordCall = 'echo "${0##*/} $*" >>"$LOG"';
const recordTarget = 'echo "${0##*/} $SACTY_TEST_KUBE_CONTEXT $KUBECONFIG" >>"$LOG"';

async function laboratory(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-cluster-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // ソースは、ソケットのパスの上限より深い場所にも展開される。
  const base = path.join(directory, '深い展開先'.repeat(8));
  await mkdir(base);
  const log = path.join(base, 'log');
  for (const name of ['bin', 'scripts', 'tools', '.kube']) await mkdir(path.join(base, name));
  const program = (name: string, ...lines: string[]): Promise<void> =>
    writeFile(path.join(base, name), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 });
  for (const name of programs) await program(`tools/${name}`, recordCall);
  await program('tools/docker', recordCall, 'if [ "$1" = version ]; then echo "$SERVER_ARCH"; fi');

  const run = async (script: string, env: Record<string, string>) => {
    await writeFile(log, '');
    const { status, stderr } = spawnSync('/bin/sh', [script], {
      env: { PATH: `${base}/tools:/usr/bin:/bin`, HOME: base, LOG: log, ...env },
      encoding: 'utf8',
      timeout: 30_000,
    });
    const calls = (await readFile(log, 'utf8')).split('\n').slice(0, -1);
    return { status, stderr, calls };
  };
  return { base, program, run };
}

/** 作業領域の複製で動かし、実物の .local と bin に触れない。 */
async function kubernetes(t: TestContext, result = 0) {
  const { base, program, run } = await laboratory(t);
  const script = path.join(base, 'scripts/test-kubernetes.sh');
  await copyFile(path.join(root, 'scripts/test-kubernetes.sh'), script);
  await program('bin/sacty-manager');
  await program('scripts/selected-tests.sh', recordTarget, `exit ${result}`);
  await program('scripts/test-service.sh', recordTarget);
  return {
    remaining: () => readdir(path.join(base, '.local')),
    start: (env: Record<string, string>) =>
      run(script, { KUBECONFIG: path.join(base, '.kube/config'), ...env }),
  };
}

for (const arch of ['arm64', 'amd64']) {
  test(`専用のクラスタに linux/${arch} のイメージだけを読み込み、全ての試験の後で削除する`, async (t) => {
    const { start, remaining } = await kubernetes(t);
    const options = { SERVER_ARCH: arch, SACTY_TEST_CLI: '1', SACTY_TEST_SERVICE: '1' };
    const { status, stderr, calls } = await start(options);
    assert.equal(status, 0, stderr);

    const names = calls.join('\n').match(/sacty-\d+-\d+/g);
    assert.equal(new Set(names).size, 1);
    const steps = calls
      .filter((line) => /^(docker image save|kind|[\w-]+\.sh) /.test(line))
      .map((line) => line.replace(/\S+\/\.local\/kt\.\w+/g, 'DIR').replace(/sacty-\d+-\d+/g, 'NAME'));
    const images = 'sacty-v2-demo:dev sacty-v2-contract:dev sacty-v2-service-test:dev postgres:17';
    assert.deepEqual(steps, [
      `docker image save --platform linux/${arch} -o DIR/images.tar ${images}`,
      'kind create cluster --name NAME --kubeconfig DIR/kubeconfig --wait 120s',
      'kind load image-archive DIR/images.tar --name NAME',
      'selected-tests.sh kind-NAME DIR/kubeconfig',
      'test-service.sh kind-NAME DIR/kubeconfig',
      'kind delete cluster --name NAME --kubeconfig DIR/kubeconfig',
    ]);
    const contract = /^node .*scripts\/contract\/manager\.ts --socket (\S+) .* -backend cluster$/m;
    const [, socket = ''] = contract.exec(calls.join('\n')) ?? [];
    assert.ok(socket !== '' && Buffer.byteLength(socket) <= 103, `ソケット: ${socket}`);
    assert.equal(existsSync(path.dirname(socket)), false);
    assert.deepEqual(await remaining(), []);
  });
}

test('試験が失敗したら続きを実行せず、作ったクラスタと接続設定を残さない', async (t) => {
  const { start, remaining } = await kubernetes(t, 3);
  const { status, calls } = await start({ SERVER_ARCH: 'arm64' });
  assert.equal(status, 3);
  assert.match(calls.at(-2) ?? '', /^selected-tests\.sh kind-sacty-/);
  assert.match(calls.at(-1) ?? '', /^kind delete cluster --name sacty-/);
  assert.ok(calls.some((line) => /^docker image save .*\/images\.tar sacty-v2-demo:dev$/.test(line)));
  assert.deepEqual(await remaining(), []);
});

test('サービスの試験は、専用のクラスタと既定ではない接続設定だけを受け付ける', async (t) => {
  const { base, run } = await laboratory(t);
  const [standard, own, link] = ['.kube/config', 'own', 'link'].map((name) => path.join(base, name));
  await writeFile(standard, '');
  await writeFile(own, '');
  await symlink(standard, link);
  const selected = 'kind-sacty-test';
  const start = (context: string, file: string) =>
    run(path.join(root, 'scripts/test-service.sh'), { SACTY_TEST_KUBE_CONTEXT: context, KUBECONFIG: file });

  // 代役の kind にはクラスタがないので、受け付けた後の最初の確認で止まる。
  assert.deepEqual((await start(selected, own)).calls, ['kind get clusters']);
  for (const context of ['', 'sacty-test', 'kind-other', 'kind-sacty-', 'my-kind-sacty-test']) {
    const { status, calls } = await start(context, own);
    assert.deepEqual({ status, calls }, { status: 1, calls: [] }, context);
  }
  for (const file of ['', 'own', `${own}:${standard}`, path.join(base, 'absent'), standard, link]) {
    const { status, calls } = await start(selected, file);
    assert.deepEqual({ status, calls }, { status: 1, calls: [] }, file);
  }
});
