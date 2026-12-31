import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createService } from '@sacty/application/factory';
import type { Ports, Release } from '@sacty/application/ports';
import { loadConfig } from '@sacty/config/load';
import { type Backend, PublicationError, type Publisher } from '@sacty/contracts/backend';
import type { Request, Result, Spec, Status } from '@sacty/contracts/job';
import type { Brief, Stage } from '@sacty/contracts/policy';
import type { Creator, NewInput, State, Task } from '@sacty/contracts/task';
import { createGitHub, type Gh, headBranch } from '@sacty/integrations/github';
import { openStore } from '@sacty/storage/index';
import { run } from '@sacty/system/process';

import { createPorts } from '../src/ports.js';
import { type OpenedService, openService, type StartOptions } from '../src/start.js';
import { git, images, tempDir } from './support.js';

const settings = `version: 1
defaults: {backend: local, orchestration: false}
projects:
  shop: {path: ./shop, checks: [[node, --test]]}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}
backends:
  local: {kind: docker, image: 'worker:test'}
`;
const stockFile = 'src/stock.txt';
/** Only the second author of a divided change writes it. */
const listFile = 'src/list.txt';
const criterion = '在庫がなければ 0 を表示する';
const input: NewInput = { project: 'shop', title: '在庫を表示する', mode: 'quick', criteria: [criterion] };
const divided: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: [criterion],
  approach: ['在庫の表示を直す', '一覧の表示を直す'],
  excludes: [],
  question: '',
  parallel: true,
};
/** A person at the console, unlike the one at the command line. */
const visitor: Creator = { id: 'shared-token', name: '共有トークン', source: 'service' };
/** Somebody who has logged in, with the same access as everyone else. */
const reviewer: Creator = { id: 'd'.repeat(64), name: '確認者', source: 'oidc' };

const program = fileURLToPath(new URL('../../../apps/cli/src/main.ts', import.meta.url));
const working: ReadonlySet<State> = new Set(['queued', 'running', 'cleaning']);

async function commitStock(shop: string, text: string): Promise<void> {
  await writeFile(join(shop, stockFile), text);
  git(shop, 'add', '--', stockFile);
  git(shop, 'commit', '-qm', 'fixture');
}

/** Settings, a repository and the place of a journal that does not exist yet. */
async function createPlace(t: TestContext, text = settings): Promise<{ paths: StartOptions; shop: string }> {
  const dir = await tempDir(t);
  const shop = join(dir, 'shop');
  await mkdir(join(shop, 'src'), { recursive: true });
  git(shop, 'init', '-q', '--template=', '--initial-branch=main');
  await commitStock(shop, '5\n');
  const config = join(dir, 'sacty-v2.yaml');
  await writeFile(config, text);
  return { paths: { config, state: join(dir, 'state') }, shop };
}

/** Runs the real program in a process of its own. Only the search path of the caller reaches it. */
async function sacty({ config, state }: StartOptions, ...args: readonly string[]) {
  const { code, stdout, stderr } = await run(
    process.execPath,
    ['--import', 'tsx', program, '-config', config, '-state', state, ...args],
    {
      cwd: import.meta.dirname,
      env: { PATH: process.env.PATH, HOME: dirname(state) },
      timeoutMs: 60_000,
    },
  );
  return { code, stdout: stdout.toString(), stderr: stderr.toString() };
}

async function change(paths: StartOptions, ...args: readonly string[]): Promise<Task> {
  const { code, stdout, stderr } = await sacty(paths, '-json', ...args);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout) as Task;
}

/** What tells the entries of the list apart, in its order. */
async function rows({ service }: OpenedService): Promise<unknown[][]> {
  const list = await service.rows(500);
  return list.map(({ id, state, revision, created_by }) => [id, state, revision, created_by?.source]);
}

