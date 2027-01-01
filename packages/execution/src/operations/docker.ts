import type { Location } from '@sacty/contracts/operations';
import { requireOutput, type Runner } from '../cli.js';
import { containerId, imageId, localDocker } from '../credentials.js';
import { runtimeCommand } from '../protocol.js';
import { lifetime, proxyPath, type Container, type Visit } from './environment.js';

export async function inDocker(
  { registration, backend }: Location,
  visit: Visit,
  run: Runner,
  signal?: AbortSignal,
) {
  const docker = await localDocker(run, signal);
  const output = (args: string[]) => requireOutput(docker(args, { signal }));
  const resolve = async (image: string) => {
    const pinned = await output(['image', 'inspect', image, '--format', '{{.Id}}']);
    if (!imageId.test(pinned)) throw new Error();
    return pinned;
  };
  const pinned = await resolve(backend.image);
  const containers = new Map<Container, string>();
  const start = async (name: Container, network: string[]) => {
    const external = name === 'proxy' && registration.route === 'external';
    const image = external ? await resolve(registration.proxy_image ?? '') : pinned;
    const id = await output([
      'run',
      '-d',
      '--rm',
      '--init',
      '--pull=never',
      '--user',
      '1000:1000',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      '128',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=32m,mode=1777',
      '--memory',
      '512m',
      '--log-driver',
      'none',
      '--label',
      'sacty-v2/operation=' + name,
      ...network,
      '--entrypoint',
      external ? 'timeout' : 'sleep',
      image,
      String(lifetime),
      ...(external ? [proxyPath] : []),
    ]);
    if (!containerId.test(id)) throw new Error();
    containers.set(name, id);
    return id;
  };
  try {
    const worker = await start('worker', backend.network ? ['--network', backend.network] : []);
    if (registration.route !== 'disabled') await start('proxy', ['--network', 'container:' + worker]);
    return await visit(async (name, opts) => {
      const id = containers.get(name);
      if (!id) throw new Error();
      return docker(['exec', '-i', id, runtimeCommand, name === 'proxy' ? 'operation-proxy' : 'operate'], opts);
    });
  } finally {
    // Remove the sidecar before the namespace owner. Check both even if one failed.
    let failed = false;
    for (const id of [...containers.values()].reverse()) {
      try {
        const result = await docker(['rm', '-f', id]);
        if (result.code !== 0 && !result.stderr.includes('No such container')) failed = true;
      } catch {
        failed = true;
      }
    }
    if (failed)
      process.emitWarning('操作用コンテナの終了を確認できません。自動終了後に残存を確認してください', {
        code: 'SACTY_OPERATION_CLEANUP',
      });
  }
}
