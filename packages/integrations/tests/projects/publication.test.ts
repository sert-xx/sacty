import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Config, GitAccess } from '@sacty/contracts/config';

import { createTargetCheck } from '../../src/projects/publication.js';
import type { PublicationTarget, TargetCheck } from '../../src/projects/publication.js';
import { commit, serve } from '../gitsource/support.js';
import type { Row, Server } from '../gitsource/support.js';

const url = (name: string): string => `git@github.com:example/${name}.git`;
const warehouse = 'https://github.com/example/warehouse.git';
const listed: GitAccess = { repositories: ['https://github.com/example/'] };
const checks = 'checks: [[node, --test]]';
const web = `  web: {repository: "${warehouse}", branch: main, ${checks}}\n`;
const target = { github: 'example/warehouse', branch: 'main' };

function definition(targets: string): Row[] {
  return [
    ['100644', 'repositories.yaml', `repositories:\n${targets}`],
    ['100644', 'sacty.project.yaml', 'version: 1\nname: 在庫管理\ncontext: {format: sacty-v1}\n'],
  ];
}

function settings(access: GitAccess | undefined, registrations: Record<string, string>): Config {
  return {
    version: 1,
    defaults: {
      context: 'default',
      backend: 'manager',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 1,
    },
    projects: {},
    registrations,
    environments: { nodejs: { image: 'node', selectable_checks: [['node', '--test']] } },
    providers: {},
    agents: {},
    git_access: access,
  };
}

function open(
  access: GitAccess | undefined,
  registrations: Record<string, string> = { stock: url('stock') },
): TargetCheck {
  const secrets = (): Promise<string> => Promise.reject(new Error('No secret is needed'));
  return createTargetCheck({ shared: true, secrets }, settings(access, registrations));
}

const running = (): AbortSignal => new AbortController().signal;
/** Only reached if the answer never comes, so that a mistake fails instead of hanging. */
const guarded = (): AbortSignal => AbortSignal.timeout(10_000);

/** Readings that were cut short can end after the answer. */
async function settled(server: Server): Promise<void> {
  const signal = AbortSignal.timeout(10_000);
  while ((await server.leftovers()).length > 0) await sleep(10, undefined, { signal });
}

interface Silence {
  /** From now on, a connection to this repository is accepted and never answered. */
  add: (name: string) => Promise<void>;
  /** The repositories of all such connections, as soon as there are so many. */
  contacted: (count: number) => Promise<string[]>;
}

/** Wraps the ssh of `serve`, which has to be called first. */
async function silence(): Promise<Silence> {
  const [bin] = (process.env.PATH ?? '').split(':');
  const [ssh, served, log] = ['ssh', 'served-ssh', 'contacted'].map((name) => join(bin, name));
  await rename(ssh, served);
  await writeFile(log, '');
  // It waits until the reader leaves. No test depends on a time.
  const script = `#!/bin/sh
for command; do :; done
name=\${command#*example/}
name=\${name%.git*}
if [ -e "${bin}/silent-$name" ]; then
  echo "$name" >>'${log}'
  cat >/dev/null
  exit 1
fi
exec '${served}' "$@"
`;
  await writeFile(ssh, script, { mode: 0o755 });
  const read = async (): Promise<string[]> => (await readFile(log, 'utf8')).split('\n').slice(0, -1);
  return {
    add: (name) => writeFile(join(bin, `silent-${name}`), ''),
    async contacted(count) {
      const signal = AbortSignal.timeout(10_000);
      let names = await read();
      while (names.length < count) {
        await sleep(10, undefined, { signal });
        names = await read();
      }
      return names;
    },
  };
}

/** Ends a question like its time limit does, once there are so many connections without an answer. */
async function expire(
  answer: (signal: AbortSignal) => Promise<boolean>,
  silent: Silence,
  count: number,
): Promise<string[]> {
  const limit = new AbortController();
  const answered = answer(limit.signal);
  const names = await silent.contacted(count).finally(() => limit.abort());
  assert.equal(await answered, false);
  return names;
}

test('a target counts with exactly the repository and branch that the default branch defines', async (t) => {
  const server = await serve(t);
  const dir = await server.create('example/stock.git', 'trunk');
  const rows =
    `${web}  api: {repository: "https://github.com/example/api.git", ${checks}}\n` +
    '  docs: {repository: "https://github.com/example/docs.git", branch: main}\n' +
    `  app: {repository: "https://git.example.org/example/app.git", branch: main, ${checks}}\n`;
  commit(dir, definition(rows), 'trunk');
  const proposed = `  next: {repository: "https://github.com/example/next.git", branch: main, ${checks}}\n`;
  commit(dir, definition(proposed), 'draft');

  const defines = open(listed);
  assert.equal(await defines(target, running()), true);
  for (const change of [
    { branch: 'trunk' },
    { branch: 'refs/heads/main' },
    { github: 'Example/Warehouse' },
    { github: 'example/stock' },
    // Neither the omitted branch nor the missing check is made up for.
    { github: 'example/api' },
    { github: 'example/docs' },
    { github: 'example/app' },
    { github: 'example/next' },
  ]) {
    assert.equal(await defines({ ...target, ...change }, running()), false, JSON.stringify(change));
  }
  const connections = await server.connections();
  assert.ok(connections.length > 0 && connections.every((line) => line.includes('example/stock.git')));
});

