import type { Spec } from '@sacty/contracts/job';
import { lifetime } from '@sacty/domain/job';
import type { CallOptions, CallResult } from './cli.js';
import { outputText, requireOutput } from './cli.js';
import { containerId } from './credentials.js';
import { commandError, ExecutionError } from './errors.js';
import { runtimeCommand } from './protocol.js';

type Docker = (args: readonly string[], options?: CallOptions) => Promise<CallResult>;
const label = 'sacty-api-owner';
const format = [
  '{{.Id}}',
  '{{index .Config.Labels "' + label + '"}}',
  '{{.HostConfig.NetworkMode}}',
  '{{.Config.Image}}',
  '{{json .Config.Entrypoint}}',
  '{{json .Config.Cmd}}',
  '{{.State.Status}}',
].join('|');

/** Only the network namespace is shared. Neither container mounts the other's files. */
export async function apiSidecar(
  docker: Docker,
  spec: Spec,
  worker: string,
  signal: AbortSignal | undefined,
  action: 'ensure' | 'remove',
) {
  const name = 'sacty-api-' + worker;
  const cmd = ['api-proxy', String(lifetime(spec))];
  const network = 'container:' + worker;
  const find = async () => {
    const result = await docker(['container', 'inspect', '--format', format, name], { signal });
    if (result.code !== 0) {
      if (
        result.stderr.includes('No such container: ' + name) ||
        result.stderr.includes('No such object: ' + name)
      )
        return;
      throw commandError(result.stderr);
    }
    const [id, owner, mode, image, entry, args, state] = outputText(result).split('|');
    if (
      !containerId.test(id) ||
      owner !== worker ||
      mode !== network ||
      image !== spec.image ||
      entry !== JSON.stringify([runtimeCommand]) ||
      args !== JSON.stringify(cmd)
    )
      throw new ExecutionError('conflict');
    if (action === 'ensure' && state !== 'running') throw new ExecutionError('unavailable');
    return id;
  };
  const current = await find();
  if (action === 'remove') {
    if (current) {
      const result = await docker(['container', 'rm', '-f', current], { signal });
      if (result.code !== 0 && !result.stderr.includes('No such container: ' + current))
        throw commandError(result.stderr);
    }
    return;
  }
  if (current) return current;
  const result = await docker(
    [
      'run',
      '--detach',
      '--pull=never',
      '--rm',
      '--name',
      name,
      '--network',
      network,
      '--label',
      label + '=' + worker,
      '--user',
      '1000:1000',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      '96',
      '--memory',
      '256m',
      '--log-driver',
      'none',
      '--entrypoint',
      runtimeCommand,
      spec.image,
      ...cmd,
    ],
    { signal },
  );
  // A concurrent submission can win the race. Always verify the actual owner first.
  const actual = await find();
  if (!actual) {
    await requireOutput(Promise.resolve(result));
    throw new ExecutionError('unavailable');
  }
  return actual;
}
