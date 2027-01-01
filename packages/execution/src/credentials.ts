import { setTimeout as delay } from 'node:timers/promises';

import { githubSite } from '@sacty/contracts/github';
import { outputText, requireOutput, withDeadline } from './cli.js';
import type { CallOptions, CallResult, Runner } from './cli.js';
import { ExecutionError } from './errors.js';

/** Calls Docker on one fixed socket. */
export type LocalDocker = (args: readonly string[], options?: CallOptions) => Promise<CallResult>;

export const containerId = /^[0-9a-f]{64}$/;
export const imageId = /^sha256:[0-9a-f]{64}$/;

const tokenPattern = /^[A-Za-z0-9_.-]{1,4096}$/;

/** Pass the result only through standard input. Arguments are visible to others. */
export async function gitToken(run: Runner, signal?: AbortSignal, github?: string): Promise<string> {
  const host = github ? githubSite(github).host : 'github.com';
  const result = await run('gh', ['auth', 'token', '--hostname', host], { signal });
  const token = outputText(result);
  if (result.code !== 0 || !tokenPattern.test(token)) throw new ExecutionError('access');
  return token;
}

/**
 * Refuses a remote daemon, which would receive the credential. The socket stays
 * fixed even if the operator switches to another context in the meantime.
 */
export async function localDocker(run: Runner, signal?: AbortSignal): Promise<LocalDocker> {
  const isLocal = (host: string): boolean => host.startsWith('unix:///');
  const configured = process.env['DOCKER_HOST'] ?? '';
  if (configured !== '' && !isLocal(configured)) throw new ExecutionError('access');
  const args = ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'];
  const result = await run('docker', args, { signal });
  const host = outputText(result);
  if (result.code !== 0 || !isLocal(host)) throw new ExecutionError('access');
  return (args, options) => run('docker', ['--host', host, ...args], options);
}

const requireTmpfs = String.raw`
const fs=require("node:fs");
const mount=fs.readFileSync("/proc/self/mountinfo","utf8").split("\n").find(x=>x.split(" ")[4]==="/auth");
if(!mount?.includes(" - tmpfs "))process.exit(1);
`;

/** Writes the login for gh once. A sealed volume never receives another one. */
export const prepareScript = String.raw`${requireTmpfs}
const token=fs.readFileSync(0,"utf8").trim();
if(!/^[A-Za-z0-9_.-]+$/.test(token))process.exit(1);
if(!fs.existsSync("/auth/sealed")&&!fs.existsSync("/auth/hosts.yml")){
 fs.writeFileSync("/auth/hosts.yml","github.com:\n    oauth_token: "+JSON.stringify(token)+"\n    git_protocol: https\n",{flag:"wx",mode:0o400});
}
`;

export function loginScript(id: string | undefined): string {
  if (!id) return prepareScript;
  const { host } = githubSite(id);
  return prepareScript.replace('github.com:', host + ':');
}

const sealScript = String.raw`${requireTmpfs}
if(!fs.existsSync("/auth/sealed"))fs.writeFileSync("/auth/sealed","",{flag:"wx",mode:0o400});
fs.rmSync("/auth/hosts.yml",{force:true});
if(fs.existsSync("/auth/hosts.yml"))process.exit(1);
`;

/**
 * Lends the login to a runtime while it fetches its source. The runtime mounts
 * the volume read-only, so only a separate offline container can write to it.
 */
export async function withCredential<T>(
  run: Runner,
  id: string,
  signal: AbortSignal | undefined,
  use: (docker: LocalDocker) => Promise<T>,
  github?: string,
): Promise<T> {
  const docker = await localDocker(run, signal);
  const { image, volume } = await inspectVolume(docker, id, signal);
  const write = async (script: string, options: CallOptions): Promise<void> => {
    const { code } = await docker(writerArgs(image, volume, script), options);
    if (code !== 0) throw new ExecutionError('access');
  };
  // After a lost response only the manifest is missing. That needs no login.
  const marker = await docker(['exec', id, 'test', '-f', '/auth/sealed'], { signal });
  const token = marker.code === 0 ? undefined : await gitToken(run, signal, github);
  try {
    if (token !== undefined) await write(loginScript(github), { input: token, signal });
    return await use(docker);
  } finally {
    // Even after a cancellation. A login that may remain fails the whole load.
    await write(sealScript, { input: '', signal: AbortSignal.timeout(15_000) });
  }
}

async function inspectVolume(
  docker: LocalDocker,
  id: string,
  signal: AbortSignal | undefined,
): Promise<{ image: string; volume: string }> {
  const format =
    '{{.Image}}|{{range .Mounts}}{{if eq .Destination "/auth"}}{{.Name}}|{{.RW}}|{{.Driver}}{{end}}{{end}}' +
    '{{range .HostConfig.VolumesFrom}}|{{.}}{{end}}';
  const result = await docker(['container', 'inspect', '--format', format, id], { signal });
  const fields = outputText(result).split('|');
  const [image = '', volume = '', writable, driver, source] = fields;
  if (
    result.code !== 0 ||
    (fields.length !== 4 && fields.length !== 5) ||
    !imageId.test(image) ||
    !containerId.test(volume) ||
    writable !== 'false' ||
    driver !== 'local'
  ) {
    throw new ExecutionError('conflict');
  }
  if (source !== undefined) await confirmRemoval(docker, source, signal);
  return { image, volume };
}

// A concurrent ensure or a lost removal reply can leave the temporary holder
// attached. Never request a login until Docker confirms the holder is gone.
async function confirmRemoval(docker: LocalDocker, source: string, signal?: AbortSignal): Promise<void> {
  if (!/^[a-f0-9]{64}:ro$/.test(source)) throw new ExecutionError('conflict');
  const holder = source.slice(0, -3);
  const limit = withDeadline(signal, 50_000);
  const present = () =>
    requireOutput(
      docker(['container', 'ls', '--all', '--quiet', '--filter', `id=${holder}`], { signal: limit }),
    );
  if (!(await present())) return;
  // A holder expires after 45s. Docker wait observes exit, before --rm finishes.
  // Check absence, as list and inspect can report different states while removing.
  const result = await docker(['container', 'wait', holder], { signal: limit });
  if (result.code === 0) {
    for (const ms of [40, 120, 360, 1000]) {
      if (!(await present())) return;
      try {
        await delay(ms, undefined, { signal: limit });
      } catch {
        throw new ExecutionError('unavailable');
      }
    }
  }
  if (await present()) throw new ExecutionError('unavailable');
}

function writerArgs(image: string, volume: string, script: string): string[] {
  return [
    'run',
    '--rm',
    '-i',
    '--pull=never',
    '--read-only',
    '--network',
    'none',
    '--user',
    '1000:1000',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--log-driver',
    'none',
    '--mount',
    `type=volume,src=${volume},dst=/auth,volume-nocopy`,
    '--entrypoint',
    'node',
    image,
    '-e',
    script,
  ];
}
