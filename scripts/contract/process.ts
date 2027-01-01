import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const startMs = 15_000;
const stopMs = 15_000;

/** 検査の対象として起動する Manager。実装の言語や内部には依存しない。 */
export class ManagerProcess {
  readonly #command: readonly string[];
  readonly #socket: string;
  #child: ChildProcess | undefined;

  constructor(command: readonly string[], socket: string) {
    this.#command = command;
    this.#socket = socket;
  }

  /** 接続を受け付けるまで待つ。すでに稼働中なら何もしない。 */
  async start(): Promise<void> {
    if (this.#running() !== undefined) return;
    if (await accepts(this.#socket)) throw new Error('ソケットを別の Manager が使用しています');
    const [program = '', ...args] = this.#command;
    // 端末の Ctrl+C は検査側だけが受け取り、環境を回収してから Manager を止める。
    const child = spawn(program, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
    // 起動できなければプロセス ID がなく、下の確認で分かる。
    child.once('error', () => undefined);
    this.#child = child;
    const deadline = Date.now() + startMs;
    while (!(await accepts(this.#socket))) {
      if (this.#running() === undefined) throw new Error('Manager が起動せずに終了しました');
      if (Date.now() > deadline) throw new Error('Manager が接続を受け付けません');
      await sleep(100);
    }
  }

  /** 後始末をさせずに終了させる。ソケットのファイルは残る。 */
  async kill(): Promise<void> {
    const child = this.#running();
    if (child === undefined) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }

  /** 通常の終了。期限内に、待ち受けも残さず終わることを確かめる。 */
  async stop(): Promise<void> {
    const child = this.#running();
    if (child === undefined) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), stopMs);
    await exited;
    clearTimeout(timer);
    if (child.exitCode !== 0) throw new Error('Manager が正常に終了しませんでした');
    const left = await lstat(this.#socket).catch(() => undefined);
    if (left !== undefined) throw new Error('終了した Manager のソケットが残っています');
  }

  /** 検査側が途中で終わるときの最後の手段。 */
  abandon(): void {
    this.#running()?.kill('SIGKILL');
  }

  #running(): ChildProcess | undefined {
    const child = this.#child;
    const alive = child?.pid !== undefined && child.exitCode === null && child.signalCode === null;
    return alive ? child : undefined;
  }
}

/** ファイルがあるだけでは足りない。強制終了した Manager も残すため、接続で判断する。 */
function accepts(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ path });
    const finish = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}
