import { githubTrust } from '@sacty/system/github-trust';
import { maxResponse } from '@sacty/contracts/job';
import { ProcessError, run } from '@sacty/system/process';

import { commandError, ExecutionError } from './errors.js';

export type Program = 'docker' | 'kubectl' | 'gh';

export interface CallOptions {
  input?: string | Uint8Array | undefined;
  signal?: AbortSignal | undefined;
  /** Receives the output as it arrives, also from a call that is interrupted. */
  onStdout?: ((chunk: Buffer) => void) | undefined;
}

export interface CallResult {
  stdout: Buffer;
  stderr: string;
  code: number;
}

/** Fails only if the program did not run to its end. An exit code is a result. */
export type Runner = (program: Program, args: readonly string[], options?: CallOptions) => Promise<CallResult>;

// Longer than any exchange with a runtime and any request of kubectl.
const timeoutMs = 150_000;

const common = ['HOME', 'PATH', 'TMPDIR', 'USER', 'XDG_CONFIG_HOME'];
const inherited: Record<Program, readonly string[]> = {
  docker: [
    ...common,
    'XDG_RUNTIME_DIR',
    'DOCKER_CONFIG',
    'DOCKER_CONTEXT',
    'DOCKER_HOST',
    'DOCKER_CERT_PATH',
    'DOCKER_TLS_VERIFY',
  ],
  kubectl: [
    ...common,
    'XDG_RUNTIME_DIR',
    'KUBECONFIG',
    'KUBERLR_KUBECTL_VERSION',
    'CLOUDSDK_CONFIG',
    'AWS_PROFILE',
    'AWS_REGION',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'HTTPS_PROXY',
    'NO_PROXY',
  ],
  gh: [...common, 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'],
};

/** Only the listed variables reach a program. The others may hold secrets. */
function environment(program: Program, args: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of inherited[program]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (program === 'gh') {
    const at = args.indexOf('--hostname'),
      host = at < 0 ? 'github.com' : args[at + 1];
    if (host !== 'github.com') {
      delete env.GH_TOKEN;
      delete env.GITHUB_TOKEN;
    }
    return { ...env, ...githubTrust(host), GH_HOST: host, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
  }
  // The diagnostics are matched in English.
  return { ...env, LC_ALL: 'C', LANG: 'C' };
}

export const systemRunner: Runner = async (program, args, { input, signal, onStdout } = {}) => {
  try {
    const { stdout, stderr, code } = await run(program, args, {
      env: environment(program, args),
      maxBytes: program === 'gh' ? 4096 : maxResponse,
      timeoutMs,
      input,
      signal,
      onOutput: (chunk, name) => {
        if (name === 'stdout') onStdout?.(chunk);
      },
    });
    return { stdout, stderr: stderr.toString('utf8').trim(), code };
  } catch (error) {
    throw new ExecutionError(failureCode(error));
  }
};

function failureCode(error: unknown): 'configuration' | 'invalid' | 'unavailable' {
  if (!(error instanceof ProcessError)) return 'unavailable';
  if (error.code === 'ENOENT') return 'configuration';
  return error.reason === 'output_limit' ? 'invalid' : 'unavailable';
}

export function outputText({ stdout }: CallResult): string {
  return stdout.toString('utf8').trim();
}

/** For a command whose only expected outcome is success. */
export async function requireOutput(result: Promise<CallResult>): Promise<string> {
  const settled = await result;
  if (settled.code !== 0) throw commandError(settled.stderr);
  return outputText(settled);
}

export function withDeadline(signal: AbortSignal | undefined, milliseconds: number): AbortSignal {
  const deadline = AbortSignal.timeout(milliseconds);
  return signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
}