function reply(stage: Stage, stock: string, { checks = [], input: { part } }: Request): Result {
  const usage = { input_tokens: 0, output_tokens: 0 };
  switch (stage) {
    case 'plan':
      return { brief: divided, usage };
    case 'implement': {
      const file = part === 2 ? listFile : stockFile;
      const changes = { [file]: { data: Buffer.from(stock).toString('base64') } };
      return { summary: '在庫の表示を変更', changes, usage };
    }
    case 'verify': {
      const passed = { exit: 0, output: '成功', truncated: false, duration_ms: 1 };
      return { checks: checks.map((command) => ({ command, ...passed })), usage };
    }
    case 'review':
      return { opinion: { verdict: 'pass', summary: '条件を満たします', findings: [] }, usage };
    case 'observe':
      return { observation: { summary: '確認しました', signals: [] }, usage };
    case 'decide':
      return { judgment: { verdict: 'pass', action: '条件を満たします', responses: [] }, usage };
    default:
      return assert.fail(`${stage} was not expected`);
  }
}

/** Answers at once, except while `held`. Like a container, it outlives the process that has started it. */
function createWorker() {
  const environments = new Set<string>();
  const results = new Map<string, Result>();
  const status = ({ id, stage }: Spec): Status => {
    const result = results.get(id);
    if (result === undefined) return { id, phase: environments.has(id) ? 'ready' : 'missing' };
    return stage === worker.held ? { id, phase: 'running' } : { id, phase: 'finished', result };
  };
  const backend: Backend = {
    ensure: async ({ id }) => {
      environments.add(id);
    },
    inspect: async (spec) => status(spec),
    submit: async (spec, request) => {
      worker.stages.push(spec.stage);
      results.set(spec.id, reply(spec.stage, worker.stock, request));
      return status(spec);
    },
    remove: async ({ id }) => {
      environments.delete(id);
      results.delete(id);
    },
  };
  const stages: Stage[] = [];
  /**
   * `stock` is what the next implementation writes, and `stages` is all work
   * that was sent. Work of the stage `held` keeps running.
   */
  const worker: { backend: Backend; stages: Stage[]; stock: string; held?: Stage } = {
    backend,
    stages,
    stock: '',
  };
  return worker;
}

/** Like `openService`, but with a worker that needs neither Docker nor a login. */
async function openWith(
  { config, state }: StartOptions,
  backend: Backend,
  outside: Partial<Pick<Ports, 'github' | 'now'>> = {},
): Promise<OpenedService> {
  const loaded = await loadConfig(config);
  const store = await openStore({ driver: 'sqlite', directory: state });
  const ports = createPorts(loaded, store);
  const service = createService({
    ...ports,
    ...outside,
    images,
    secrets: { ...ports.secrets, resolve: async () => 'synthetic' },
    execution: { ...ports.execution, open: async () => backend },
  });
  return { service, close: () => store.close() };
}

/** Starts again before every single step, until a person has to decide. */
async function advance(open: () => Promise<OpenedService>, id: string): Promise<Task> {
  for (let starts = 0; starts < 40; starts++) {
    const { service, close } = await open();
    try {
      const task = await service.get(id);
      if (!working.has(task.state)) return task;
      await service.step(id);
    } finally {
      await close();
    }
  }
  return assert.fail('the work does not come to an end');
}

test('the command line and the console continue the same requests after a restart', async (t) => {
  const { paths } = await createPlace(t);
  const screen = await openService(paths);
  t.after(screen.close);
  assert.deepEqual(await rows(screen), []);

  // The same key from two people is two requests.
  const own = await screen.service.create(input, 'first', visitor);
  const request = ['create', '-project', 'shop', '-mode', 'quick', '-title', '在庫を表示する'];
  request.push('-criterion', criterion, '-key', 'first');
  const made = await change(paths, ...request);
  const unchanged = [own.id, 'queued', 1, 'service'];
  assert.deepEqual(await rows(screen), [[made.id, 'queued', 1, 'local'], unchanged]);

  await screen.service.act(made.id, { kind: 'pause', revision: made.revision }, visitor);
  const refused = await sacty(paths, 'resume', made.id, '-rev', '1');
  assert.deepEqual([refused.code, refused.stdout], [1, '']);
  assert.match(refused.stderr, /更新されました/);
  assert.deepEqual(await rows(screen), [[made.id, 'paused', 2, 'local'], unchanged]);

  const resumed = await change(paths, 'resume', made.id, '-rev', '2');
  const latest = [[made.id, 'queued', 3, 'local'], unchanged];
  assert.deepEqual(await rows(screen), latest);
  await screen.close();

  const again = await openService(paths);
  t.after(again.close);
  assert.deepEqual(await rows(again), latest);
  assert.deepEqual(await again.service.get(own.id), own);
  const { task, history } = await again.service.detail(made.id);
  assert.deepEqual(task, resumed);
  assert.deepEqual(
    history.map(({ revision, kind, by }) => [revision, kind, by?.source]),
    [
      [1, 'created', undefined],
      [2, 'pause', 'service'],
      [3, 'resume', 'local'],
    ],
  );
  // Whoever has lost the first answer gets the same request in its current state.
  assert.deepEqual(await change(paths, ...request), resumed);
  assert.deepEqual(await rows(again), latest);
});

