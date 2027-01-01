// The real CLI and controller on a journal, address and repositories of their
// own. The agent, the page services and GitHub are synthetic.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { pageServer } from '../pages.mjs';

const stock = resolve('.local/demo/stock');
const secret = () => randomBytes(24).toString('hex');

// Nobody builds the image of node-absent, and no image is ever pulled. A task that got this first
// candidate instead of the one that a person named could not start.
const projects = (pages) => `  warehouse-examples:
    path: ../../.local/demo/stock
    branch: main
    environments: [node-samples]
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
    checks:
      - [node, --check, src/stock.mjs]
      - [node, --input-type=module, -e, 'import {remaining} from "./src/stock.mjs"; console.log("KOUBA_EXAMPLES_V1 "+JSON.stringify([["<b>超過</b>",String(remaining(2,3))],["通常",String(remaining(3,1))],["空欄",""]]))']
  validation:
    environments: [node-trial]
${pages}    path: ../../.local/demo/stock
    branch: main
    source_paths: [src, test]
    checks:
      - [node, --test]
      - [node, --version]
      - [node, -e, 'console.log("private test output"); process.exit(2)']
    inspections:
      - { check: 1, title: 在庫の既存テスト, scope: 出庫数を引いた後の残数, impact: 誤った残数を案内するおそれがあります。 }
      - { check: 2, title: Node.js の起動, scope: 開発環境の実行コマンド, impact: 動作を再現できません。 }
      - { check: 3, title: 未設定の依存管理基準, scope: 模擬検査, impact: 版の再現性に影響します。 }
  warehouse:
    environments: [node-absent, node-trial]
    path: warehouse
    branch: main
    source_paths: [src, test]
    checks:
      - [node, --test]
      - [node, --version]
      - [node, -e, 'process.exit(2)']
environments:
  node-absent: {image: "sacty-v2-demo-absent:dev", requires: [src/stock.mjs]}
  node-trial: {image: "sacty-v2-demo:dev", requires: [src/stock.mjs]}
  node-samples:
    image: sacty-v2-demo:dev
    requires: [src/stock.mjs]
    checks_on_change:
      - {paths: [src/stock.mjs], command: [node, --test]}
contexts:
  study:
    git:
      - {name: team, github: example/study, ref: refs/heads/main, write: pull_request, decisions: true}
  manual:
    git:
      - {name: team, path: guides.git, ref: feat/issue-1-demo, write: direct}`;

function settings(pages) {
  const insert = (text, place, value) => {
    assert(text.includes(place), `デモの設定に ${place} がありません。`);
    return text.replace(place, () => value);
  };
  const path = '    path: ../.local/demo/stock';
  const other = pages.replace('ご利用ガイド', '残数の読み方').replace('はじめての操作', '保管用の案内');
  let text = readFileSync('examples/sacty-v2.demo.yaml', 'utf8').replaceAll(
    './contexts/',
    '../../examples/contexts/',
  );
  text = insert(text, path, pages + '    path: ../../.local/demo/stock');
  return insert(text, 'contexts:', projects(other));
}

