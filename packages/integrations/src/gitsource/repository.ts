import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { GitUrl } from '@sacty/config/git-url';

import { connectionFailure, offlineEnvironment, runGit } from './client.js';
import { GitSourceError } from './error.js';
import { once } from './source.js';
import type { GitChange } from './source.js';

export interface Version {
  commit: string;
  /** The full name. Absent if the default of the repository is not a branch. */
  ref?: string;
}

export interface OfflineOptions {
  input?: string;
  maxBytes?: number;
  /** Named if the command fails. */
  place?: string;
}

/** Answers from the objects on this host. Only `prepare` and `prefetch` may connect. */
export interface Repository {
  /** Makes the tree of a commit available. */
  prepare(commit: string): Promise<void>;
  /** Makes the content of files available. */
  prefetch(oids: readonly string[]): Promise<void>;
  offline(args: readonly string[], options?: OfflineOptions): Promise<Buffer>;
}

interface ConnectOptions {
  input?: string;
  timeoutMs?: number;
}

interface Access {
  env: NodeJS.ProcessEnv;
  /** The environment has no login on purpose, which changes what a person can do about a refusal. */
  anonymous: boolean;
}

const anonymousRefusal =
  '認証なしでは読めません。使うには、運用者が運用設定の git_access.repositories に、登録した URL とこの URL を書いてください';

/** Enough for a list of references over a slow line. */
const contactTimeoutMs = 2 * 60_000;

/** More than a person looks through to find an earlier version. */
const maxChanges = 30;

/** Every transfer leaves out content that is not requested by its own object ID. */
const fetchArgs = [
  'fetch',
  '--quiet',
  '--no-tags',
  '--no-recurse-submodules',
  '--no-write-fetch-head',
  '--filter=blob:none',
];