test('only the displayed version is accepted, although every step follows a restart', async (t) => {
  const { paths, shop } = await createPlace(t);
  const worker = createWorker();
  const open = (): Promise<OpenedService> => openWith(paths, worker.backend);
  const screen = await open();
  t.after(screen.close);
  const { id } = await screen.service.create(input, 'first', visitor);
  // The task keeps the base that it was accepted with.
  await commitStock(shop, '9\n');

  worker.stock = '0\n';
  const first = await advance(open, id);
  assert.equal(first.state, 'ready', first.problem?.message);
  assert.deepEqual(await screen.service.get(id), first);

  const other = await open();
  const note = '在庫がないことを文字で表示してください';
  await other.service.act(id, { kind: 'revise', revision: first.revision, note }, reviewer);
  await other.close();
  worker.stock = 'なし\n';
  const second = await advance(open, id);
  assert.equal(second.state, 'ready', second.problem?.message);
  const once: Stage[] = ['implement', 'verify', 'review'];
  assert.deepEqual(worker.stages, [...once, ...once]);

  // The screen still shows the first version.
  const { candidate: before } = first;
  const { candidate: now } = second;
  assert(before !== undefined && now !== undefined);
  assert.notEqual(now.digest, before.digest);
  const conflict = { code: 'conflict' };
  const outdated = { kind: 'accept', revision: first.revision } as const;
  await assert.rejects(screen.service.act(id, outdated, visitor), conflict);
  await assert.rejects(screen.service.patchAt(id, false, before.digest), conflict);
  await assert.rejects(screen.service.patchAt(id, true, before.digest), conflict);
  assert.deepEqual(await screen.service.get(id), second);
  await screen.close();

  const accepted = await change(paths, 'accept', id, '-rev', String(second.revision));
  assert.deepEqual([accepted.state, accepted.candidate], ['approved', now]);
  const again = await open();
  t.after(again.close);
  // Three people have taken part. Neither the restarts nor the agents add or replace one.
  const { task, history } = await again.service.detail(id);
  assert.deepEqual(task.created_by, visitor);
  assert.deepEqual(task.acts, [
    { revision: first.revision + 1, by: reviewer },
    { revision: accepted.revision, by: { id: 'local', name: 'ローカル利用者', source: 'local' } },
  ]);
  assert.deepEqual(
    history.filter(({ by }) => by !== undefined).map(({ kind, by }) => [kind, by?.name]),
    [
      ['revise', reviewer.name],
      ['accept', 'ローカル利用者'],
    ],
  );
  await assert.rejects(again.service.patchAt(id, true, before.digest), conflict);
  const patch = await again.service.patchAt(id, true, now.digest);
  assert.deepEqual(patch.match(/^[-+](?![-+]).*$/gm), ['-5', '+なし']);
  const delivered = await sacty(paths, 'patch', id);
  assert.deepEqual([delivered.code, delivered.stdout], [0, patch]);

  // Both verifications stay on record, but only that of the accepted version applies.
  const { entries, unavailable } = await again.service.recall(id, {});
  const checks = entries.filter(({ kind }) => kind === 'check');
  assert.deepEqual(
    checks.map(({ digest, past }) => [digest, past]),
    [
      [now.digest, false],
      [before.digest, true],
    ],
  );
  assert.equal(unavailable, undefined);
});

