import { enterpriseHost } from '@sacty/contracts/github';
import { githubTrust } from '@sacty/system/github-trust';
import type { GitUrl } from '@sacty/config/git-url';
import { ProcessError, run } from '@sacty/system/process';
import type { ProcessFailure, RunResult } from '@sacty/system/process';
import { gitTimeoutMs } from '@sacty/system/worktree';

import { GitSourceError } from './error.js';
import type { GitSourceFailure } from './error.js';

export interface GitCommand {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string | undefined;
  maxBytes?: number | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Named if the command does not finish. */
  place?: string | undefined;
}

/** Relative to the directory of a fetched repository, so that no path needs quoting. */
const knownHosts = '../known_hosts';

// A repository on this host has its own settings. None of them may start a program.
const globalArgs = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'credential.helper=',
  // The login is never offered to another host, not even after a redirect.
  'http.followRedirects=false',
  // Nor is one that the user of this host has, such as a Kerberos ticket.
  'http.emptyAuth=false',
  // A slow transfer may take its time, but one that stands still ends. A server
  // that is still preparing its answer sends about one byte per second.
  'http.lowSpeedLimit=1',
  'http.lowSpeedTime=60',
  // Maintenance could outlive the command and the directory.
  'maintenance.auto=false',
  'gc.auto=0',
].flatMap((setting) => ['-c', setting]);

// Git gives this constant text to a shell. The settings, keys and hosts of the
// user are left out. Only the agent can prove who is asking.
const sshCommand = [
  'ssh -F /dev/null',
  'BatchMode=yes',
  'IdentityFile=none',
  'PreferredAuthentications=publickey',
  'StrictHostKeyChecking=yes',
  `UserKnownHostsFile=${knownHosts}`,
  // The default depends on how ssh was built, but operators need one fixed place.
  'GlobalKnownHostsFile=/etc/ssh/ssh_known_hosts',
  'UpdateHostKeys=no',
  'ConnectTimeout=30',
  'ServerAliveInterval=15',
  'ServerAliveCountMax=4',
].join(' -o ');

function inherit(names: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function commonEnvironment(): NodeJS.ProcessEnv {
  return {
    ...inherit(['PATH', 'TMPDIR']),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
}

/** For commands that only read what is already on this host. */
export function offlineEnvironment(): NodeJS.ProcessEnv {
  // Unlike a setting, the variable also overrides those of the repository.
  return { ...commonEnvironment(), GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1' };
}

/**
 * For commands that connect to one repository. The home directory has to be
 * empty, because a transfer would look for a login in it. The login is
 * "user:secret" and only for HTTPS. It is bound to the URL, not to the command.
 */
export function remoteEnvironment(url: GitUrl, home: string, login?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...commonEnvironment(),
    ...(url.transport === 'https' && enterpriseHost(url.host) ? githubTrust(url.host) : {}),
    HOME: home,
    GIT_ALLOW_PROTOCOL: url.transport,
  };
  if (url.transport === 'ssh') {
    return {
      ...env,
      ...inherit(['SSH_AUTH_SOCK']),
      GIT_SSH_COMMAND: sshCommand,
      GIT_SSH_VARIANT: 'ssh',
    };
  }
  Object.assign(env, inherit(['HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO']));
  if (login === undefined) return env;
  return {
    ...env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${url.url}.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(login).toString('base64')}`,
  };
}

const interruptions: Readonly<Record<ProcessFailure, GitSourceFailure>> = {
  start: 'git',
  timeout: 'timeout',
  cancelled: 'cancelled',
  output_limit: 'limit',
  incomplete_output: 'unreachable',
};

/** Any exit code is a result. The caller has to keep the output to itself. */
export async function runGit(args: readonly string[], command: GitCommand): Promise<RunResult> {
  const { cwd, env, input, maxBytes, signal, place, timeoutMs = gitTimeoutMs } = command;
  const all = [...globalArgs, '--no-pager', '--literal-pathspecs', ...args];
  try {
    return await run('git', all, { cwd, env, input, maxBytes, signal, timeoutMs });
  } catch (error) {
    throw new GitSourceError(error instanceof ProcessError ? interruptions[error.reason] : 'git', place);
  }
}

// The first match decides. The text itself is never shown, because a server
// writes parts of it.
const connectionFailures: readonly (readonly [RegExp, GitSourceFailure])[] = [
  [/ssh: (?:command )?not found|cannot run ssh/i, 'git'],
  [/host key verification failed|remote host identification has changed/i, 'host_key'],
  [/returned error: 30\d/i, 'moved'],
  [/mismatched algorithms/i, 'unsupported'],
  [/not our ref|unadvertised object|couldn't find remote ref/i, 'version'],
  [/could not read (?:username|password)|authentication failed|permission denied|error: 40[13]/i, 'login'],
  [/repository .*not found|could not be found|not appear to be a git repository|does not exist/i, 'missing'],
];

export function connectionFailure(stderr: string): GitSourceFailure {
  return connectionFailures.find(([pattern]) => pattern.test(stderr))?.[1] ?? 'unreachable';
}