test('a definition permits nothing beyond what the operator has stated', async (t) => {
  const server = await serve(t);
  commit(await server.create('example/stock.git'), definition(web));
  for (const access of [undefined, {}, { repositories: [] }, { repositories: [warehouse] }]) {
    assert.equal(await open(access)(target, running()), false, JSON.stringify(access));
  }
  assert.deepEqual(await server.connections(), []);

  assert.equal(await open({ repositories: [url('stock')] })(target, running()), false);
  // Such a target is worked on and published from this host.
  const local = { ...listed, checkouts: { [warehouse]: '/synthetic' } };
  assert.equal(await open(local)(target, running()), false);
  assert.equal(await open({ repositories: [url('stock'), warehouse] })(target, running()), true);
});

test('a change of the definition counts for the next call', async (t) => {
  const server = await serve(t);
  const dir = await server.create('example/stock.git');
  const defines = open(listed);
  commit(dir, definition(web));
  assert.equal(await defines(target, running()), true);
  commit(dir, definition(web.replace('branch: main', 'branch: release')));
  assert.equal(await defines(target, running()), false);
  const release = { ...target, branch: 'release' };
  assert.equal(await defines(release, running()), true);
  for (const rows of [definition('  web: {}\n'), definition(web).slice(0, 1), []]) {
    commit(dir, rows);
    assert.equal(await defines(release, running()), false);
  }
});

test('one unreadable project hides no other, and a repeated question only reads one', async (t) => {
  const server = await serve(t);
  commit(await server.create('example/stock.git'), definition(web));
  commit(await server.create('example/other.git'), definition('  {}\n'));
  const names = ['gone', 'other', 'stock'];
  const count = async (name: string): Promise<number> =>
    (await server.connections()).filter((line) => line.includes(`example/${name}.git`)).length;

  const wrong = { ...target, branch: 'other' };
  assert.equal(await open(listed)(wrong, running()), false);
  const once = await count('stock');
  assert.ok(once > 0);

  const all = { gone: url('gone'), other: url('other'), stock: url('stock'), again: url('stock') };
  const defines = open(listed, all);
  assert.equal(await defines(wrong, running()), false);
  // The second name for one URL adds nothing.
  assert.equal(await count('stock'), 2 * once);
  assert.ok((await count('gone')) > 0 && (await count('other')) > 0);

  assert.equal(await defines(target, running()), true);
  await settled(server);
  const [gone, other, stock] = await Promise.all(names.map((name) => count(name)));
  assert.equal(await defines(target, running()), true);
  assert.deepEqual(await Promise.all(names.map((name) => count(name))), [gone, other, stock + once]);
});

test('registrations that do not answer do not keep later ones from being read', async (t) => {
  const server = await serve(t);
  const silent = await silence();
  const first = ['a', 'b', 'c', 'd'];
  const second = ['e', 'f', 'g', 'h'];
  for (const name of [...first, ...second]) await silent.add(name);
  commit(await server.create('example/stock.git'), definition(web));
  commit(await server.create('example/other.git'), definition(web.replace('warehouse', 'api')));
  const names = [...first, 'stock', ...second, 'other'];
  const defines = open(listed, Object.fromEntries(names.map((name) => [name, url(name)])));
  const api: PublicationTarget = { ...target, github: 'example/api' };

  // All readers are taken, and their number does not grow.
  const once = await expire((signal) => defines(target, signal), silent, 4);
  assert.deepEqual(new Set(once), new Set(first));
  assert.deepEqual(await server.connections(), []);

  // The next call reaches the others, also for another target. What answers keeps its place.
  const twice = await expire((signal) => defines(api, signal), silent, 8);
  assert.deepEqual(new Set(twice.slice(4)), new Set(second));
  assert.ok((await server.connections()).every((line) => line.includes('example/stock.git')));

  assert.equal(await defines(target, guarded()), true);
  assert.equal(await defines(api, guarded()), true);
  await settled(server);
});

test('the registration that was right last does not hide another once it stops to answer', async (t) => {
  const server = await serve(t);
  const silent = await silence();
  commit(await server.create('example/stock.git'), definition(web));
  const other = await server.create('example/other.git');
  commit(other, definition('  {}\n'));
  const defines = open(listed, { stock: url('stock'), other: url('other') });
  assert.equal(await defines(target, guarded()), true);
  await settled(server);

  commit(other, definition(web));
  await silent.add('stock');
  const before = await server.connections();
  // What was right before permits nothing now.
  assert.deepEqual(await expire((signal) => defines(target, signal), silent, 1), ['stock']);
  assert.deepEqual(await server.connections(), before);
  assert.equal(await defines(target, guarded()), true);
  await settled(server);

  // From here on, only the new place is read again.
  const contacted = await silent.contacted(0);
  assert.equal(await defines(target, guarded()), true);
  assert.deepEqual(await silent.contacted(0), contacted);
});

test('an aborted question is answered at once, also while a login is awaited', async (t) => {
  const server = await serve(t);
  const asked = Promise.withResolvers<void>();
  const login = Promise.withResolvers<string>();
  const secrets = (): Promise<string> => {
    asked.resolve();
    return login.promise;
  };
  const access = { ...listed, credentials: { 'github.com': 'env:SYNTHETIC' } };
  const config = settings(access, { stock: 'https://github.com/example/stock.git' });
  const defines = createTargetCheck({ shared: true, secrets }, config);
  assert.equal(await defines(target, AbortSignal.abort()), false);
  assert.deepEqual(await server.leftovers(), []);

  const stop = new AbortController();
  const answer = defines(target, stop.signal);
  await asked.promise;
  stop.abort();
  assert.equal(await answer, false);
  // A login that arrives later is not used any more.
  login.resolve('synthetic');
  await settled(server);
});
