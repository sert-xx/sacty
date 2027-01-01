import { digest } from '@sacty/contracts/digest';
import type { Reply, Request, Result, Source, Status, Usage } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Files, Snapshot } from '@sacty/contracts/worktree';
import {
  fail,
  index,
  packDigest,
  validateManifest,
  validateRequest,
  validateSource,
  validId,
} from '@sacty/domain/job';
import { watchChildren } from '@sacty/system/process';
import { apply } from '@sacty/system/worktree/files';

import { deliverable, identify, obtain, type Run } from './server/attempt.js';
import { limited } from './server/limit.js';
import { listen, type ListenOptions, type Service } from './server/listener.js';
import { decodeToken, loginSealed } from './server/login.js';
import { decodeMessage } from './server/message.js';
import { isRecord } from './sources/query.js';
import { withStatus } from './usage.js';

/**
 * Where the base comes from. For `github` a login is lent as a file, for
 * `github-stdin` it arrives with the command that loads the source.
 */
export type Origin = 'local' | 'github' | 'github-stdin';

export function isOrigin(name: string): name is Origin {
  return name === 'local' || name === 'github' || name === 'github-stdin';
}

/** Fetches a commit. An empty token selects the login that was lent as a file. */
export type FetchSnapshot = (
  repo: string,
  commit: string,
  paths: string[],
  token: string,
  signal?: AbortSignal,
) => Promise<Snapshot>;

export interface RuntimeOptions {
  id: string;
  origin: Origin;
  run: Run;
  fetchSnapshot: FetchSnapshot;
  /** Whether everything that the attempts started has ended. */
  childrenEnded: () => Promise<boolean>;
  authDirectory?: string | undefined;
}

interface Base {
  files: Files;
  digest: string;
  /** The packed skills. They are no part of the project, so no attempt finds them among its files. */
  pack: Files | undefined;
  pack_digest: string | undefined;
}

interface Attempt {
  identity: string;
  passed: number;
  /** What the run returned. It stays private until it can be trusted. */
  outcome?: Result;
  /** A successful verification, which answers for all leftovers of its group. */
  held: boolean;
  /** Set once, and never changed afterwards. */
  result?: Result;
}

const loadMs = 60_000;
const invalid: Reply = { error: 'invalid' };
const conflict: Reply = { error: 'conflict' };

function residualProcess(usage?: Usage): Result {
  const message =
    '担当の終了後に子プロセスが残っています。常駐プロセスの起動を避け、実行環境を作り直してください。';
  const result = fail('residual_process', message);
  return usage === undefined ? result : { ...result, usage };
}

/** The controller never had these files, and needs them to describe the change. */
function withOriginals(result: Result, base: Files): Result {
  const paths = Object.keys(result.changes ?? {}).filter((path) => Object.hasOwn(base, path));
  if (paths.length === 0) return result;
  return { ...result, originals: Object.fromEntries(paths.map((path) => [path, base[path]])) };
}

function describe(id: string, attempt: Attempt | undefined): Status {
  if (attempt === undefined) return { id, phase: 'ready' };
  if (attempt.result !== undefined) return { id, phase: 'finished', result: attempt.result };
  return { id, phase: 'running', ...(attempt.passed > 0 && { passed_checks: attempt.passed }) };
}

/**
 * Keeps one immutable base and the packed skills in memory, and runs any number
 * of attempts on them, also at the same time. Each attempt gets its own overlay
 * and its own directories, but they share the processes of the environment. So
 * nothing new starts while a finished group is checked for leftovers, or after
 * one was found.
 */
export class Runtime implements Service {
  readonly #options: RuntimeOptions;
  readonly #signal: AbortSignal;
  readonly #attempts = new Map<string, Attempt>();
  readonly #running = new Set<Promise<void>>();
  #source: { key: string; reply: Promise<Reply> } | undefined;
  #base: Base | undefined;
  #check: Promise<void> | undefined;
  #contaminated = false;

