import type { CallResult } from './cli.js';
import { requireOutput } from './cli.js';
import { containerId, type LocalDocker } from './credentials.js';
import { ExecutionError } from './errors.js';

const tmpfs = 'type=volume,dst=/auth,volume-nocopy';
const options =
  'volume-driver=local,volume-opt=type=tmpfs,volume-opt=device=tmpfs,"volume-opt=o=size=1m,uid=1000,gid=1000,mode=0700"';
export const authMount = `${tmpfs},readonly,${options}`;

// Docker Engine 28.0 rejects this exact combination before creating a container.
// Never try a second launch on an ambiguous error or a lost reply.
export function needsVolumeSource(result: CallResult): boolean {
  return result.code !== 0 && result.stderr.includes('must not set ReadOnly mode when using anonymous volumes');
}

/**
 * Have Docker allocate the same anonymous tmpfs in an offline container. The
 * Runtime inherits it read-only, and must start before the holder goes away.
 * No credential is requested here. A running holder expires even if the caller dies.
 */
export async function startWithAuthSource(
  docker: LocalDocker,
  image: string,
  runtime: (source: string) => string[],
  signal: AbortSignal | undefined,
): Promise<string> {
  const source = await requireOutput(
    docker(
      [
        'run',
        '--detach',
        '--rm',
        '--pull=never',
        '--label',
        'sacty-v2/gh=temporary',
        '--network',
        'none',
        '--read-only',
        '--user',
        '1000:1000',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--log-driver',
        'none',
        '--mount',
        `${tmpfs},${options}`,
        '--entrypoint',
        '/bin/sleep',
        image,
        '45',
      ],
      { signal },
    ),
  );
  if (!containerId.test(source)) throw new ExecutionError('invalid');
  try {
    // --volumes-from would also inherit any other VOLUME declared by the image.
    const format = '{{len .Mounts}}|{{range .Mounts}}{{.Type}}|{{.Destination}}|{{.Driver}}{{end}}';
    const mounts = await requireOutput(
      docker(['container', 'inspect', '--format', format, source], { signal }),
    );
    if (mounts !== '1|volume|/auth|local') throw new ExecutionError('configuration');
    const id = await requireOutput(docker(runtime(source), { signal }));
    if (!containerId.test(id)) throw new ExecutionError('invalid');
    return id;
  } finally {
    await requireOutput(
      docker(['container', 'rm', '-f', '-v', source], { signal: AbortSignal.timeout(15_000) }),
    );
  }
}
