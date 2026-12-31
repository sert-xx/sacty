import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Settings } from '@sacty/application/ports';
import type { Context, Project } from '@sacty/contracts/config';
import { sha256 } from '@sacty/contracts/digest';

import { ContextGitError } from '../../src/contextgit.js';
import type { ContextGitFailure, GitHubApi } from '../../src/contextgit.js';
import { fields } from '../../src/contextgit/api.js';
import type { Fields } from '../../src/contextgit/api.js';

export type Texts = Readonly<Record<string, string>>;

export function settings(
  contexts: Record<string, Context>,
  projects: Record<string, Project> = {},
  revision = 1,
): Settings {
  return {
    revision,
    config: {
      version: 1,
      defaults: {
        context: 'app',
        backend: 'local',
        agent: 'author',
        plan_agent: 'lead',
        review_agent: 'reviewer',
        timeout_seconds: 60,
        concurrency: 1,
        max_reworks: 1,
      },
      projects,
      contexts,
      providers: {},
      agents: {},
    },
  };
}

export function failsWith(code: ContextGitFailure): (error: unknown) => boolean {
  return (error) => error instanceof ContextGitError && error.code === code;
}

export function git(dir: string, args: readonly string[], input = ''): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid'];
  const output = execFileSync('git', [...identity, '-c', 'commit.gpgSign=false', ...args], {
    cwd: dir,
    input,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return output.toString().trim();
}

/** Creates a commit on main from the index, without files in a working tree. */
export async function repository(
  t: TestContext,
  files: Texts,
  bare = true,
): Promise<{ dir: string; head: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-contextgit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q', '--template=', '--initial-branch=main', ...(bare ? ['--bare'] : [])]);
  return { dir, head: commit(dir, files) };
}

export function commit(dir: string, files: Texts): string {
  const rows = Object.entries(files).map(
    ([path, text]) => `100644 ${git(dir, ['hash-object', '-w', '--stdin'], text)}\t${path}\0`,
  );
  git(dir, ['update-index', '-z', '--index-info'], rows.join(''));
  const tree = git(dir, ['write-tree']);
  const head = git(dir, ['commit-tree', tree, '-m', 'fixture']);
  git(dir, ['update-ref', 'refs/heads/main', head]);
  return head;
}

export const remote = 'example/rules';

function id(text: string): string {
  return sha256(text).slice(0, 40);
}

type Write = 'trees' | 'commits' | 'refs' | 'pulls' | 'graphql';

interface Pull {
  number: number;
  state: string;
  merged_at: string | null;
  draft: unknown;
  html_url: string;
  base: { ref: string; repo: { full_name: string } };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
}

/** Only the calls that the context needs, on one repository with the same files in every version. */
export class FakeGitHub {
  head = id('base');
  defaultBranch = 'main';
  /** The newest is the first. Like the branches, a test can change them as people do. */
  readonly pulls: Pull[] = [];
  readonly refs = new Map<string, string>();
  /** The reply to these writes gets lost after they took effect. */
  readonly lost = new Set<Write>();
  /** Reading the content of these files fails. */
  readonly unreadable = new Set<string>();
  readonly reads: string[] = [];
  readonly writes: { kind: Write; payload: Fields }[] = [];
  readonly #files: Texts;
  readonly #commits = new Map<string, Fields>();

  constructor(files: Texts) {
    this.#files = files;
  }

  readonly api: GitHubApi = async (path, signal, payload) => {
    signal?.throwIfAborted();
    const name = path === 'graphql' ? path : path.replace(`repos/${remote}/`, '').replace(/^git\//, '');
    return payload === undefined ? this.#read(name) : this.#write(name as Write, fields(payload));
  };

  written(kind: Write): Fields[] {
    return this.writes.filter((write) => write.kind === kind).map(({ payload }) => payload);
  }

  /** A person merges or closes the latest pull request and deletes its branch. */
  finish(merged: boolean): void {
    const [pull] = this.pulls;
    pull.state = 'closed';
    pull.merged_at = merged ? '2026-01-01T00:00:00Z' : null;
    this.refs.delete(`refs/heads/${pull.head.ref}`);
    if (merged) this.head = id('merged');
  }

  #read(name: string): unknown {
    this.reads.push(name);
    const [kind = '', ...rest] = name.split('/');
    const key = rest.join('/');
    switch (kind) {
      case 'ref': {
        if (key === 'tags/v1') return { ref: 'refs/tags/v1', object: { type: 'tag', sha: id('tag') } };
        const sha = key === 'heads/main' ? this.head : this.refs.get(`refs/${key}`);
        if (sha === undefined) throw new Error('404');
        return { ref: `refs/${key}`, object: { type: 'commit', sha } };
      }
      case 'matching-refs': {
        const prefix = `refs/${decodeURIComponent(key)}`;
        const branches = [['refs/heads/main', this.head], ...this.refs];
        const found = branches.filter(([ref]) => ref.startsWith(prefix));
        return found.map(([ref, sha]) => ({ ref, object: { type: 'commit', sha } }));
      }
      case 'repos':
        return { full_name: remote, default_branch: this.defaultBranch };
      case 'tags':
        return { object: { type: 'commit', sha: this.head } };
      case 'commits':
        return this.#commits.get(key) ?? { sha: key, tree: { sha: id('tree:') }, parents: [] };
      case 'trees':
        return this.#tree(key);
      case 'blobs':
        return this.#blob(key);
      default:
        if (!name.startsWith('pulls?state=all&')) throw new Error(`unexpected ${name}`);
        return this.#list(new URLSearchParams(name.slice('pulls?'.length)));
    }
  }

  #list(query: URLSearchParams): Pull[] {
    const owner = remote.split('/')[0];
    const wanted = (name: string, value: string): boolean => [null, value].includes(query.get(name));
    return this.pulls.filter(
      ({ head, base }) => wanted('head', `${owner}:${head.ref}`) && wanted('base', base.ref),
    );
  }

  #tree(key: string): unknown {
    const [sha, query] = key.split('?');
    const paths = Object.keys(this.#files);
    const directories = paths.flatMap((path) => {
      const parts = path.split('/').slice(0, -1);
      return parts.map((_, index) => `${parts.slice(0, index + 1).join('/')}/`);
    });
    const root = ['', ...directories].find((directory) => id(`tree:${directory}`) === sha);
    if (root === undefined) throw new Error('404');
    const recursive = query === 'recursive=1';
    const inside = (path: string): boolean =>
      path !== root && path.startsWith(root) && (recursive || !path.slice(root.length, -1).includes('/'));
    const tree = [
      ...[...new Set(directories)].filter(inside).map((path) => ({
        path: path.slice(root.length, -1),
        mode: '040000',
        type: 'tree',
        sha: id(`tree:${path}`),
      })),
      ...paths.filter(inside).map((path) => ({
        path: path.slice(root.length),
        mode: '100644',
        type: 'blob',
        sha: id(`blob:${path}`),
        size: Buffer.byteLength(this.#files[path]),
      })),
    ];
    return { sha, truncated: false, tree };
  }

  #blob(sha: string): unknown {
    const path = Object.keys(this.#files).find((name) => id(`blob:${name}`) === sha);
    if (path === undefined || this.unreadable.has(path)) throw new Error('404');
    // GitHub wraps the text after 60 characters.
    const content = Buffer.from(this.#files[path])
      .toString('base64')
      .replace(/(.{60})/g, '$1\n');
    return { sha, encoding: 'base64', content };
  }

  #write(kind: Write, payload: Fields): unknown {
    const reply = this.#apply(kind, payload);
    this.writes.push({ kind, payload });
    if (this.lost.has(kind)) throw new Error('connection reset');
    return reply;
  }

  #apply(kind: Write, payload: Fields): unknown {
    switch (kind) {
      case 'trees':
        return { sha: id(JSON.stringify(payload)) };
      case 'commits': {
        // Like the date of a real commit, the count makes every attempt different.
        const sha = id(`commit:${this.writes.length}`);
        const parents = (payload.parents as string[]).map((parent) => ({ sha: parent }));
        this.#commits.set(sha, { sha, tree: { sha: payload.tree }, parents, message: payload.message });
        return { sha };
      }
      case 'refs': {
        const ref = String(payload.ref);
        if (this.refs.has(ref)) throw new Error('422');
        this.refs.set(ref, String(payload.sha));
        return {};
      }
      case 'pulls': {
        const { head, base, draft } = payload;
        const sha = this.refs.get(`refs/heads/${String(head)}`);
        const open = this.pulls.some((pull) => pull.state === 'open' && pull.head.ref === head);
        if (sha === undefined || open) throw new Error('422');
        const number = 7 + this.pulls.length;
        const repo = { full_name: remote };
        this.pulls.unshift({
          number,
          state: 'open',
          merged_at: null,
          draft,
          html_url: `https://github.com/${remote}/pull/${number}`,
          base: { ref: String(base), repo },
          head: { ref: String(head), sha, repo },
        });
        return {};
      }
      case 'graphql': {
        const input = fields(fields(payload.variables).input);
        if (input.expectedHeadOid !== this.head) return { data: null, errors: [{ message: 'moved' }] };
        this.head = id('direct');
        return { data: { createCommitOnBranch: { commit: { oid: this.head } } } };
      }
    }
  }
}
