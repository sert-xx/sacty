import type { Publisher } from '@sacty/contracts/backend';

import { requireOutput, systemRunner } from './cli.js';
import type { CallOptions, Runner } from './cli.js';
import { containerId, gitToken, imageId, localDocker, loginScript } from './credentials.js';
import { ExecutionError } from './errors.js';
import { encodeMessage, publishedHead, publisherCommand } from './protocol.js';

const isolation = [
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
  '--memory',
  '512m',
  '--log-driver',
  'none',
  '--rm',
];

const publisherEnv = [
  'GH_CONFIG_DIR=/auth',
  'GH_PROMPT_DISABLED=1',
  'GH_NO_UPDATE_NOTIFIER=1',
  'GIT_TERMINAL_PROMPT=0',
  'GIT_CONFIG_NOSYSTEM=1',
  'GIT_CONFIG_GLOBAL=/dev/null',
  'HOME=/tmp',
].flatMap((entry) => ['--env', entry]);

/**
 * Publishes from a new container that has neither a checkout nor an agent. An
 * offline container writes the login to a tmpfs volume and keeps it mounted.
 * The publishing container can only read it.
 */
export function dockerPublisher(image: string, run: Runner = systemRunner): Publisher {
  return async (publication, signal) => {
    const docker = await localDocker(run, signal);
    const output = (args: readonly string[], options: CallOptions = {}): Promise<string> =>
      requireOutput(docker(args, { signal, ...options }));
    // The tag could move between the two containers.
    const pinned = expect(imageId, await output(['image', 'inspect', image, '--format', '{{.Id}}']));
    const volume = expect(containerId, await output(volumeArgs));
    const mount = `type=volume,src=${volume},dst=/auth,volume-nocopy`;
    try {
      const keeper = expect(
        containerId,
        await output([
          'run',
          ...isolation,
          '-d',
          '--network',
          'none',
          '--mount',
          mount,
          '--entrypoint',
          'sleep',
          pinned,
          '180',
        ]),
      );
      try {
        const token = await gitToken(run, signal, publication.github);
        await output(['exec', '-i', keeper, 'node', '-e', loginScript(publication.github)], { input: token });
        const args = [
          'run',
          ...isolation,
          '-i',
          '--tmpfs',
          '/tmp:rw,nosuid,nodev,size=512m,mode=1777',
          '--mount',
          `${mount},readonly`,
          ...publisherEnv,
          '--entrypoint',
          'timeout',
          pinned,
          '120',
          publisherCommand,
        ];
        return publishedHead(await docker(args, { input: encodeMessage(publication), signal }));
      } finally {
        await discard(output, ['rm', '-f', keeper]);
      }
    } finally {
      await discard(output, ['volume', 'rm', volume]);
    }
  };
}

const volumeArgs = [
  'volume',
  'create',
  '--driver',
  'local',
  '--opt',
  'type=tmpfs',
  '--opt',
  'device=tmpfs',
  '--opt',
  'o=size=1m,uid=1000,gid=1000,mode=0700',
  '--label',
  'sacty-v2/gh=temporary',
];

function expect(pattern: RegExp, value: string): string {
  if (!pattern.test(value)) throw new ExecutionError('unavailable');
  return value;
}

/**
 * Ignores failures. The keeper stops by itself, and the login disappears with
 * the last container that mounts the volume.
 */
async function discard(
  output: (args: readonly string[], options: CallOptions) => Promise<string>,
  args: readonly string[],
): Promise<void> {
  try {
    await output(args, { signal: AbortSignal.timeout(10_000) });
  } catch {
    // The outcome of the publication is already decided.
  }
}