  constructor(options: RuntimeOptions, signal: AbortSignal) {
    this.#options = options;
    this.#signal = signal;
  }

  async answer(message: Buffer): Promise<string> {
    let command: unknown;
    try {
      command = decodeMessage(message);
    } catch {
      return canonicalJson(invalid);
    }
    return canonicalJson(await this.exchange(command));
  }

  /** Every command can be repeated. A repetition never starts anything twice. */
  async exchange(command: unknown): Promise<Reply> {
    if (!isRecord(command)) return invalid;
    const { runtime, attempt, source, request, bootstrap, ...rest } = command;
    if (Object.keys(rest).length > 0 || runtime !== this.#options.id) return invalid;
    if (typeof attempt !== 'string' || !validId(attempt)) return invalid;
    if (source !== undefined) return request === undefined ? this.#load(source, bootstrap) : invalid;
    if (bootstrap !== undefined) return invalid;
    if (request !== undefined) return this.#submit(attempt, request);
    return { status: describe(attempt, this.#attempts.get(attempt)) };
  }

  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running);
  }

  /** The base is loaded once. Callers that arrive in the meantime wait for it. */
  async #load(source: unknown, bootstrap: unknown): Promise<Reply> {
    const { origin } = this.#options;
    const token = bootstrap === undefined ? '' : decodeToken(bootstrap);
    if (token === undefined || (token !== '' && origin !== 'github-stdin')) return invalid;
    try {
      validateSource(source, origin !== 'local');
    } catch {
      return invalid;
    }
    const key = digest(source);
    if (this.#source === undefined && origin === 'github-stdin' && token === '') {
      return { error: 'need_bootstrap' };
    }
    const load = (this.#source ??= { key, reply: this.#fetch(source, token) });
    if (load.key !== key) return conflict;
    const reply = await load.reply;
    // A failed load can be repeated, unless somebody else already does.
    if (reply.error !== undefined && this.#source === load) this.#source = undefined;
    return reply;
  }

  async #fetch(source: Source, token: string): Promise<Reply> {
    let snapshot: Snapshot;
    try {
      snapshot = source.together ? await this.#combined(source, token) : await this.#read(source, token);
    } catch {
      // The reason can quote the login.
      return { error: 'source' };
    }
    try {
      const { pack } = source;
      const manifest = index(snapshot, pack);
      validateManifest(manifest, source);
      const { files } = snapshot;
      this.#base = { files, digest: digest(manifest), pack, pack_digest: packDigest(manifest.pack) };
      return { manifest };
    } catch {
      return invalid;
    }
  }

  /** Same origin credential, one pinned commit per folder. No checkout goes back to Control. */
  async #combined(source: Source, token: string): Promise<Snapshot> {
    if (!source.together || !source.github) throw new Error('invalid');
    const { root, others } = source.together;
    const files: Files = {};
    const reserved_dirs: Record<string, true> = {};
    let excluded = 0;
    const first = { folder: root, github: source.github, commit: source.commit, paths: source.paths };
    for (const { folder, ...input } of [first, ...others]) {
      const part = await this.#read({ ...input, files: null }, token);
      if (part.commit !== input.commit) throw new Error('source');
      for (const [path, file] of Object.entries(part.files)) files[folder + '/' + path] = file;
      for (const path of Object.keys(part.reserved_dirs ?? {})) reserved_dirs[folder + '/' + path] = true;
      excluded += part.excluded;
    }
    return { commit: source.commit, files, reserved_dirs, excluded };
  }

