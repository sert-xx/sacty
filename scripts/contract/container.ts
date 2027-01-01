import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const format =
  '{{.HostConfig.NetworkMode}}|{{.HostConfig.AutoRemove}}|{{.HostConfig.Privileged}}|{{.Config.User}}|{{json .Mounts}}';

/** Manager の申告とは別に、Docker から見た隔離の設定を確かめる。 */
export async function checkIsolation(id: string): Promise<void> {
  assert.equal(await inspect(id), 'none|true|false|1000:1000|[]');
}

export async function checkRemoved(id: string): Promise<void> {
  assert.equal(await inspect(id), undefined, '回収したはずのコンテナが残っています');
}

/** コンテナがなければ undefined。確認できないことを、ないこととして扱わない。 */
async function inspect(id: string): Promise<string | undefined> {
  assert.match(id, /^[0-9a-f]{64}$/, '実体 ID が Docker のコンテナ ID ではありません');
  try {
    const { stdout } = await run('docker', ['container', 'inspect', '--format', format, id], {
      timeout: 20_000,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
    if (/No such (container|object)/.test(stderr)) return undefined;
    throw new Error('Docker でコンテナの状態を確認できません', { cause: error });
  }
}