const commitPattern = /^[0-9a-f]{40}$/;
const longPattern = /^[0-9a-f]{64}$/;
const namePattern = /^(?!-)[^\p{Cc}\s~^:?*[\\]+$/u;
const unsafeName = /\.\.|\/\/|@\{|^[./]|\/\.|[./]$|\.lock(?:\/|$)/;

/** The full names that a reference can have. The first one that exists is used. */
function candidates(ref: string): string[] {
  const full = /^refs\/(?:heads|tags)\/./.test(ref);
  if (!namePattern.test(ref) || unsafeName.test(ref) || (!full && ref.startsWith('refs/'))) {
    throw new GitSourceError('invalid', undefined, 'ブランチまたはタグの名前を確認してください');
  }
  return full ? [ref] : [`refs/heads/${ref}`, `refs/tags/${ref}`];
}

export function checkCommit(commit: string): void {
  if (commitPattern.test(commit)) return;
  if (longPattern.test(commit)) throw new GitSourceError('unsupported');
  throw new GitSourceError('version');
}

async function runOffline(
  dir: string,
  args: readonly string[],
  signal: AbortSignal,
  { place, ...options }: OfflineOptions = {},
): Promise<{ output: Buffer; code: number }> {
  const command = { cwd: dir, env: offlineEnvironment(), signal, place, ...options };
  const { stdout, code } = await runGit(args, command);
  return { output: stdout, code };
}

async function readOffline(
  dir: string,
  args: readonly string[],
  signal: AbortSignal,
  options?: OfflineOptions,
): Promise<Buffer> {
  const { output, code } = await runOffline(dir, args, signal, options);
  if (code !== 0) throw new GitSourceError('unreadable', options?.place);
  return output;
}

/** A name must not stand for a tree or a file, which would have no version. */
async function checkIsCommit(dir: string, commit: string, signal: AbortSignal, place?: string): Promise<void> {
  const { output, code } = await runOffline(dir, ['cat-file', '-t', commit], signal);
  if (code !== 0 || output.toString().trim() !== 'commit') throw new GitSourceError('version', place);
}

/** An empty local repository that gets single commits and files of a remote one. */
export class RemoteRepository implements Repository {
  readonly #dir: string;
  readonly #url: string;
  readonly #access: Access;
  readonly #signal: AbortSignal;
  readonly #versions = new Map<string, Promise<Version>>();
  readonly #named = new Map<string, string>();
  readonly #commits = new Map<string, Promise<void>>();
  readonly #fetched = new Set<string>();
  #last: Promise<unknown> = Promise.resolve();

  private constructor(dir: string, url: string, access: Access, signal: AbortSignal) {
    this.#dir = dir;
    this.#url = url;
    this.#access = access;
    this.#signal = signal;
  }

  /** The directory must be empty. Nothing connects yet. */
  static async create(
    dir: string,
    { url }: GitUrl,
    access: Access,
    signal: AbortSignal,
  ): Promise<RemoteRepository> {
    await readOffline(dir, ['init', '--quiet', '--bare', '--template=', '--initial-branch=main'], signal);
    // Only a named remote can leave out the content of files.
    await readOffline(dir, ['remote', 'add', 'origin', url], signal);
    return new RemoteRepository(dir, url, access, signal);
  }

  /** The default branch if no reference is given. Every name keeps its first commit. */
  resolve(ref?: string): Promise<Version> {
    // An empty reference is an error, not the default branch.
    return once(this.#versions, ref === undefined ? 'default' : `ref ${ref}`, () => this.#resolve(ref));
  }

  async #resolve(ref: string | undefined): Promise<Version> {
    const names = ref === undefined ? ['HEAD'] : candidates(ref);
    // An annotated tag is listed a second time with the commit it points to.
    const patterns = names.flatMap((name) => (name === 'HEAD' ? [name] : [name, `${name}^{}`]));
    const output = await this.#connect(['ls-remote', '--symref', 'origin', ...patterns], {
      timeoutMs: contactTimeoutMs,
    });
    const found = new Map<string, string>();
    let branch: string | undefined;
    for (const line of output.toString().split('\n')) {
      const [value = '', name = ''] = line.split('\t');
      if (!value.startsWith('ref: ')) found.set(name, value);
      else if (name === 'HEAD') branch = value.slice('ref: '.length);
    }

    const name = names.find((candidate) => found.has(candidate));
    const oid = name === undefined ? undefined : (found.get(`${name}^{}`) ?? found.get(name));
    if (oid === undefined) throw new GitSourceError('version', this.#place(ref));
    checkCommit(oid);
    const full = name === 'HEAD' ? branch : name;
    if (full === undefined) return { commit: oid };
    // The default branch and its name have to agree, even if it moves meanwhile.
    const commit = this.#named.get(full) ?? oid;
    this.#named.set(full, commit);
    return { commit, ref: full };
  }

  prepare(commit: string): Promise<void> {
    return once(this.#commits, commit, async () => {
      checkCommit(commit);
      await this.#connect([...fetchArgs, '--depth=1', 'origin', commit]);
      await checkIsCommit(this.#dir, commit, this.#signal, this.#url);
    });
  }

  async prefetch(oids: readonly string[]): Promise<void> {
    const missing = oids.filter((oid) => !this.#fetched.has(oid));
    if (missing.length === 0) return;
    const input = missing.map((oid) => `${oid}\n`).join('');
    await this.#connect([...fetchArgs, '--stdin', 'origin'], { input });
    for (const oid of missing) this.#fetched.add(oid);
  }

  /**
   * The versions of the branch itself that changed one of the paths, the latest
   * first. Only the names in that many commits are fetched, never any content.
   */
  async history(commit: string, paths: readonly string[], depth: number): Promise<GitChange[]> {
    checkCommit(commit);
    await this.#connect([...fetchArgs, `--depth=${depth}`, 'origin', commit]);
    const format = '--format=%H%x09%ct%x09%s';
    const args = ['log', '-z', '--first-parent', `--max-count=${maxChanges}`, format, commit, '--', ...paths];
    const output = await this.offline(args, { place: this.#url });
    // Where the transfer ends, a commit looks as if it had added every file. Git
    // lists those commits here, and has no such file if everything has arrived.
    const ends = new Set((await readFile(join(this.#dir, 'shallow'), 'utf8').catch(() => '')).split('\n'));
    const changes = output
      .toString()
      .split('\0')
      .filter((row) => row !== '')
      .map((row): GitChange => {
        const [oid = '', seconds = '', ...title] = row.split('\t');
        return { commit: oid, at: Number(seconds) * 1000, title: title.join('\t') };
      })
      .filter((change) => !ends.has(change.commit));
    // Their names are here already, so that opening one of them needs no transfer.
    for (const { commit: known } of changes) this.#commits.set(known, Promise.resolve());
    return changes;
  }

  /** Every commit of the branch itself that `history` has fetched, the latest first. */
  async line(commit: string): Promise<string[]> {
    checkCommit(commit);
    const output = await this.offline(['rev-list', '--first-parent', commit], { place: this.#url });
    return output.toString().trim().split('\n');
  }

  offline(args: readonly string[], options?: OfflineOptions): Promise<Buffer> {
    return readOffline(this.#dir, args, this.#signal, options);
  }

  #place(ref: string | undefined): string {
    return ref === undefined ? this.#url : `${this.#url}#${ref}`;
  }

  /** One at a time, because two transfers would compete for the locks of the repository. */
  #connect(args: readonly string[], options: ConnectOptions = {}): Promise<Buffer> {
    const { env, anonymous } = this.#access;
    const start = async (): Promise<Buffer> => {
      const command = { cwd: this.#dir, env, signal: this.#signal, place: this.#url, ...options };
      const { stdout, stderr, code } = await runGit(args, command);
      if (code === 0) return stdout;
      const reason = connectionFailure(stderr.toString());
      const detail = anonymous && reason === 'login' ? anonymousRefusal : undefined;
      throw new GitSourceError(reason, this.#url, detail);
    };
    const result = this.#last.then(start);
    this.#last = result.catch(() => undefined);
    return result;
  }
}

/** A repository on this host. It is only read, and only its committed content. */
export class LocalRepository implements Repository {
  readonly #dir: string;
  readonly #signal: AbortSignal;
  readonly #versions = new Map<string, Promise<Version>>();

  private constructor(dir: string, signal: AbortSignal) {
    this.#dir = dir;
    this.#signal = signal;
  }

  static async open(dir: string, signal: AbortSignal): Promise<LocalRepository> {
    const { output, code } = await runOffline(dir, ['rev-parse', '--show-prefix'], signal);
    // Git also accepts a directory inside a repository, but then it would read
    // the parents, which the operator may not have permitted.
    if (code !== 0 || output.toString().trim() !== '') throw new GitSourceError('repository');
    return new LocalRepository(dir, signal);
  }

  /** Every name keeps its first commit. */
  resolve(ref: string): Promise<Version> {
    return once(this.#versions, ref, async () => {
      for (const name of candidates(ref)) {
        const args = ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`];
        const { output, code } = await runOffline(this.#dir, args, this.#signal);
        if (code !== 0) continue;
        const commit = output.toString().trim();
        checkCommit(commit);
        return { commit, ref: name };
      }
      throw new GitSourceError('version', ref);
    });
  }

  async prepare(commit: string): Promise<void> {
    checkCommit(commit);
    await checkIsCommit(this.#dir, commit, this.#signal);
  }

  prefetch(): Promise<void> {
    return Promise.resolve();
  }

  offline(args: readonly string[], options?: OfflineOptions): Promise<Buffer> {
    return readOffline(this.#dir, args, this.#signal, options);
  }
}
