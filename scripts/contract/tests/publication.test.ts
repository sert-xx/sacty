import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Publisher } from '@sacty/contracts/backend';
import type { Project } from '@sacty/contracts/config';
import { openPublisher } from '@sacty/execution/backend';
import type { CallOptions, CallResult, Runner } from '@sacty/execution/cli';
import { dockerPublisher } from '@sacty/execution/docker-publisher';
import { ExecutionError } from '@sacty/execution/errors';
import { socketHost } from '@sacty/execution/http/address';
import { KubernetesBackend } from '@sacty/execution/kubernetes';
import { podManifest, publisherTarget } from '@sacty/execution/pod';
import { publisherCommand } from '@sacty/execution/protocol';
import { createGitHub } from '@sacty/integrations/github';
import type { Gh } from '@sacty/integrations/github';
import { createFile, diffFor } from '@sacty/system/worktree';

import { managerAccess } from '../../../apps/manager/src/access.js';
import { openDefinitions } from '../../../apps/manager/src/definitions.js';
import { createManagerServer } from '../../../apps/manager/src/server.js';
import type { ManagerOptions } from '../../../apps/manager/src/service.js';
import { config, image, project, service } from '../../../apps/manager/tests/support.js';
import { runCommand } from '../../../apps/runtime/src/command.js';
import { parseInput } from '../../../apps/runtime/src/github/input.js';
import { publish } from '../../../apps/runtime/src/github/publish.js';
import {
  branches,
  commit,
  creations,
  fixture,
  git,
  github,
  head,
  token,
} from '../../../apps/runtime/tests/github/support.js';
import type { Fixture } from '../../../apps/runtime/tests/github/support.js';
import { createProject, createTask, failsWith } from '../../../packages/integrations/tests/github/support.js';

// 公開に失敗した理由が、公開用のコンテナから Manager を通って制御側まで届くことを確かめる。
// Git は本物で、手元の合成リポジトリだけを使う。gh、docker、kubectl の応答は置き換える。

// 試験のファイルごとにプロセスが分かれるので、ほかには影響しない。
delete process.env.DOCKER_HOST;

const id = 'a'.repeat(32);
const link = `https://github.com/${github}/pull/1`;
const hidden = 'synthetic-private';
const draft = {
  url: link,
  number: 1,
  headRefName: head,
  baseRefName: 'main',
  isCrossRepository: false,
  isDraft: true,
  state: 'OPEN',
};
const mounts = '602 600 0:82 / /auth ro,nosuid - tmpfs tmpfs rw,size=1024k\n';

type Enter = (args: readonly string[], input: CallOptions['input']) => Promise<CallResult>;

function answer(stdout = ''): CallResult {
  return { stdout: Buffer.from(stdout), stderr: '', code: 0 };
}

/** 公開用のコンテナで動くコマンド。置き換えるのは、マウントの一覧と標準入出力だけ。 */
async function runContainer(args: readonly string[], input: CallOptions['input']): Promise<CallResult> {
  const output = { stdout: '', stderr: '' };
  const collect = (name: keyof typeof output): Writable =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        output[name] += chunk.toString();
        done();
      },
    });
  const stdout = collect('stdout');
  const options = args.slice(args.indexOf(publisherCommand) + 1);
  const code = await runCommand(['github', ...options], {
    path: '/nonexistent/socket',
    run: () => assert.fail('工程は実行しない'),
    fetchSnapshot: () => assert.fail('取得はしない'),
    publish: async () => {
      const { publication, token: login } = parseInput(Buffer.from(input ?? ''));
      stdout.write(`${await publish(publication, login)}\n`);
    },
    readMounts: async () => (options.length === 0 ? mounts : ''),
    stopSignal: () => assert.fail('常駐はしない'),
    exitOnSignal: () => assert.fail('補助は実行しない'),
    stdin: Readable.from([]),
    stdout,
    stderr: collect('stderr'),
  });
  return { stdout: Buffer.from(output.stdout), stderr: output.stderr, code };
}

function docker(enter: Enter): Publisher {
  const run: Runner = async (program, args, { input } = {}) => {
    if (program === 'gh') return answer(token);
    if (args[0] === 'context') return answer('unix:///tmp/docker.sock');
    switch (args[2]) {
      case 'image':
        return answer(`sha256:${'e'.repeat(64)}`);
      case 'volume':
        return answer('c'.repeat(64));
      case 'run':
        return args.includes('-d') ? answer('d'.repeat(64)) : enter(args, input);
      default:
        return answer();
    }
  };
  return dockerPublisher(image, run);
}

