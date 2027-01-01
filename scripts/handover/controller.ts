import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import type { ProviderName } from '@sacty/contracts/config';
import type { State, Task } from '@sacty/contracts/task';

export const root = path.resolve(import.meta.dirname, '../..');
export const execute = promisify(execFile);

/** 設定が参照する環境変数。値は進行プロセスにだけ渡す。 */
export const keyNames: Readonly<Record<ProviderName, string>> = {
  codex: 'HANDOVER_CODEX_KEY',
  claude: 'HANDOVER_CLAUDE_KEY',
};

/** 運用者が進行プロセスを起動するときに決めるもの。 */
export interface Environment {
  /** 空文字は、鍵がないことを表す。 */
  keys: Readonly<Record<ProviderName, string>>;
  /** SACTY_PRICING_JSON の内容。 */
  pricing?: string;
}

const program = path.join(root, 'bin/sacty-v2');
const callMs = 60_000;
const waitMs = 5 * 60_000;
const settleRounds = 60;
const busy: ReadonlySet<State> = new Set<State>(['queued', 'running', 'cleaning', 'stopping']);

/** 1 つの設定と保存先に対する、公開の CLI の操作。製品の内部は呼び出さない。 */
export class Controller {
  readonly #args: readonly string[];
  readonly #signal: AbortSignal;
  #worker: ChildProcess | undefined;
  #log = '';

  constructor(config: string, state: string, signal: AbortSignal) {
    this.#args = [program, '-config', config, '-state', state];
    this.#signal = signal;
  }

  async text(...args: readonly string[]): Promise<string> {
    const options = { timeout: callMs, maxBuffer: 32 * 1024 ** 2 };
    const { stdout } = await execute(process.execPath, [...this.#args, ...args], options);
    return stdout;
  }

  async json<T>(...args: readonly string[]): Promise<T> {
    return JSON.parse(await this.text('-json', ...args)) as T;
  }

  /** 進行プロセスを起動する。人だけが続けられる状態になると、自分で終わる。 */
  start({ keys, pricing }: Environment): ChildProcess {
    if (this.#worker !== undefined) throw new Error('進行プロセスを二重に起動しようとしました');
    this.#log = '';
    const env = {
      ...process.env,
      [keyNames.codex]: keys.codex,
      [keyNames.claude]: keys.claude,
      ...(pricing !== undefined && { SACTY_PRICING_JSON: pricing }),
    };
    // 端末の Ctrl+C は試験側だけが受け取り、環境を回収してから終わる。
    const child = spawn(process.execPath, [...this.#args, 'work', '-drain'], {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // 起動できなければプロセス ID がなく、hasEnded で分かる。
    child.once('error', () => undefined);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => {
        this.#log = (this.#log + text).slice(-4000);
      });
    }
    this.#worker = child;
    return child;
  }

  /** 新しい進行プロセスで、人の番になるまで進める。 */
  async drain(environment: Environment): Promise<void> {
    const child = this.start(environment);
    await this.until(async () => hasEnded(child) || undefined);
    this.#worker = undefined;
    if (child.exitCode === 0) return;
    // 最後の出力は、終了の通知より後に届くことがある。
    await sleep(200);
    throw new Error(`進行プロセスが終了コード ${child.exitCode} で止まりました。\n${this.#log}`);
  }

  /** 状態になるまで待つ。決まった時間を待つだけでは、遅い環境で結果が変わる。 */
  async until<T>(check: () => Promise<T | undefined>): Promise<T> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      this.#signal.throwIfAborted();
      const found = await check();
      if (found !== undefined) return found;
      if (this.#worker === undefined || hasEnded(this.#worker)) {
        throw new Error(`待っている状態になる前に、進行プロセスが終わりました。\n${this.#log}`);
      }
      if (Date.now() > deadline) throw new Error('処理が時間内に終わりません');
      await sleep(200);
    }
  }

  /** 後始末をさせずに終わらせる。コンテナの中の作業は止まらない。 */
  async kill(): Promise<void> {
    const child = this.#worker;
    this.#worker = undefined;
    if (child === undefined || hasEnded(child)) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }

  /** 試験側が途中で終わるときの最後の手段。 */
  abandon(): void {
    this.#worker?.kill('SIGKILL');
  }

  /**
   * 残った依頼を取り消し、実行環境の回収が終わるまで進める。どのコンテナが
   * この試験のものかは保存先だけが知っているので、消す前に必ず呼び出す。
   */
  async settle(environment: Environment): Promise<void> {
    await this.kill();
    for (let round = 0; round < settleRounds; round++) {
      const tasks = await this.json<Task[]>('list');
      const left = tasks.filter(({ active, state }) => active !== undefined || busy.has(state));
      if (left.length === 0) {
        await this.kill();
        return;
      }
      for (const { id } of left) {
        // 状態によって片方だけを選べる。どちらも選べなければ、次の回に改めて試す。
        for (const kind of ['cancel', 'cleanup']) await this.text(kind, id).catch(() => undefined);
      }
      if (this.#worker === undefined || hasEnded(this.#worker)) {
        this.#worker = undefined;
        this.start(environment);
      }
      await sleep(1000);
    }
    await this.kill();
    throw new Error('依頼の取り消しと実行環境の回収が終わりません');
  }
}

function hasEnded({ exitCode, pid, signalCode }: ChildProcess): boolean {
  return pid === undefined || exitCode !== null || signalCode !== null;
}
