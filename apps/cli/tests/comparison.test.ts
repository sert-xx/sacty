import assert from 'node:assert/strict';
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { newId } from '@sacty/contracts/digest';
import { parseJson } from '@sacty/contracts/json';
import type { Detail, Task } from '@sacty/contracts/task';
import { run } from '@sacty/system/process';

import { directory } from './support.js';

// Runs the built programs against the disposable servers of scripts/test-storage.sh.
// The databases, the manager and the containers are real. Only the agent is synthetic.
const servers = [
  ['postgres', process.env.SACTY_TEST_POSTGRES_URL],
  ['mysql', process.env.SACTY_TEST_MYSQL_URL],
] as const;
const disposable =
  /^(?:postgres|mysql):\/\/sacty:(?<password>[0-9a-f]{32})@127\.0\.0\.1:\d+\/sacty_application_test$/;

const root = join(import.meta.dirname, '../../..');
const inherited = ['PATH', 'HOME', 'TMPDIR', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_HOST'];
const moving: ReadonlySet<string> = new Set(['queued', 'running', 'cleaning', 'stopping']);

const settled = ({ state }: Task): boolean => !moving.has(state);

/** The base has been read, and the attempt that reads the candidate is under way. */
const measuringCandidate = ({ active, measuring, state }: Task): boolean =>
  state === 'running' && measuring?.before !== undefined && active?.dispatched === true;

/** The agent of a decision is under way. */
const deciding = ({ active, stage, state }: Task): boolean =>
  state === 'running' && stage === 'decide' && active?.dispatched === true;

interface Program {
  child: ChildProcessByStdio<null, Readable, Readable>;
  ended: Promise<unknown>;
}

for (const [driver, dsn] of servers) {
  const variable = `SACTY_TEST_${driver.toUpperCase()}_URL`;
  const skip = dsn ? false : `${variable} is not set`;
  test(`${driver}: interrupted work keeps its attempts and prices`, { skip, timeout: 300_000 }, async (t) => {
    // A failure must not show the address, because it contains the password.
    const password = disposable.exec(dsn ?? '')?.groups?.password;
    assert.ok(password, 'only a database of scripts/test-storage.sh is allowed');
    const database = `{driver: ${driver}, dsn: 'env:${variable}'}`;
    const site = await install(t, { [variable]: dsn }, password, database);
    assert.deepEqual(await site.read<Task[]>('list'), [], 'an empty test database is required');

    const first = await site.create('出庫後の残数');
    const second = await site.create('返品後の残数');
    const writer = site.work(1);
    await site.until(writer, first.id, measuringCandidate);
    writer.child.kill('SIGKILL');
    await writer.ended;
    const { task: cut } = await site.show(first.id);
    assert.ok(measuringCandidate(cut), `not interrupted during the measurement: ${summary(cut)}`);
    const early = new Set([cut, (await site.show(second.id)).task].flatMap(attemptIds));

    // It knows the tasks only from the database, and has to wait for the lease of the killed one.
    const standby = site.work(2);
    const asked = await site.until(standby, first.id, settled);
    const other = await site.until(standby, second.id, settled);
    for (const detail of [asked, other]) {
      checkQuestion(detail);
      checkAmounts(detail, early);
    }
    const [measured] = asked.task.behavior ?? [];
    assert.equal(measured?.id, cut.active?.spec.id, 'the interrupted attempt was replaced');
    assert.deepEqual(measured?.before, cut.measuring?.before);
    assert.notEqual(measured?.probe_id, other.task.behavior?.[0]?.probe_id);

    await site.read<Task>('answer', first.id, ...revisionOf(asked.task), '-note', '含めません');
    await site.until(standby, first.id, deciding);
    standby.child.kill('SIGKILL');
    await standby.ended;
    const { task: judged } = await site.show(first.id);
    assert.ok(deciding(judged), `not interrupted during the decision: ${summary(judged)}`);
    await site.refuse('answer', asked.task, '-note', '含めます');

    // It receives the decision, but its prices only apply to what it reserves itself.
    const last = site.work(1);
    const ready = await site.until(last, first.id, settled);
    checkAnswer(ready, asked);
    checkAmounts(ready, early);
    const records = ready.task.attempts ?? [];
    assert.equal(records.at(-1)?.id, judged.active?.spec.id, 'the interrupted decision was replaced');
    assert.deepEqual(records.slice(0, -1), asked.task.attempts, 'an earlier record has changed');
    assert.deepEqual((await site.show(second.id)).task, other.task, 'the answer reached another task');
    const patch = await site.print('patch', first.id);
    assert.ok(patch.includes('+  return Math.max(0, current - count);'), 'the patch lacks the change');
    await tool('git', ['-C', site.repository, 'apply', '--check', '-'], patch);
    last.child.kill('SIGTERM');
    await last.ended;

    // The settings no longer permit the measurement that all of these tasks were accepted with.
    const waiting = await site.create('取り消し前の依頼');
    await site.configure(false);
    await site.print('work', '-drain');
    const { task: revoked } = await site.show(waiting.id);
    assert.deepEqual([revoked.state, revoked.problem?.code, revoked.runs], ['blocked', 'revoked', 0]);
    await site.refuse('approve', revoked);
    await site.refuse('accept', ready.task);
    await site.refuse('answer', other.task, '-note', '含めません');
    for (const task of [revoked, ready.task, other.task]) {
      assert.deepEqual((await site.show(task.id)).task, task, 'a refused action changed the task');
    }

    assert.equal(await site.containers(), '', 'a work container is left');
    assert.ok(!site.log().includes(password), 'a program printed the password');
  });
}

/** One author, one verification, three observers, one proposal, two readings and one decision. */
function checkQuestion({ history, task }: Detail): void {
  assert.deepEqual([task.state, task.problem?.code], ['blocked', 'unsure']);
  assert.equal(task.runs, 9, 'a step was repeated or left out');
  assert.equal(task.measuring, undefined);
  assert.deepEqual(
    task.behavior?.map(({ after, before, status }) => [status, before?.value, after?.value]),
    [['different', '{"qty":-1}', '{"qty":0}']],
  );
  const steps = ['operation', 'measured_base', 'measured'];
  assert.deepEqual(
    history.map(({ kind }) => kind).filter((kind) => steps.includes(kind)),
    steps,
  );
}

/** The answer only leads to another decision on the same measurement. */
function checkAnswer({ current_behavior_id: current, judgment, task }: Detail, asked: Detail): void {
  assert.equal(task.state, 'ready', summary(task));
  assert.equal(task.runs, asked.task.runs + 1);
  assert.equal(task.candidate?.id, asked.task.candidate?.id);
  assert.deepEqual(task.behavior, asked.task.behavior);
  assert.equal(current, task.behavior?.at(-1)?.id);
  assert.deepEqual(
    Object.values(task.answers ?? {}).map(({ answer }) => answer),
    ['含めません'],
  );
  assert.deepEqual(
    task.decisions?.map((decision) => decision.judgment.verdict),
    ['unsure', 'pass'],
  );
  const response = judgment?.responses.find(({ ref }) => ref === 'comparison-1');
  assert.equal(response?.use, 'dismiss', 'the decision does not answer the measurement');
}

/** Every attempt so far, whether or not it has ended. */
function attemptIds({ active, attempts = [], peers = [] }: Task): string[] {
  const open = [active, ...peers].flatMap((attempt) => attempt?.spec.id ?? []);
  return [...attempts.map(({ id }) => id), ...open];
}

/**
 * Every attempt of an agent has one record, with the price of the controller that
 * has reserved it: 1 for the `early` ones and 2 for all others.
 */
function checkAmounts({ cost, task }: Detail, early: ReadonlySet<string>): void {
  const { attempts = [], runs } = task;
  const ids = attempts.map(({ id }) => id);
  // The verification and both readings have no agent.
  assert.equal(ids.length, runs - 3, 'an attempt has no record of its own');
  assert.equal(new Set(ids).size, ids.length, 'an attempt has two records');
  const expected = ids.map((id) => (early.has(id) ? 1 : 2));
  assert.deepEqual(
    attempts.map(({ usage }) => usage.usd),
    expected,
  );
  const usd = expected.reduce((sum: number, amount) => sum + amount, 0);
  assert.deepEqual([cost?.attempts, cost?.usd, cost?.unknown, cost?.partial], [ids.length, usd, 0, 0]);
}

/** Lets each attempt of fixtures/comparison/agent.mjs cost this amount in US dollars. */
function pricing(usd: number): NodeJS.ProcessEnv {
  const rates = { input: usd * 5 };
  const codex = { 'gpt-6.1-sol': rates, 'gpt-6.1-terra': rates, 'gpt-6-luna': rates };
  return { SACTY_PRICING_JSON: JSON.stringify({ version: 1, prices: { codex } }) };
}

function summary({ problem, stage, state }: Task): string {
  return `${state} ${stage} ${problem?.code ?? ''}`;
}

function revisionOf({ revision }: Task): string[] {
  return ['-rev', String(revision)];
}

/** No other setting or login of the caller may take part. */
function environment(): NodeJS.ProcessEnv {
  const values = Object.fromEntries(inherited.map((name) => [name, process.env[name]]));
  return { ...values, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
}

/** Runs a tool that never receives the address of the database, so its messages can be shown. */
async function tool(command: string, args: readonly string[], input?: string): Promise<string> {
  const options = { env: environment(), input, timeoutMs: 120_000 };
  const { code, stderr, stdout } = await run(command, args, options);
  assert.equal(code, 0, `${command}: ${stderr}`);
  return stdout.toString();
}

async function createRepository(path: string): Promise<void> {
  for (const name of ['README.md', 'src', 'test']) {
    await cp(join(root, 'examples/stock', name), join(path, name), { recursive: true });
  }
  const identity = ['-c', 'user.name=Sacty v2 Test', '-c', 'user.email=test@example.invalid'];
  await tool('git', ['-C', path, 'init', '-q', '--template=', '-b', 'main']);
  await tool('git', ['-C', path, 'add', '--', 'README.md', 'src', 'test']);
  await tool('git', ['-C', path, ...identity, 'commit', '-qm', 'test: 在庫の合成サンプル']);
}

/**
 * Prepares settings, a repository, a work image and a running manager of its own.
 * Every command is a new process. Only `secrets` holds the address of the database.
 */
async function install(t: TestContext, secrets: NodeJS.ProcessEnv, password: string, database: string) {
  const dir = await directory(t);
  const repository = join(dir, 'stock');
  await createRepository(repository);
  // The name marks the results as those of a demo.
  const image = `sacty-v2-demo:comparison-${newId()}`;
  const fixture = join(import.meta.dirname, 'fixtures/comparison');
  await tool('docker', ['build', '--quiet', '--pull=false', '--network', 'none', '--tag', image, fixture]);

  const programs: Program[] = [];
  const containers = (): Promise<string> => tool('docker', ['ps', '-aq', '--filter', `ancestor=${image}`]);
  t.after(async () => {
    for (const { child, ended } of programs) {
      child.kill('SIGKILL');
      await ended;
    }
    const left = (await containers()).split('\n').filter((id) => id !== '');
    if (left.length > 0) await tool('docker', ['rm', '-f', '-v', ...left]);
    await tool('docker', ['image', 'rm', image]);
  });

  const config = join(dir, 'sacty-v2.yaml');
  const configure = (measured: boolean): Promise<void> =>
    writeFile(config, settings({ database, image, measured, repository, socket: join(dir, 'api.sock') }));
  await configure(true);

  let log = '';
  const start = (program: string, args: readonly string[], env: NodeJS.ProcessEnv): Program => {
    const child = spawn(process.execPath, [join(root, 'bin', program), '-config', config, ...args], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk: Buffer) => {
        log += chunk.toString();
      });
    }
    const started = { child, ended: once(child, 'exit') };
    programs.push(started);
    return started;
  };
  const confirmRunning = ({ child }: Program): void => {
    const shown = log.includes(password) ? '' : log.slice(-2_000);
    assert.ok(child.exitCode === null && child.signalCode === null, `a program has ended: ${shown}`);
  };

  const manager = start('sacty-manager', ['-backend', 'local'], environment());
  // It reports its socket once it accepts connections.
  await Promise.race([once(manager.child.stdout, 'data'), manager.ended]);
  confirmRunning(manager);

  const env = { ...environment(), ...secrets, SACTY_TEST_KEY: 'synthetic-offline-value' };
  const state = ['-state', join(dir, 'state')];
  const call = async (args: readonly string[]) => {
    const program = join(root, 'bin/sacty-v2');
    const options = { cwd: dir, env, timeoutMs: 60_000 };
    const result = await run(process.execPath, [program, '-config', config, ...state, ...args], options);
    const [output, errors] = [result.stdout.toString(), result.stderr.toString()];
    assert.ok(!(output + errors).includes(password), 'a command printed the password');
    return { code: result.code, output, errors };
  };
  const print = async (...args: string[]): Promise<string> => {
    const { code, errors, output } = await call(args);
    assert.equal(code, 0, `${args.join(' ')}: ${errors}`);
    return output;
  };
  /** The caller names the contract of the command. */
  const read = async <T>(...args: string[]): Promise<T> => parseJson(await print('-json', ...args)) as T;
  const show = (id: string): Promise<Detail> => read<Detail>('show', id);

  return {
    repository,
    configure,
    containers,
    print,
    read,
    show,
    log: () => log,
    create: (title: string): Promise<Task> => {
      const request = ['-project', 'stock', '-mode', 'quick', '-title', title, '-criterion', '在庫不足は 0'];
      return read<Task>('create', ...request);
    },
    /** Every controller has prices of its own, as after a change by the operator. */
    work: (usd: number) => start('sacty-v2', [...state, 'work'], { ...env, ...pricing(usd) }),
    /** Also returns if the task waits for a person, so that a failure is reported at once. */
    until: async (controller: Program, id: string, reached: (task: Task) => boolean): Promise<Detail> => {
      for (;;) {
        const detail = await show(id);
        if (reached(detail.task) || settled(detail.task)) return detail;
        confirmRunning(controller);
        await sleep(200, undefined, { signal: t.signal });
      }
    },
    refuse: async (kind: string, task: Task, ...rest: string[]): Promise<void> => {
      const { code, errors, output } = await call(['-json', kind, task.id, ...revisionOf(task), ...rest]);
      assert.notEqual(code, 0, `${kind} was not refused`);
      assert.equal(output, '');
      assert.match(errors, /^sacty-v2: /);
    },
  };
}

interface Choices {
  database: string;
  image: string;
  measured: boolean;
  repository: string;
  socket: string;
}

function settings({ database, image, measured, repository, socket }: Choices): string {
  const comparison = "comparison: {command: [/opt/comparison/probe.mjs], input: 'qty は出庫数'}";
  return `version: 1
database: ${database}
defaults: {context: stock, backend: manager, concurrency: 3, timeout_seconds: 60}
projects:
  stock:
    path: ${JSON.stringify(repository)}
    branch: main
    backends: [manager]
    checks: [[node, --test]]
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
    ${measured ? comparison : ''}
contexts: {stock: {}}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_KEY'}}
backends:
  local: {kind: docker, workspace: task, image: '${image}', network: none}
  manager: {kind: manager, workspace: task, image: '${image}', socket: ${JSON.stringify(socket)}}
`;
}