test('a restart with a lower limit keeps both authors of a divided change', { timeout: 60_000 }, async (t) => {
  const limited = (concurrency: number): string =>
    settings.replace('orchestration: false', `concurrency: ${concurrency}`);
  const { paths } = await createPlace(t, limited(2));
  const worker = createWorker();
  worker.stock = '0\n';
  const sent: Request[] = [];
  const stopping = new AbortController();
  const backend: Backend = {
    ...worker.backend,
    submit: async (spec, request) => {
      const status = await worker.backend.submit(spec, request);
      sent.push(request);
      // The process ends before it can store that the second author has started.
      if (request.input.part === 2) stopping.abort();
      return status;
    },
  };

  const first = await openWith(paths, backend);
  t.after(first.close);
  const { id } = await first.service.create({ ...input, mode: 'plan' }, 'first', visitor);
  await first.service.work(true);
  const proposal = await first.service.get(id);
  assert.equal(proposal.state, 'proposal', proposal.problem?.message);
  await first.service.act(id, { kind: 'approve', revision: proposal.revision }, visitor);
  worker.held = 'implement';
  await assert.rejects(first.service.work(true, stopping.signal), { name: 'AbortError' });
  await first.close();

  await writeFile(paths.config, limited(1));
  const again = await openWith(paths, backend);
  t.after(again.close);
  const { active, peers = [] } = await again.service.get(id);
  const authors = [active, ...peers].map((author) => [author?.part, author?.dispatched, author?.confirmed]);
  assert.deepEqual(authors.sort(), [
    [1, true, true],
    [2, true, false],
  ]);

  worker.held = undefined;
  await again.service.work(true);
  const { task, history } = await again.service.detail(id);
  assert.equal(task.state, 'ready', task.problem?.message);
  assert.deepEqual(
    sent.flatMap(({ input: { part } }) => part ?? []),
    [1, 2],
  );
  const observers: Stage[] = ['observe', 'observe', 'observe'];
  assert.deepEqual(worker.stages, ['plan', 'implement', 'implement', 'verify', ...observers, 'decide']);
  // Only the authors were reserved together. The new limit starts everything else one by one.
  const reservations = history.filter(({ kind }) => kind === 'reserved');
  assert.equal(reservations.length, worker.stages.length - 1);

  const verified = sent.find(({ stage }) => stage === 'verify');
  const files = Object.entries(verified?.files ?? {}).map(([name, { data }]) => [
    name,
    Buffer.from(data, 'base64').toString(),
  ]);
  assert.deepEqual(files.sort(), [
    [listFile, '0\n'],
    [stockFile, '0\n'],
  ]);
  assert.deepEqual(verified?.checks, [['node', '--test']]);
});

test('a publication that a restart has interrupted can only be reconciled', async (t) => {
  const connected = settings.replace('path: ./shop', 'path: ./shop, github: example/shop');
  const { paths } = await createPlace(t, connected);
  const worker = createWorker();
  worker.stock = '0\n';
  const draftUrl = 'https://github.com/example/shop/pull/1';
  let time = Date.now();
  /** The branch and the content of every call. */
  const sent: [string, string][] = [];
  const publish = async ({ task: { id, input }, version }: Release): Promise<string> => {
    sent.push([headBranch({ id, issue: input.issue ?? 0 }), version.patch]);
    return draftUrl;
  };
  const open = (publish: Ports['github']['publish']): Promise<OpenedService> => {
    const issue = async (): Promise<never> => assert.fail('no issue was given');
    return openWith(paths, worker.backend, { github: { issue, publish }, now: () => time });
  };

  // The draft exists, but this process ends before it can store any outcome.
  const first: OpenedService = await open(async (release) => {
    const url = await publish(release);
    await first.close();
    return url;
  });
  t.after(first.close);
  const { id } = await first.service.create(input, 'first', visitor);
  await first.service.work(true);
  const ready = await first.service.get(id);
  assert.equal(ready.state, 'ready', ready.problem?.message);
  const approved = await first.service.act(id, { kind: 'accept', revision: ready.revision }, visitor);
  await assert.rejects(first.service.act(id, { kind: 'publish', revision: approved.revision }, visitor), {
    code: 'ERR_INVALID_STATE',
  });

  const again = await open(publish);
  t.after(again.close);
  const { task: left, actions } = await again.service.detail(id);
  assert.deepEqual([left.state, left.problem, actions], ['publishing', undefined, ['reconcile']]);
  const { revision } = left;
  time += 179_999;
  for (const kind of ['publish', 'reconcile'] as const) {
    await assert.rejects(again.service.act(id, { kind, revision }, reviewer), { code: 'action' });
  }
  assert.equal(sent.length, 1);

  time += 1;
  const published = await again.service.act(id, { kind: 'reconcile', revision }, reviewer);
  assert.deepEqual([published.state, published.published_url], ['published', draftUrl]);
  assert.deepEqual(published.candidate, ready.candidate);
  // The adapter finds the existing draft by its branch, so both calls have to name the same one.
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
});

