import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseGitUrl } from '@sacty/config/git-url';
import type { GitUrl } from '@sacty/config/git-url';
import type { RepositoryPermission } from '@sacty/config/permit';
import type { Secrets } from '@sacty/config/secrets';
import { lookup } from '@sacty/system/worktree/files';

import { remoteEnvironment } from './client.js';
import { CommittedSource } from './committed.js';
import type { OpenSubmodule } from './committed.js';
import { DirectorySource, localPath, permittedDirectory } from './directory.js';
import { GitSourceError } from './error.js';
import { LocalRepository, RemoteRepository } from './repository.js';
import { Budget, once } from './source.js';
import type { GitChange, GitLocation, GitOrigin, GitSource } from './source.js';
import { isRelativeUrl, resolveUrl } from './url.js';

export interface GitSourceOptions {
  /**
   * Decides before every connection, also for each parent and each submodule.
   * There is no default, so that nothing is permitted by omission. True means
   * granted. An anonymous repository is read without any login, even if there is
   * one for its host. SSH always sends one, so there it means denied.
   */
  allows: (url: GitUrl) => boolean | RepositoryPermission;
  /** The directories on this host that may be read. None if omitted. */
  directories?: readonly string[] | undefined;
  /** References to secrets by the host of the URL. Each one is only sent to its own host. */
  credentials?: Readonly<Record<string, string>> | undefined;
  secrets: Secrets;
  /** A file with the keys of SSH hosts. Only the list of the system is used if omitted. */
  knownHosts?: string | undefined;
  /** Limits the content of all files together, 64 MiB by default. */
  maxBytes?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface GitSources {
  /**
   * Opens one version. Equal references of one repository always give the same
   * commit. Name the source whose content led to this location, because only
   * current content of this host may refer to another place on this host.
   */
  open(location: GitLocation, from?: GitSource): Promise<GitSource>;
  /**
   * The latest commits up to a remote version that changed one of the paths, the
   * latest first. It follows the branch and not what was merged into it. Older
   * changes than those in the given number of commits are not found.
   */
  history(source: GitSource, paths: readonly string[], depth?: number): Promise<GitChange[]>;
  /**
   * Every commit of the branch itself up to a remote version, the latest first. It
   * never connects, so it only has those that an earlier call of `history` has fetched.
   */
  line(source: GitSource): Promise<string[]>;
}

const defaultMaxBytes = 64 * 1024 * 1024;
/** Bounds the transfer for a repository that also has much code. */
const defaultDepth = 1000;
const loginPattern = /^[!-~]+$/;

/**
 * Lends read access to Git for one request, so that the definition of a project
 * and its guidance come from the same versions. Everything that was fetched is
 * deleted afterwards. What cannot be read is reported as a GitSourceError.
 */
export async function withGitSources<T>(
  options: GitSourceOptions,
  use: (sources: GitSources) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'sacty-source-'));
  const closing = new AbortController();
  const signals = [closing.signal, ...(options.signal === undefined ? [] : [options.signal])];
  const session = new Session(root, options, AbortSignal.any(signals));
  try {
    return await use(session);
  } finally {
    // After a failure, other commands may still be writing.
    closing.abort();
    await session.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

class Session implements GitSources {
  readonly #root: string;
  readonly #options: GitSourceOptions;
  readonly #signal: AbortSignal;
  readonly #budget: Budget;
  readonly #remotes = new Map<string, Promise<RemoteRepository>>();
  readonly #locals = new Map<string, Promise<LocalRepository>>();
  readonly #directories = new Map<string, Promise<DirectorySource>>();
  readonly #logins = new Map<string, Promise<string>>();
  readonly #files = new Map<string, Promise<void>>();
  #count = 0;

  constructor(root: string, options: GitSourceOptions, signal: AbortSignal) {
    this.#root = root;
    this.#options = options;
    this.#signal = signal;
    this.#budget = new Budget(options.maxBytes ?? defaultMaxBytes);
  }

  async close(): Promise<void> {
    const opened = await Promise.allSettled(this.#directories.values());
    await Promise.all(
      opened.map((result) => (result.status === 'fulfilled' ? result.value.close() : undefined)),
    );
  }

  async open({ repository, ref, commit }: GitLocation, from?: GitSource): Promise<GitSource> {
    const path = localPath(repository);
    if (path === undefined) return this.#openRemote(parseUrl(repository), ref, commit);
    if (from !== undefined && from.origin.kind !== 'directory') throw new GitSourceError('local');
    const directory = await permittedDirectory(path, this.#options.directories ?? []);
    if (ref === undefined && commit === undefined) {
      return once(this.#directories, directory, () =>
        DirectorySource.open(directory, this.#budget, this.#signal),
      );
    }
    const local = await once(this.#locals, directory, () => LocalRepository.open(directory, this.#signal));
    const version = commit === undefined ? await local.resolve(ref ?? '') : { commit };
    await local.prepare(version.commit);
    return this.#source({ kind: 'repository', path: directory, ...version }, local);
  }

  async history(
    { origin }: GitSource,
    paths: readonly string[],
    depth: number = defaultDepth,
  ): Promise<GitChange[]> {
    if (origin.kind !== 'remote') throw new GitSourceError('local');
    return (await this.#remote(origin.url)).history(origin.commit, paths, depth);
  }

  async line({ origin }: GitSource): Promise<string[]> {
    if (origin.kind !== 'remote') throw new GitSourceError('local');
    return (await this.#remote(origin.url)).line(origin.commit);
  }

  async #remote(url: GitUrl): Promise<RemoteRepository> {
    const anonymous = this.#isAnonymous(url);
    // What was fetched with a login is never reused without one.
    const key = `${anonymous ? 'anonymous' : 'granted'} ${url.url}`;
    return once(this.#remotes, key, () => this.#connect(url, anonymous));
  }

  async #openRemote(url: GitUrl, ref: string | undefined, commit: string | undefined): Promise<GitSource> {
    const remote = await this.#remote(url);
    const version = commit === undefined ? await remote.resolve(ref) : { commit };
    await remote.prepare(version.commit);
    return this.#source({ kind: 'remote', url, ...version }, remote);
  }

  #source(
    origin: Exclude<GitOrigin, { kind: 'directory' }>,
    repository: RemoteRepository | LocalRepository,
  ): GitSource {
    const openSubmodule: OpenSubmodule = (written, commit, path) => {
      let text: string | undefined = written;
      if (isRelativeUrl(written)) {
        if (origin.kind !== 'remote') throw new GitSourceError('local', path);
        text = resolveUrl(origin.url.url, written);
      }
      if (text === undefined) throw new GitSourceError('submodule', path);
      return this.#openRemote(parseUrl(text, path), undefined, commit);
    };
    return new CommittedSource(origin, repository, this.#budget, openSubmodule);
  }

  /** Whether the login has to be left out. Fails if the repository must not be contacted at all. */
  #isAnonymous(url: GitUrl): boolean {
    const permission = this.#options.allows(url);
    if (permission === true || permission === 'granted') return false;
    if (permission === 'anonymous' && url.transport === 'https') return true;
    throw new GitSourceError('denied', url.url);
  }

  async #connect(url: GitUrl, anonymous: boolean): Promise<RemoteRepository> {
    const home = join(this.#root, 'home');
    await mkdir(home, { recursive: true });
    if (url.transport === 'ssh') await once(this.#files, 'known_hosts', () => this.#writeKnownHosts());
    const env = remoteEnvironment(url, home, anonymous ? undefined : await this.#login(url));
    const dir = join(this.#root, `repository-${++this.#count}`);
    await mkdir(dir);
    return RemoteRepository.create(dir, url, { env, anonymous }, this.#signal);
  }

  async #login({ transport, host, url }: GitUrl): Promise<string | undefined> {
    const reference = lookup<string>(this.#options.credentials ?? {}, host);
    if (transport !== 'https' || reference === undefined) return undefined;
    return once(this.#logins, host, async () => {
      // The original error could describe where the secret is kept.
      const value = await this.#options.secrets(reference).catch(() => '');
      if (!loginPattern.test(value)) throw new GitSourceError('login', url);
      // Services that accept a token alone ignore the name.
      return value.includes(':') ? value : `x-access-token:${value}`;
    });
  }

  async #writeKnownHosts(): Promise<void> {
    const { knownHosts } = this.#options;
    try {
      const path = knownHosts === undefined ? undefined : localPath(knownHosts);
      if (knownHosts !== undefined && path === undefined) throw new Error('The path is not absolute');
      await writeFile(join(this.#root, 'known_hosts'), path === undefined ? '' : await readFile(path));
    } catch {
      throw new GitSourceError('host_key');
    }
  }
}

function parseUrl(text: string, place?: string): GitUrl {
  try {
    return parseGitUrl(text);
  } catch (error) {
    // The parser explains the form and never repeats the text.
    throw new GitSourceError('invalid', place, error instanceof Error ? error.message : undefined);
  }
}
