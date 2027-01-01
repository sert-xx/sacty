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
  const marker = workflow.indexOf("      - if: github.event_name == 'workflow_dispatch'");
  assert.ok(marker > 0);
  const regular = workflow.slice(0, marker);
  assert.match(regular, /^ {6}- run: make ci$/m);
  assert.doesNotMatch(regular, /\bdocker\b|make (?:ui|review-cycle|learning|local)-test/);
  const dryRun = (goal: string) =>
    execFileSync('make', ['-n', goal, 'ARCH=amd64'], { cwd: root, encoding: 'utf8' });
  const ci = dryRun('ci');
  assert.match(ci, /npm run check/);
  assert.match(ci, /node --test .*review\.test\.mjs .*smoke\.test\.mjs/);
  assert.match(ci, /scripts\/release\/pack\.ts/);
  assert.doesNotMatch(
    ci,
    /^docker |^npm run build|test-review-cycle\.sh|test-learning\.sh|scripts\/release\/check\.ts/m,
  );
  assert.match(
    workflow.slice(marker),
    /^ *make dist-demo-test\n +folder=.*\n +mkdir .*\n +tar .*-source\.tar\.gz .*\n +cd .*\n +make dist\n +node --import tsx --test scripts\/contract\/tests\/manager\.test\.ts$/m,
  );
  const local = dryRun('local-test');
  assert.match(local, /node \.tools\/web\/smoke\.mjs/);
  assert.match(local, /sh scripts\/test-review-cycle\.sh/);
  assert.match(local, /sh scripts\/test-learning\.sh/);
  assert.equal(local.match(/sh scripts\/demo\.sh check/g)?.length, 1);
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
