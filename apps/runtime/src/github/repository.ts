import { PublicationError } from '@sacty/contracts/backend';
import { rejectedAppend } from '@sacty/system/github-append';
import { githubSite } from '@sacty/contracts/github';
import { outbound } from '@sacty/system/outbound';
import { githubTrust } from '@sacty/system/github-trust';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run, type RunResult } from '@sacty/system/process';

/** Holds a login that another container prepared. Only used without a token. */
export const loginDirectory = '/auth';

export interface Access {
  /** The repository as owner/name. The caller has validated it. */
  github: string;
  /** Empty to use the prepared login. */
  token: string;
  signal?: AbortSignal | undefined;
}

/** A temporary repository that knows one remote and never has a checkout. */
export interface Repository {
  dir: string;
  git: (args: readonly string[], input?: string) => Promise<string>;
  /** Runs outside the repository, so its content cannot influence the command. */
  gh: (args: readonly string[], input?: string) => Promise<string>;
  /**
   * Like both of them, but any exit code is a result. The caller has to keep the
   * output to itself, because it can quote private details.
   */
  attempt: (command: 'git' | 'gh', args: readonly string[], input?: string) => Promise<RunResult>;
  /** Fetches one commit with its file names, but without any file content. */
  fetchCommit: (commit: string) => Promise<void>;
}

/** Leaves out all content that is not requested by its own object ID. */
export const fetchArgs = ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--filter=blob:none'];

const tokenPattern = /^[A-Za-z0-9_.-]{1,4096}$/;

const configFor = (host: string) =>
  [
    'core.hooksPath=/dev/null',
    // The login is never offered to another host, not even after a redirect.
    `credential.https://${host}.helper=!gh auth git-credential`,
    'http.followRedirects=false',
    'protocol.allow=never',
    'protocol.https.allow=always',
    // Maintenance could outlive the command and the directory.
    'maintenance.auto=false',
    'user.name=Sacty',
    'user.email=sacty-v2@example.invalid',
  ].flatMap((setting) => ['-c', setting]);

export function validToken(token: string): boolean {
  return tokenPattern.test(token);
}

function environment(home: string, token: string, host: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...githubTrust(host),
    GH_HOST: host,
    HOME: home,
    GH_CONFIG_DIR: token === '' ? loginDirectory : home,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
  if (token !== '') env[host === 'github.com' ? 'GH_TOKEN' : 'GH_ENTERPRISE_TOKEN'] = token;
  for (const name of ['PATH', 'TMPDIR']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * Lends a new repository and deletes it afterwards. The token only exists in the
 * environment of the commands. No error contains it or the output of a command.
 */
export async function withRepository<T>(
  { github, token, signal }: Access,
  use: (repository: Repository) => Promise<T>,
): Promise<T> {
  if (token !== '' && !validToken(token)) throw new Error('GitHub の認証情報の形式が不正です');
  const root = await mkdtemp(join(tmpdir(), 'sacty-git-'));
  try {
    const home = join(root, 'home');
    const dir = join(root, 'repository');
    await mkdir(home);
    await mkdir(dir);

    const { host, url } = githubSite(github);
    const gitConfig = configFor(host);
    const env = environment(home, token, host);
    const attempt: Repository['attempt'] = (command, args, input) => {
      if (command === 'gh')
        return outbound('github', url, () => run(command, args, { cwd: home, env, input, signal }), { signal });
      return run(command, [...gitConfig, ...args], { cwd: dir, env, input, signal });
    };
    const call = async (command: 'git' | 'gh', args: readonly string[], input?: string): Promise<string> => {
      const { stdout, code } = await attempt(command, args, input);
      if (
        code !== 0 &&
        command === 'gh' &&
        args.includes('graphql') &&
        input &&
        rejectedAppend(stdout.toString())
      )
        throw new PublicationError('refused');
      if (code !== 0) throw new Error(`${command} ${args[0] ?? ''} が失敗しました (${code})`);
      return stdout.toString();
    };
    const git: Repository['git'] = (args, input) => call('git', args, input);
    const gh: Repository['gh'] = (args, input) => call('gh', args, input);
    const fetchCommit = async (commit: string): Promise<void> => {
      await git([...fetchArgs, '--depth=1', 'origin', commit]);
    };

    await git(['init', '--quiet', '--bare', '--template=', '--initial-branch=main']);
    await git(['remote', 'add', 'origin', `${url}.git`]);
    return await use({ dir, git, gh, attempt, fetchCommit });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
