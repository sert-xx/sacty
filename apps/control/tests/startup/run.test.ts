import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { ApplicationError } from '@sacty/application/errors';
import type { ConsoleService, Service } from '@sacty/application/service';
import type { Config, Database } from '@sacty/contracts/config';

import { type ControlOptions, isInterruption, type Parts, runControl } from '../../src/startup/run.js';

interface Setup {
  options?: Partial<ControlOptions>;
  env?: NodeJS.ProcessEnv;
  database?: Database;
  service?: Partial<Service>;
  createHandler?: Parts['createHandler'];
  notices?: string[];
  automaticWork?: boolean;
  /** Runs while the journal is being opened. */
  open?: (stop: AbortController) => void;
}

interface Running {
  events: string[];
  /** Everything that is shown, beginning with the startup URL. */
  lines: string[];
  stop: AbortController;
  done: Promise<void>;
  /** The startup URL. Rejects if the start fails. */
  url: Promise<URL>;
}

const untilAborted: Service['work'] = (_untilIdle, signal) =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

/** Only as much of the API as shows who asked and what the service answered. */
const createHandler: Parts['createHandler'] =
  ({ service, gate, ready }) =>
  (request, response) => {
    const reply = async (): Promise<void> => {
      const { source } = gate.authenticate(request);
      await service.list(1);
      response.end(`${source} ${ready?.()}`);
    };
    reply().catch(() => response.writeHead(403).end());
  };

function settings(database: Database | undefined): Config {
  return {
    version: 1,
    ...(database && { database }),
    defaults: {
      context: 'default',
      backend: 'local',
      agent: '',
      plan_agent: '',
      review_agent: '',
      timeout_seconds: 900,
      concurrency: 1,
      max_reworks: 0,
    },
    projects: {},
    providers: {},
    agents: {},
  };
}

function start(t: TestContext, setup: Setup = {}): Running {
  const events: string[] = [];
  const lines: string[] = [];
  const stop = new AbortController();
  const shown = Promise.withResolvers<URL>();
  const members: Partial<Service> = {
    current: async () => ({ config: settings(setup.database), revision: 0 }),
    list: async () => [],
    work: untilAborted,
    ...setup.service,
  };
  const options: ControlOptions = {
    listen: '127.0.0.1:0',
    origin: '',
    tokenRef: '',
    adminRef: '',
    paths: { config: 'sacty-v2.yaml', state: '' },
    webRoot: '',
    ...setup.options,
  };
  const done = runControl(options, stop.signal, {
    env: setup.env ?? {},
    secret: async () => 'synthetic-access-token-for-tests',
    openService: async () => {
      events.push('open');
      setup.open?.(stop);
      return {
        service: members as ConsoleService,
        automaticWork: setup.automaticWork ?? true,
        ...(setup.notices && { notices: setup.notices }),
        close: async () => void events.push('close'),
      };
    },
    createHandler: setup.createHandler ?? createHandler,
    info: (line) => {
      lines.push(line);
      if (lines.length === 1) shown.resolve(new URL(line.replace('Sacty ', '')));
    },
  });
  done.catch(() => undefined);
  t.after(() => stop.abort());
  const url = Promise.race([shown.promise, done.then(() => assert.fail('stopped without a start'))]);
  url.catch(() => undefined);
  return { events, lines, stop, done, url };
}

function ask(url: URL, signal?: AbortSignal): Promise<Response> {
  const token = url.hash.replace('#key=', '');
  return fetch(url.origin, { headers: { Authorization: `Bearer ${token}` }, signal: signal ?? null });
}

test('the startup URL works until the process is stopped in order', async (t) => {
  const running = start(t, {
    service: {
      work: async (untilIdle, signal) => {
        assert.equal(untilIdle, false);
        await untilAborted(untilIdle, signal).catch(() => undefined);
        // An attempt needs a moment to record where it stopped.
        await sleep(20);
        running.events.push('work recorded');
      },
    },
  });
  const url = await running.url;
  assert.equal(await (await ask(url)).text(), 'local true');
  assert.equal((await fetch(url.origin)).status, 403);

  running.stop.abort();
  await running.done;
  assert.deepEqual(running.events, ['open', 'work recorded', 'close']);
  await assert.rejects(ask(url));
});

test('a preview without operational settings does not run the saved queue', async (t) => {
  const running = start(t, {
    automaticWork: false,
    service: { work: async () => assert.fail('the queue would run with missing settings') },
  });
  assert.equal(await (await ask(await running.url)).text(), 'local true');
  assert.match(running.lines.join('\n'), /自動処理.*-config/);
  running.stop.abort();
  await running.done;
  assert.deepEqual(running.events, ['open', 'close']);
});