  async #read({ commit, github = '', paths = [], files }: Source, token: string): Promise<Snapshot> {
    if (files !== null) return { commit, files, excluded: 0 };
    return limited(this.#signal, loadMs, (signal) =>
      this.#options.fetchSnapshot(github, commit, paths, token, signal),
    );
  }

  async #submit(id: string, request: unknown): Promise<Reply> {
    try {
      validateRequest(request);
    } catch {
      return invalid;
    }
    const { workspace, ...own } = request;
    if (request.id !== id || workspace === undefined) return invalid;
    const identity = identify(request);

    // Up to the start, nothing below may wait. Otherwise two connections could
    // start the same attempt, or one could start during the check.
    while (this.#check !== undefined) await this.#check;
    const base = this.#base;
    if (base === undefined || base.digest !== workspace.digest) return conflict;
    // A stage without skills, such as a verification, names no pack.
    const { pack } = request.context;
    if (pack !== undefined && pack !== base.pack_digest) return conflict;
    const known = this.#attempts.get(id);
    if (known !== undefined) return known.identity === identity ? { status: describe(id, known) } : conflict;
    const { origin, authDirectory = '/auth' } = this.#options;
    if (origin === 'github' && !loginSealed(authDirectory)) return { error: 'credential' };

    let files: Files;
    try {
      files = apply(base.files, workspace.delta ?? {});
    } catch {
      return invalid;
    }
    const attempt: Attempt = { identity, passed: 0, held: false };
    this.#attempts.set(id, attempt);
    if (this.#contaminated) attempt.result = withStatus(request, residualProcess(), 'unstarted');
    else this.#start(attempt, { ...own, files }, base);
    return { status: describe(id, attempt) };
  }

  #start(attempt: Attempt, request: Request, base: Base): void {
    const running = this.#perform(attempt, request, base);
    this.#running.add(running);
    void running.then(() => this.#running.delete(running));
  }

  async #perform(attempt: Attempt, request: Request, base: Base): Promise<void> {
    const { origin, run } = this.#options;
    const reporting = request.progress === true;
    const onProgress = (passed: number): void => {
      if (attempt.outcome === undefined) attempt.passed = passed;
    };
    const pack = request.context.pack === undefined ? undefined : base.pack;
    const work = (): Promise<Result> => run(request, this.#signal, reporting ? onProgress : undefined, pack);
    const result = await obtain(request, work);
    const outcome = deliverable(origin === 'local' ? result : withOriginals(result, base.files));

    attempt.outcome = outcome;
    attempt.passed = 0;
    // An observer can already work while the last check runs. Its processes are
    // not the leftovers of the verification, so the group has to end first.
    attempt.held = reporting && outcome.problem === undefined && outcome.checks?.at(-1)?.exit === 0;
    const attempts = [...this.#attempts.values()];
    if (attempts.every((other) => other.outcome !== undefined || other.result !== undefined)) {
      this.#check = this.#publish(attempt);
      await this.#check;
      this.#check = undefined;
    } else if (!attempt.held) {
      attempt.result = outcome;
    }
  }

  /** Runs when nothing else does. Results that were already published stay. */
  async #publish(last: Attempt): Promise<void> {
    const waiting = [...this.#attempts.values()].filter(({ result }) => result === undefined);
    const clean = await this.#options.childrenEnded();
    if (!clean) {
      this.#contaminated = true;
      const held = waiting.filter((attempt) => attempt.held);
      for (const attempt of held.length > 0 ? held : [last]) {
        attempt.outcome = residualProcess(attempt.outcome?.usage);
      }
    }
    for (const attempt of waiting) attempt.result = attempt.outcome;
  }
}

/** Hosts the attempts of one task. Requires Linux to find leftover processes. */
export async function serveRuntime(
  options: Omit<RuntimeOptions, 'childrenEnded'>,
  listening: ListenOptions,
): Promise<void> {
  const { seconds } = listening;
  if (!validId(options.id) || !Number.isSafeInteger(seconds) || seconds < 5 || seconds > 86_400) {
    throw new Error('実行環境の指定が不正です');
  }
  // What runs before the first command belongs to the environment itself.
  const childrenEnded = await watchChildren();
  await listen(listening, (signal) => new Runtime({ ...options, childrenEnded }, signal));
}