test('a reason that the publisher elsewhere has proven ends an open publication', async (t) => {
  const connected = settings.replace('path: ./shop', 'path: ./shop, github: example/shop');
  const { paths } = await createPlace(t, connected);
  const worker = createWorker();
  worker.stock = '0\n';
  let time = Date.now();
  let publisher: Publisher = () => Promise.reject(new Error('synthetic'));
  let base = '';
  let pulls: object[] = [];
  // GitHub as this process reads it. The base has not moved, and there is no branch of the task.
  const gh: Gh = async ([command, , , path = '']) => {
    if (command === 'pr') return JSON.stringify(pulls);
    const found = path.endsWith('/matching-refs/heads/main');
    return JSON.stringify(found ? [{ ref: 'refs/heads/main', object: { sha: base } }] : []);
  };
  const github: Ports['github'] = {
    issue: async () => assert.fail('no issue was given'),
    publish: (release, signal) => createGitHub(gh).publish({ ...release, publisher }, signal),
  };
  const { service, close } = await openWith(paths, worker.backend, { github, now: () => time });
  t.after(close);

  /** Leaves a request whose first publication has an unknown outcome. */
  const lose = async (key: string): Promise<Task> => {
    const { id } = await service.create(input, key, visitor);
    await service.work(true);
    const ready = await service.get(id);
    assert.equal(ready.state, 'ready', ready.problem?.message);
    base = ready.base;
    const { revision } = await service.act(id, { kind: 'accept', revision: ready.revision }, visitor);
    publisher = () => Promise.reject(new Error('synthetic'));
    await assert.rejects(service.act(id, { kind: 'publish', revision }, visitor), { code: 'external' });
    return service.get(id);
  };
  const reconcile = async ({ id, revision }: Task): Promise<Task> => {
    await assert.rejects(service.act(id, { kind: 'reconcile', revision }, visitor), { code: 'external' });
    return service.get(id);
  };

  let task = await lose('first');
  const started = time;
  publisher = () => Promise.reject(new PublicationError('refused'));
  // The first call may still create a draft. Asking about it does not start the wait again.
  for (const minutes of [1, 9]) {
    time = started + minutes * 60_000;
    task = await reconcile(task);
    assert.deepEqual([task.state, task.problem?.code], ['publishing', 'publish_unconfirmed']);
    assert.equal(task.action_at, started);
  }
  time = started + 10 * 60_000;
  task = await reconcile(task);
  assert.deepEqual([task.state, task.problem?.code], ['approved', 'publish']);
  assert.match(task.problem?.message ?? '', /拒否/);
  assert.ok((await service.detail(task.id)).actions.includes('cancel'));

  // Only the content of the draft differs. That is certain at once, whoever has changed it.
  const other = await lose('second');
  const url = 'https://github.com/example/shop/pull/1';
  pulls = [
    {
      url,
      number: 1,
      headRefName: headBranch({ id: other.id, issue: 0 }),
      headRefOid: 'a'.repeat(40),
      baseRefName: 'main',
      isCrossRepository: false,
      isDraft: true,
      state: 'OPEN',
    },
  ];
  publisher = () => Promise.reject(new PublicationError('collision'));
  const changed = await reconcile(other);
  assert.deepEqual([changed.state, changed.problem?.code], ['approved', 'publish']);
  assert.ok(changed.problem?.message.includes(url));
});