test('a registration that cannot be used is explained, but the console starts', async (t) => {
  const notices = ['shop: 登録を確認してください', 'AI の接続先がありません'];
  const running = start(t, { notices });
  assert.equal(await (await ask(await running.url)).text(), 'local true');
  // The URL stays the first line, because a person or a script looks for it there.
  assert.match(running.lines.join('\n'), /^Sacty http:\/\/127\.0\.0\.1:[1-9]\d*\/#key=/);
  assert.deepEqual(running.lines.slice(1), notices);
  running.stop.abort();
  await running.done;
});

test('the log tells where a draft can appear without an approval', async (t) => {
  const project = { path: '/private/tool', branch: 'main', checks: [], max_files: 0, max_lines: 0 };
  const config: Config = {
    ...settings(undefined),
    projects: {
      tool: project,
      shop: { ...project, github: 'example/shop' },
      trial: { ...project, github: 'example/trial', backends: ['demo'] },
    },
    registrations: { stock: 'https://github.com/example/project-context' },
    providers: { codex: { auth: { mode: 'api-key', secret: 'env:PRIVATE_KEY' } } },
    agents: { lead: { provider: 'codex' } },
    backends: {
      local: { kind: 'docker', image: 'worker:1' },
      demo: { kind: 'docker', image: 'sacty-v2-demo:1' },
    },
  };
  const current = async () => ({ config, revision: 0 });
  const running = start(t, { notices: ['案内'], service: { current } });
  await running.url;
  const [, notice, line = '', ...others] = running.lines;
  assert.deepEqual([notice, others], ['案内', []]);
  assert.match(
    line,
    /承認を待たずにドラフト PR を自動で作成.*公開先は shop → example\/shop、登録したプロジェクトの GitHub の作業対象 です$/,
  );
  assert.doesNotMatch(line, /tool|private/i);
  running.stop.abort();
  await running.done;
});

for (const leaves of [false, true]) {
  const client = leaves ? 'a client that has left' : 'a waiting client';
  test(`an operation of ${client} is recorded before the journal closes`, async (t) => {
    const asked = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const running = start(t, {
      service: {
        list: async () => {
          asked.resolve();
          await finish.promise;
          running.events.push('recorded');
          return [];
        },
      },
    });
    const connection = new AbortController();
    const reply = ask(await running.url, connection.signal);
    reply.catch(() => undefined);
    await asked.promise;
    if (leaves) connection.abort();
    running.stop.abort();
    await sleep(50);
    finish.resolve();
    await running.done;
    assert.deepEqual(running.events, ['open', 'recorded', 'close']);
    if (leaves) await assert.rejects(reply, { name: 'AbortError' });
    else assert.equal(await (await reply).text(), 'local false');
  });
}

test('the console does not stay up without the scheduler', async (t) => {
  const failure = new ApplicationError('external', '合成の失敗');
  const failing = start(t, { service: { work: () => Promise.reject(failure) } });
  await assert.rejects(failing.done, failure);
  const ending = start(t, { service: { work: async () => undefined } });
  await assert.rejects(ending.done, /起動し直してください/);
  for (const { events, url } of [failing, ending]) {
    assert.deepEqual(events, ['open', 'close']);
    await assert.rejects(ask(await url));
  }
});

test('a failure while stopping is not taken for the interruption', async (t) => {
  const failure = new ApplicationError('external', '合成の失敗');
  const work: Service['work'] = (untilIdle, signal) =>
    untilAborted(untilIdle, signal).catch(() => Promise.reject(failure));
  const { done, stop, url } = start(t, { service: { work } });
  await url;
  stop.abort();
  await assert.rejects(done, failure);
  assert.equal(isInterruption(failure, stop.signal), false);
});

test('a mistake in the connection is found before the journal is opened', async (t) => {
  for (const options of [{ listen: '0.0.0.0:0' }, { origin: 'https://factory.test' }]) {
    const { done, events } = start(t, { options });
    await assert.rejects(done, ApplicationError, JSON.stringify(options));
    assert.deepEqual(events, []);
  }
});

test('nothing starts without the console, on a port in use or after an early stop', async (t) => {
  const service = { work: async (): Promise<void> => assert.fail('started') };
  const createMissing = (): never => {
    throw new Error('画面のファイルを読み取れません');
  };
  const missing = start(t, { service, createHandler: createMissing });
  // Other errors would be replaced by a general message.
  await assert.rejects(missing.done, { name: 'ApplicationError', message: '画面のファイルを読み取れません' });

  const other = createServer().listen(0, '127.0.0.1');
  t.after(() => other.close());
  await once(other, 'listening');
  const listen = `127.0.0.1:${(other.address() as AddressInfo).port}`;
  const occupied = start(t, { service, options: { listen } });
  await assert.rejects(occupied.done, /別のポート/);

  const early = start(t, { service, open: (stop) => stop.abort() });
  await assert.rejects(early.done, (error) => isInterruption(error, early.stop.signal));
  for (const { events } of [missing, occupied, early]) assert.deepEqual(events, ['open', 'close']);
});

test('a public console needs a shared database', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'sacty-control-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const proof = join(directory, 'proof');
  await writeFile(proof, 'synthetic-proxy-proof-for-tests', { mode: 0o600 });
  const setup: Setup = {
    options: { origin: 'https://factory.test' },
    env: {
      SACTY_AUTH_MODE: 'oidc-proxy',
      SACTY_OIDC_ISSUER: 'https://issuer.test',
      SACTY_PROXY_TOKEN_FILE: proof,
    },
  };
  const local = start(t, setup);
  await assert.rejects(local.done, /共有 DB/);
  assert.deepEqual(local.events, ['open', 'close']);

  const shared = start(t, { ...setup, database: { driver: 'postgres', dsn: 'env:DATABASE' } });
  assert.equal((await shared.url).href, 'https://factory.test/');
  shared.stop.abort();
  await shared.done;
});
