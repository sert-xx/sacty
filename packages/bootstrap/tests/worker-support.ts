import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { createService } from '@sacty/application/factory';
import type { Ports } from '@sacty/application/ports';
import { loadConfig } from '@sacty/config/load';
import type { Backend } from '@sacty/contracts/backend';
import type { Config } from '@sacty/contracts/config';
import type { Request, Result, Spec, Status } from '@sacty/contracts/job';
import type { Brief, Stage } from '@sacty/contracts/policy';
import type { Creator, NewInput, State, Task } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import { createPorts } from '../src/ports.js';
import type { OpenedService, StartOptions } from '../src/start.js';
import { git, images, tempDir } from './support.js';

export const workerSettings = `version: 1
defaults: {backend: local, orchestration: false}
projects:
  shop: {path: ./shop, checks: [[node, --test]]}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}
backends:
  local: {kind: docker, image: 'worker:test'}
`;
/** The same project, but it names its repository on GitHub, so a verified change becomes a draft. */
export const connectedSettings = workerSettings.replace('path: ./shop', 'path: ./shop, github: example/shop');

export const stockFile = 'src/stock.txt';
/** Only the second author of a divided change writes it. */
export const listFile = 'src/list.txt';
export const criterion = '在庫がなければ 0 を表示する';
export const input: NewInput = {
  project: 'shop',
  title: '在庫を表示する',
  mode: 'quick',
  criteria: [criterion],
};
const divided: Brief = {
  goal: '在庫がない商品も表示する',
  criteria: [criterion],
  approach: ['在庫の表示を直す', '一覧の表示を直す'],
  excludes: [],
  question: '',
  parallel: true,
};
/** A person at the console, unlike the one at the command line. */
export const visitor: Creator = { id: 'shared-token', name: '共有トークン', source: 'service' };

const working: ReadonlySet<State> = new Set(['queued', 'running', 'cleaning']);

export async function commitStock(shop: string, text: string): Promise<void> {
  await writeFile(join(shop, stockFile), text);
  git(shop, 'add', '--', stockFile);
  git(shop, 'commit', '-qm', 'fixture');
}

/** Settings, a repository and the place of a journal that does not exist yet. */
export async function createPlace(
  t: TestContext,
  text = workerSettings,
): Promise<{ paths: StartOptions; shop: string }> {
  const dir = await tempDir(t);
  const shop = join(dir, 'shop');
  await mkdir(join(shop, 'src'), { recursive: true });
  git(shop, 'init', '-q', '--template=', '--initial-branch=main');
  await commitStock(shop, '5\n');
  const config = join(dir, 'sacty-v2.yaml');
  await writeFile(config, text);
  return { paths: { config, state: join(dir, 'state') }, shop };
}

function reply(stage: Stage, stock: string, { checks = [], input: { part } }: Request): Result {
  const usage = { input_tokens: 0, output_tokens: 0 };
  switch (stage) {
    case 'respond':
      return { usage };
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
export function createWorker() {
  const environments = new Set<string>();
  const results = new Map<string, Result>();
  const status = ({ id, stage, runtime }: Spec): Status => {
    const result = results.get(id);
    const instance = runtime ? { instance: runtime } : {};
    if (result === undefined)
      return environments.has(runtime ?? id) ? { id, phase: 'ready', ...instance } : { id, phase: 'missing' };
    return stage === worker.held
      ? { id, phase: 'running', ...instance }
      : { id, phase: 'finished', result, ...instance };
  };
  const backend: Backend = {
    ensure: async ({ id, runtime }) => {
      environments.add(runtime ?? id);
    },
    inspect: async (spec) => status(spec),
    submit: async (spec, request) => {
      worker.stages.push(spec.stage);
      results.set(spec.id, { ...reply(spec.stage, worker.stock, request), ...worker.answer?.(request) });
      return status(spec);
    },
    remove: async ({ id, runtime }) => {
      environments.delete(runtime ?? id);
      results.delete(id);
    },
  };
  const stages: Stage[] = [];
  /**
   * `stock` is what the next implementation writes, and `stages` is all work
   * that was sent. Work of the stage `held` keeps running. `answer` sees every
   * request, and what it returns replaces that part of the usual reply.
   */
  const worker: {
    backend: Backend;
    stages: Stage[];
    stock: string;
    held?: Stage;
    answer?: (request: Request) => Partial<Result> | undefined;
  } = { backend, stages, stock: '' };
  return worker;
}

/**
 * Stores a task again as it was accepted while a person still approved every
 * change here. Such a record has no `pr_first`, although it names a repository.
 */
export async function storeAsBefore({ state }: StartOptions, id: string): Promise<void> {
  const store = await openStore({ driver: 'sqlite', directory: state });
  try {
    const { body, input_hash, key, revision, state: current } = await store.get(id);
    const earlier: Task = { ...body, pr_first: undefined };
    const draft = { id, key, input_hash, state: current, revision, body: earlier };
    await store.save(draft, { kind: 'fixture', detail: '' });
  } finally {
    await store.close();
  }
}

type Outside = Partial<Pick<Ports, 'github' | 'now' | 'sources' | 'projects' | 'jira' | 'images'>>;

/** Like `openService`, but with a worker that needs neither Docker nor a login. */
export async function openWith(
  { config, state }: StartOptions,
  backend: Backend,
  outside: Outside = {},
): Promise<OpenedService> {
  return connect(await loadConfig(config), state, backend, outside);
}

/** The same for settings that are already loaded, for example with registered projects. */
export async function connect(
  loaded: Config,
  state: string,
  backend: Backend,
  outside: Outside = {},
): Promise<OpenedService> {
  const store = await openStore({ driver: 'sqlite', directory: state });
  const ports = createPorts(loaded, store);
  const service = createService({
    ...ports,
    images,
    ...outside,
    secrets: { ...ports.secrets, resolve: async () => 'synthetic' },
    execution: { ...ports.execution, open: async () => backend },
  });
  return { service, close: () => store.close() };
}

/** Starts again before every single step, until the work of the agents has ended. */
export async function advance(open: () => Promise<OpenedService>, id: string): Promise<Task> {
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