function kubernetes(enter: Enter): Publisher {
  const manifest = podManifest(publisherTarget(image, id), 'demo', 2048) as { metadata: object };
  const metadata = { ...manifest.metadata, uid: 'uid-1' };
  const pod = JSON.stringify({ ...manifest, metadata, status: { phase: 'Running' } });
  let exists = false;
  const run: Runner = async (program, args, { input } = {}) => {
    if (program === 'gh') return answer(token);
    if (args.includes(publisherCommand)) return enter(args, input);
    if (args.includes('exec')) return answer(JSON.stringify({ status: { id, phase: 'ready' } }));
    if (args.includes('get')) return answer(exists ? pod : '');
    exists = args.includes('create');
    return answer();
  };
  const cluster = { kind: 'kubernetes', image, namespace: 'demo', kube_context: 'explicit' } as const;
  const backend = new KubernetesBackend({ ...cluster, workspace: 'task' }, run);
  return (publication, signal) => backend.publish(publication, signal);
}

/** 制御側から見た GitHub。合成リポジトリを読むだけで、書き込みは受け付けない。 */
function reader({ remote, state }: Fixture): Gh {
  const tip = (branch: string): string =>
    git(remote, ['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`]);
  return async (args, { input } = {}) => {
    assert.equal(input, undefined, '制御側が GitHub に書き込みました');
    if (args[0] === 'pr') {
      const pulls = JSON.parse(await readFile(path.join(state, 'pulls'), 'utf8')) as object[];
      return JSON.stringify(pulls.map((pull) => ({ ...pull, headRefOid: tip(head) })));
    }
    const route = args[3] ?? '';
    const [, kind = '', value = ''] = /\/git\/(matching-refs\/heads|commits)\/(.+)$/.exec(route) ?? [];
    if (kind === 'commits') {
      const text = git(remote, ['log', '-1', '--format=%T%n%P%n%B', value]);
      const [tree, parents = '', ...message] = text.split('\n');
      return JSON.stringify({
        sha: value,
        tree: { sha: tree },
        parents: parents.split(' ').map((sha) => ({ sha })),
        message: message.join('\n'),
      });
    }
    assert.notEqual(kind, '', route);
    const branch = decodeURIComponent(value);
    const sha = tip(branch);
    return JSON.stringify(sha === '' ? [] : [{ ref: `refs/heads/${branch}`, object: { sha } }]);
  };
}

interface Setting extends Fixture {
  base: string;
  /** 制御側の公開と照合。どちらも同じ呼び出しになる。 */
  send: () => Promise<string>;
  /** 公開用のコンテナが返した内容。 */
  outputs: CallResult[];
}

async function open(
  t: TestContext,
  target: (enter: Enter) => Publisher,
  manager: Partial<ManagerOptions> = {},
): Promise<Setting> {
  // fixture は一時ディレクトリを深い場所に移す。ソケットのパスには上限があるので、先に作る。
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const socket = path.join(directory, 'api.sock');

  const setting = await fixture(t);
  await writeFile(path.join(setting.state, 'created'), JSON.stringify([draft]));
  const base = commit(setting.remote, 'main', [['100644', 'src/a', 'one\n']]);

  const outputs: CallResult[] = [];
  const publisher = target(async (args, input) => {
    const output = await runContainer(args, input);
    outputs.push(output);
    return output;
  });
  const access = { projects: [{ ...project, github }], images: [] };
  const server = createManagerServer(service({ access, publisher, ...manager }), socketHost);
  server.listen(socket);
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const delta = { 'src/a': createFile(Buffer.from('two\n')) };
  const { patch } = await diffFor({ 'src/a': createFile(Buffer.from('one\n')) }, delta);
  const version = { delta, patch };
  const release = {
    task: createTask(version, { id, github, base, remote_source: true }),
    project: createProject({ github, source: 'github' }),
    version,
    publisher: openPublisher({ kind: 'manager', workspace: 'task', image, socket }, () =>
      assert.fail('Manager への接続に認証情報は要らない'),
    ),
  };
  const controller = createGitHub(reader(setting));
  return { ...setting, base, outputs, send: () => controller.publish(release) };
}

/** 利用者の環境や GitHub の応答が、コンテナの外に出ていない。 */
function checkOutputs(outputs: readonly CallResult[]): void {
  assert.ok(outputs.length > 0);
  for (const { stdout, stderr, code } of outputs) {
    assert.match(stdout.toString(), code === 0 ? /^[0-9a-f]{40}\n$/ : /^(\{"error":"[a-z]+"\}\n)?$/);
    assert.equal(stderr, code === 0 ? '' : 'worker publication unavailable\n');
  }
}

const denied = (): Promise<never> => Promise.reject(new ExecutionError('access'));
const denials: [string, Partial<ManagerOptions>, 'unwritten' | 'unavailable'][] = [
  ['公開を許可していない Manager は、未公開だと伝える', { publisher: undefined }, 'unwritten'],
  ['公開先が未登録の Manager は、未公開だと伝える', { access: { projects: [], images: [] } }, 'unwritten'],
  // 理由の分からない 403 は、書き込みがなかった証明にならない。
  ['一般の 403 は、結果不明のままにする', { publisher: denied }, 'unavailable'],
];
for (const [name, manager, code] of denials) {
  test(name, async (t) => {
    const { remote, outputs, send } = await open(t, docker, manager);
    await assert.rejects(send(), failsWith(code));
    assert.deepEqual(outputs, []);
    assert.deepEqual(branches(remote), ['main']);
  });
}

/** 登録した Git だけを渡した Manager。作業対象は repositories.yaml から読む。 */
async function registered(projects: Record<string, Project> = {}): Promise<Partial<ManagerOptions>> {
  const settings = config({
    projects,
    environments: { nodejs: { image: 'worker:node', selectable_checks: [['node', '--test']] } },
    git_access: { repositories: ['https://github.com/test/'] },
  });
  const env = { SACTY_PROJECTS_JSON: '{"stock": "https://github.com/test/stock.git"}' };
  const defines = await openDefinitions(settings, env, (line) => assert.fail(line));
  assert.ok(defines !== undefined);
  return { access: managerAccess(settings, 'manager'), defines };
}

/** 登録した Git を、公開先と同じ場所に作る。 */
async function define({ remote }: Fixture, target: string): Promise<void> {
  const dir = path.join(path.dirname(remote), 'stock.git');
  await mkdir(dir);
  git(dir, ['init', '-q', '--bare', '--template=', '--initial-branch=main']);
  git(dir, ['config', 'uploadpack.allowFilter', 'true']);
  commit(dir, 'main', [
    ['100644', 'repositories.yaml', `repositories:\n  web: {${target}, checks: [[node, --test]]}\n`],
    ['100644', 'sacty.project.yaml', 'version: 1\nname: 合成の在庫管理\ncontext: {format: sacty-v1}\n'],
  ]);
}

/** 定義を読む Git は https しか使わない。fixture が読み替えた先のファイルも読めるようにする。 */
async function allowFiles({ state }: Fixture): Promise<void> {
  const [next] = (process.env.PATH ?? '').split(':');
  const bin = path.join(state, 'bin');
  await mkdir(bin);
  const script = `#!/bin/sh
if test "$GIT_ALLOW_PROTOCOL" = https; then export GIT_ALLOW_PROTOCOL=file; fi
exec '${next}/git' "$@"
`;
  await writeFile(path.join(bin, 'git'), script, { mode: 0o755 });
  // 元の値には、fixture の後始末が戻す。
  process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
}

const place = `repository: "https://github.com/${github}.git"`;

test('運用設定に projects がなくても、Git の定義にある対象へ PR を作り、同じ PR を確かめられる', async (t) => {
  const setting = await open(t, docker, await registered());
  await allowFiles(setting);
  await define(setting, `${place}, branch: main`);
  assert.equal(await setting.send(), link);
  assert.equal(await setting.send(), link);
  assert.deepEqual(branches(setting.remote), [head, 'main']);
  assert.equal(creations(await setting.calls()).length, 1);
  checkOutputs(setting.outputs);
  assert.deepEqual(await setting.leftovers(), []);
});

const narrowed = { ...project, github, branch: 'release' };
const elsewhere = { ...project, github, backends: ['other'] };
const refusals: [name: string, target: string | undefined, projects?: Record<string, Project>][] = [
  ['別のブランチ', `${place}, branch: release`],
  ['branch の省略', place],
  ['別のリポジトリ', 'repository: "https://github.com/test/other.git", branch: main'],
  ['読めない Git', undefined],
  ['別のブランチだけを許す運用設定', `${place}, branch: main`, { app: narrowed }],
  ['別の実行先に割り当てた運用設定', `${place}, branch: main`, { app: elsewhere }],
];
for (const [name, target, projects] of refusals) {
  test(`${name}では、何も書き込まずに未公開だと伝える`, async (t) => {
    const setting = await open(t, docker, await registered(projects));
    await allowFiles(setting);
    if (target !== undefined) await define(setting, target);
    await assert.rejects(setting.send(), failsWith('unwritten'));
    assert.deepEqual(setting.outputs, []);
    assert.deepEqual(branches(setting.remote), ['main']);
  });
}

for (const [name, target] of Object.entries({ docker, kubernetes })) {
  test(`${name}: PR の作成を GitHub が拒否したことは、制御側まで届く`, async (t) => {
    const { remote, state, calls, outputs, send } = await open(t, target);
    const refusal = path.join(state, 'refuse-create');
    await writeFile(refusal, `HTTP/2.0 422 Unprocessable Entity\r\n\r\n{"message":"${hidden}"}`);
    // 照合を繰り返しても、理由は不明に戻らない。
    for (const call of ['publish', 'reconcile']) await assert.rejects(send(), failsWith('refused'), call);

    // 接続が切れただけなら、拒否とは言えない。
    await writeFile(refusal, '');
    await assert.rejects(send(), failsWith('unavailable'));

    await rm(refusal);
    assert.equal(await send(), link);
    assert.deepEqual(branches(remote), [head, 'main']);
    assert.equal((await calls()).filter((call) => call.includes(' push ')).length, 1);
    checkOutputs(outputs);
  });

  test(`${name}: 書き込めないリポジトリは拒否になり、応答の消失は拒否にならない`, async (t) => {
    const { remote, state, calls, outputs, send } = await open(t, target);
    // 読み取りはできるが、専用ブランチへの push は Git のサーバー側が拒否する。
    git(remote, ['config', 'receive.hideRefs', 'refs/heads/feat']);
    await assert.rejects(send(), failsWith('refused'));
    assert.deepEqual(branches(remote), ['main']);
    git(remote, ['config', '--unset', 'receive.hideRefs']);

    await writeFile(path.join(state, 'lose-push'), '');
    await assert.rejects(send(), failsWith('unavailable'));
    assert.deepEqual(branches(remote), [head, 'main']);
    assert.equal(creations(await calls()).length, 0);
    await rm(path.join(state, 'lose-push'));

    assert.equal(await send(), link);
    assert.equal(creations(await calls()).length, 1);
    checkOutputs(outputs);
  });

  test(`${name}: 親とメッセージが同じでも、内容だけの変更を見分ける`, async (t) => {
    const { remote, state, base, calls, outputs, send } = await open(t, target);
    await writeFile(path.join(state, 'lose-create'), '');
    await assert.rejects(send(), failsWith('unavailable'));
    const approved = git(remote, ['rev-parse', head]);

    const message = git(remote, ['log', '-1', '--format=%B', head]);
    const amended = git(remote, ['commit-tree', '-p', base, '-m', message, `${base}^{tree}`]);
    git(remote, ['update-ref', `refs/heads/${head}`, amended]);
    await assert.rejects(send(), (error: unknown) => {
      return failsWith('changed')(error) && error instanceof Error && error.message.includes(link);
    });
    // 他人の変更には触れない。
    assert.equal(git(remote, ['rev-parse', head]), amended);

    git(remote, ['update-ref', `refs/heads/${head}`, approved]);
    assert.equal(await send(), link);
    assert.equal(creations(await calls()).length, 1);
    checkOutputs(outputs);
  });

  test(`${name}: 書き込む前に終わった公開は、未公開だと分かる`, async (t) => {
    const { remote, state, outputs, send } = await open(t, target);
    // 公開先を確認できなければ、最初の書き込みより前に終わる。
    await writeFile(path.join(state, 'name'), 'other/example\n');
    await assert.rejects(send(), failsWith('unwritten'));
    assert.deepEqual(branches(remote), ['main']);
    checkOutputs(outputs);
  });
}
