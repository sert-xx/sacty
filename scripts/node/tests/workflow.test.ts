import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../bundle.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const workflow = read('.github/workflows/check.yml').replace(/^ *#.*\n/gm, '');

test('継続検査は読み取りだけの権限で動き、版を固定した公式の Action だけを使う', () => {
  assert.deepEqual(workflow.match(/^ *permissions:.*\n.*$/gm), ['permissions:\n  contents: read']);
  assert.doesNotMatch(workflow, /secrets\b|github\.token|pull_request_target|\bwrite\b|docker (login|push)/);

  const actions = [...workflow.matchAll(/uses: *(.*)/g)].map(([, action]) => action);
  assert.ok(actions.length > 0);
  for (const action of actions) assert.match(action, /^actions\/(checkout|setup-node)@[0-9a-f]{40} # v/);
});

// v1 の利用者は main から更新する。v2 の変更が main に向いたら、ほかの検査より先に知らせる。
test('継続検査は main 宛ての変更を最初に失敗させ、タグやリリースでは動かない', () => {
  assert.match(workflow, /^ {2}pull_request:\n {4}branches: \[v2, main\]$/m);
  assert.match(
    workflow,
    /^ {2}checks:\n(?: {4}.*\n)*? {4}steps:\n {6}- if: github\.base_ref == 'main'\n {8}run: \|\n {10}echo .*\n {10}exit 1$/m,
  );
  assert.doesNotMatch(workflow, /^ +(tags|release|schedule|workflow_run):/m);
});

test('継続検査は、変更のたびに配布物を作り、候補では受け取った側の手順も確かめる', () => {
  assert.match(workflow, /^ {6}- run: make dist dist-check$/m);
  assert.match(
    workflow,
    /^ *make dist dist-check dist-demo-test\n *tar .*-source\.tar\.gz .*\n *cd .*\n *make check dist dist-check$/m,
  );
  // 浅い場所では、展開先の下に作ったソケットのパスが上限を超えることに気付けない。
  const [, folder = ''] = /^ *folder="\$RUNNER_TEMP\/(.+)"$/m.exec(workflow) ?? [];
  assert.ok(Buffer.byteLength(folder) > 103, folder);
});

// 候補を確かめる時だけの試験は普段動かない。名前の変更で呼び出せなくなったことを、ここで見つける。
test('継続検査が呼び出す Make のターゲットとファイルがある', () => {
  const makefile = read('Makefile');
  const targets = [...workflow.matchAll(/\bmake (.+)/g)]
    .flatMap(([, words]) => words.split(' '))
    .filter((word) => !word.includes('='));
  assert.ok(targets.length > 0);
  for (const target of targets) assert.ok(makefile.includes(`\n${target}:`), `make ${target}`);

  const files = workflow.match(/(?:scripts|examples|docker|\.tools)\/[\w./*-]+/g) ?? [];
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(globSync(file, { cwd: root }).length > 0, file);
});

test('継続検査は make check に含まれる試験を繰り返さない', () => {
  assert.match(workflow, /run: make check$/m);
  assert.doesNotMatch(workflow, /scripts\/(\S+\.test\.ts|oidc\/test\.sh|test-images\.sh)/);
});

test('ログインの試験は、使うイメージをすべて取得し、組み立てた制御プロセスまで確かめる', () => {
  assert.match(workflow, /^ *make build\n[^]*^ *sh scripts\/oidc\/login\/test\.sh control$/m);
  const [, command = '', count = ''] =
    /(sed -n -e [^]+?) >"\$RUNNER_TEMP\/images"\n.* -eq (\d+)$/m.exec(workflow) ?? [];
  const output = execFileSync('/bin/sh', ['-c', command], { cwd: root, encoding: 'utf8' });
  const images = output.trim().split('\n');
  assert.equal(images.length, Number(count));
  for (const name of ['oauth2-proxy', 'node', 'dex', 'postgres']) {
    assert.ok(
      images.some((image) => image.split('/').at(-1)?.startsWith(`${name}:`)),
      name,
    );
  }
});

test('クラスタの試験は、準備を専用のスクリプトだけに任せて全範囲を実行する', () => {
  assert.match(workflow, /^ *SACTY_TEST_CLI=1 SACTY_TEST_SERVICE=1 sh scripts\/test-kubernetes\.sh$/m);
  assert.doesNotMatch(workflow, /\bkind (create|load)\b|KUBECONFIG|KUBE_CONTEXT|test-service\.sh/);
});