export async function prepare(registration) {
  const out = mkdtempSync(resolve('.local/console-test-'));
  const bin = join(out, 'bin');
  // Only the browser writes here. The journal next to it stays untouched.
  const screens = join(out, 'screens');
  const config = join(out, 'demo.yaml');
  const state = join(out, 'state');
  const guides = join(out, 'guides.git');
  // Settings of the caller must not select another service, journal or project.
  const inherited = Object.entries(process.env).filter(([name]) => !/^(SACTY|GIT)_/.test(name));
  const env = {
    ...Object.fromEntries(inherited),
    PATH: bin + ':' + process.env.PATH,
    GH_TOKEN: 'synthetic',
    GITHUB_TOKEN: 'synthetic',
    GH_CONFIG_DIR: bin,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', env });
  const clone = (path, ...options) =>
    git('clone', '--template=', '--quiet', '--no-local', ...options, stock, path);

  mkdirSync(bin);
  mkdirSync(screens);
  writeFileSync(join(bin, 'gh'), readFileSync('.tools/web/smoke/gh.sh'), { mode: 0o700 });
  clone(guides, '--bare');
  clone(join(out, 'warehouse'), '--no-checkout', '--branch', 'main');
  const destinations = await pageServer();
  const original = registration ? registration({ out, bin, git, env, stock }) : settings(destinations.yaml);
  writeFileSync(config, original);

  let service;
  const app = {
    out,
    screens,
    git,
    guides,
    destinations,
    origin: '',
    token: secret(),
    nextToken: secret(),
    adminToken: secret(),
    creator: { id: 'local', name: 'ローカル利用者', source: 'local' },

    async launch(address = '127.0.0.1:0') {
      const options = ['-config', config, '-state', state, '-admin-ref', 'env:SMOKE_ADMIN'];
      const serve = ['serve', '-listen', address, '-token-ref', 'env:SMOKE_ACCESS'];
      const [program, ...args] = registration ? ['bin/sacty-v2'] : ['sh', 'scripts/demo.sh'];
      service = spawn(program, [...args, ...options, ...serve], {
        env: { ...env, SMOKE_ACCESS: app.token, SMOKE_ADMIN: app.adminToken },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const lines = createInterface({ input: service.stdout });
      const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(20_000) });
      const origin = line.match(/^Sacty (http:\/\/127\.0\.0\.1:\d+)\/$/)?.[1];
      assert(origin, '起動時の接続先を確認できません。');
      app.origin = origin;
    },
    async stop() {
      if (!service || service.exitCode !== null || service.signalCode) return;
      // The controller may take nine seconds to finish its replies and records.
      const done = once(service, 'exit', { signal: AbortSignal.timeout(15_000) });
      service.kill('SIGINT');
      await done;
    },
    async close() {
      await app.stop();
      destinations.close();
    },

    /** Another client of the same journal. */
    cli: (...args) =>
      JSON.parse(
        execFileSync('bin/sacty-v2', ['-config', config, '-state', state, '-json', ...args], {
          encoding: 'utf8',
          env,
        }),
      ),
    tasks: () => app.cli('list') ?? [],
    task(id) {
      const found = app.tasks().find((task) => task.id === id);
      assert(found, '依頼が一覧にありません。');
      return found;
    },
    /** A request outside the page, so that its console only shows its own errors. */
    send: (path, { headers, ...options } = {}) =>
      fetch(app.origin + path, {
        ...options,
        headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json', ...headers },
      }),
    async detail(id) {
      const reply = await app.send('/api/tasks/' + id);
      assert.equal(reply.status, 200);
      return reply.json();
    },
    async revisions(id) {
      const { history } = await app.detail(id);
      return history.filter((event) => event.kind === 'revise').length;
    },

    /** What the synthetic GitHub received, or nothing yet. */
    sent: (name) => (existsSync(join(bin, name)) ? readFileSync(join(bin, name), 'utf8') : ''),
    /** Takes the downloaded patch away, so that the next one cannot be mistaken for it. */
    async takePatch() {
      let size = 0;
      for (let count = 0; count < 100; count++) {
        const name = readdirSync(screens, { recursive: true }).find((path) => path.endsWith('.patch'));
        const file = name && join(screens, name);
        const now = file ? statSync(file).size : 0;
        if (now && now === size) {
          const patch = readFileSync(file, 'utf8');
          rmSync(file);
          return patch;
        }
        size = now;
        await delay(100);
      }
      throw new Error('パッチが保存されません。');
    },
    /** Applies a patch to a fresh clone, runs its tests and returns the module. */
    async apply(name, patch) {
      const path = join(out, name);
      clone(path, '--branch', 'main');
      execFileSync('git', ['-C', path, 'apply', '-'], { input: patch, env });
      assert.equal(git('-C', path, 'status', '--porcelain'), ' M src/stock.mjs\n');
      execFileSync(process.execPath, ['--test'], { cwd: path, env, stdio: 'pipe' });
      return import(pathToFileURL(join(path, 'src/stock.mjs')).href);
    },
    untouched: () => assert.equal(readFileSync(config, 'utf8'), original, '設定ファイルが変わりました。'),
  };
  return app;
}
