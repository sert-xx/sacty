import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { ManagerProcess } from './process.js';
import { checkWorkspace } from './workspace.js';

// Manager API v2 の検収試験。送るのは合成データだけで、設定ファイルは読まない。

const usage = `node --import tsx scripts/contract/manager.ts --socket PATH --image IMAGE [--docker] [-- COMMAND ...]

  --socket  Manager の Unix ソケット
  --image   Manager に登録済みの、Node を含むワーカーのイメージ
  --docker  ローカル Docker のネットワークなしのコンテナであることと、その回収も確かめる
  COMMAND   Manager の起動コマンド。指定すると、強制終了からの復旧と通常の終了も確かめる`;
const limitMs = 4 * 60_000;

function parse(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      socket: { type: 'string' },
      image: { type: 'string' },
      docker: { type: 'boolean', default: false },
    },
  });
  const { socket, image, docker } = values;
  if (!socket || !image) throw new Error(usage);
  const path = resolve(socket);
  if (Buffer.byteLength(path) > 103) {
    throw new Error(
      'ソケットの絶対パスが 103 バイトを超えます。--socket に短い専用ディレクトリ（0700）の下を指定してください',
    );
  }
  return { socket: path, image, docker, command: positionals };
}

async function main(args: string[]): Promise<void> {
  const { socket, image, docker, command } = parse(args);
  const stop = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM'] as const) {
    process.once(name, () => stop.abort(new Error('検査を中断しました')));
  }
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(limitMs)]);
  const report = (line: string): void => console.log(line);
  if (command.length === 0) {
    await checkWorkspace({ socket, image, docker, signal, report });
    return;
  }

  const manager = new ManagerProcess(command, socket);
  process.once('exit', () => manager.abandon());
  try {
    await manager.start();
    await checkWorkspace({
      socket,
      image,
      docker,
      signal,
      report,
      restart: async () => {
        await manager.kill();
        await manager.start();
      },
      recover: () => manager.start(),
    });
  } finally {
    await manager.stop();
  }
}

try {
  await main(process.argv.slice(2));
  console.log('Manager API v2 の検収試験に合格しました');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
