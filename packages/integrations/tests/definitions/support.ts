import { execFileSync } from 'node:child_process';
import type { TestContext } from 'node:test';

import type { Definitions, ProposalRecord, RegisteredSource } from '@sacty/application/ports';
import { createProjectEditing } from '@sacty/application/project-editing';
import type { ProjectEditing } from '@sacty/application/service';
import { createGitRules } from '@sacty/config/git-rules';
import type { Config, GitAccess } from '@sacty/contracts/config';
import type { Creator } from '@sacty/contracts/task';

import type { GitHubApi } from '../../src/contextgit.js';
import { fields, items } from '../../src/contextgit/api.js';
import type { Fields } from '../../src/contextgit/api.js';
import { createDefinitions } from '../../src/definitions.js';
import { git, serve } from '../gitsource/support.js';
import type { Server } from '../gitsource/support.js';

export type Texts = Readonly<Record<string, string | Uint8Array>>;

export const repository = 'example/stock-context';
export const url = `git@github.com:${repository}.git`;
export const person: Creator = { id: 'synthetic-person', name: '合成の依頼者', source: 'oidc' };

interface Pull {
  number: number;
  state: 'open' | 'closed';
  merged_at: string | null;
  draft: unknown;
  title: string;
  body: string;
  target: string;
  branch: string;
  sha: string;
}

/**
 * GitHub for one repository that really exists on this host. Git and the API
 * answer from the same objects, so that they agree like those of GitHub.
 */
export class HostedRepository {
  readonly dir: string;
  /** What the API calls the repository, which differs after it was renamed. */
  fullName = repository;
  /** No call of the API succeeds. */
  down = false;
  /** The latest one first. */
  readonly pulls: Pull[] = [];
  /** The reply to these writes gets lost after they took effect. */
  readonly lost = new Set<string>();
  readonly calls: string[] = [];
  readonly writes: string[] = [];

  constructor(dir: string) {
    this.dir = dir;
  }

  readonly api: GitHubApi = async (path, signal, payload) => {
    signal?.throwIfAborted();
    this.calls.push(path);
    if (this.down) throw new Error('connection refused');
    const name = path.replace(`repos/${repository}`, '').replace(/^\/(?:git\/)?/, '');
    if (payload === undefined) return this.#read(name);
    const reply = this.#write(name, fields(payload));
    this.writes.push(name);
    if (this.lost.has(name)) throw new Error('connection reset');
    return reply;
  };

  head(branch = 'main'): string {
    return git(this.dir, ['rev-parse', '--verify', `refs/heads/${branch}`]);
  }

  /** Adds a commit with exactly these files to a branch, or replaces the branch by one on top of the parent. */
  commit(files: Texts, title: string, branch = 'main', parent = this.#find(branch)): string {
    const rows = Object.entries(files).map(([path, text]) => `100644 ${this.#store(text)}\t${path}\0`);
    git(this.dir, ['read-tree', '--empty']);
    const parents = parent === undefined ? [] : [parent];
    const commit = this.#commit(this.#index(rows), parents, title);
    git(this.dir, ['update-ref', `refs/heads/${branch}`, commit]);
    return commit;
  }

  /** The files at the root of a commit or a branch. */
  files(version: string): Record<string, string> {
    return Object.fromEntries(
      this.#tree(version).map(({ path, sha }) => [path, this.#content(sha).toString()]),
    );
  }

  /** A person merges the latest pull request with a merge commit and deletes its branch. */
  merge(): void {
    const [pull] = this.pulls;
    this.#merge('main', pull.branch, `Merge pull request #${pull.number}`);
    this.close();
    pull.merged_at = '2026-01-01T00:00:00Z';
  }

  /** A person brings the latest pull request up to date, as the button on its page does. */
  update(): void {
    const { branch } = this.pulls[0];
    this.#merge(branch, 'main', `Merge branch 'main' into ${branch}`);
  }

  /** A person closes the latest pull request and deletes its branch. */
  close(): void {
    const [pull] = this.pulls;
    pull.sha = this.head(pull.branch);
    pull.state = 'closed';
    git(this.dir, ['update-ref', '-d', `refs/heads/${pull.branch}`]);
  }

  #merge(into: string, from: string, title: string): void {
    const parents = [this.head(into), this.head(from)];
    const tree = git(this.dir, ['merge-tree', '--write-tree', ...parents]);
    git(this.dir, ['update-ref', `refs/heads/${into}`, this.#commit(tree, parents, title)]);
  }

  #find(branch: string): string | undefined {
    return this.#refs(`refs/heads/${branch}`).find(({ ref }) => ref === `refs/heads/${branch}`)?.sha;
  }

  #refs(start: string): { ref: string; sha: string }[] {
    const rows = git(this.dir, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/']);
    return rows
      .split('\n')
      .map((row) => row.split(' '))
      .map(([ref, sha]) => ({ ref, sha }))
      .filter(({ ref }) => ref.startsWith(start));
  }

  #store(text: string | Uint8Array): string {
    return git(this.dir, ['hash-object', '-w', '--stdin'], text);
  }

  /** Changes the index and returns its tree. */
  #index(rows: readonly string[]): string {
    git(this.dir, ['update-index', '-z', '--index-info'], rows.join(''));
    return git(this.dir, ['write-tree']);
  }

  #commit(tree: string, parents: readonly string[], message: string): string {
    return git(this.dir, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message]);
  }

  /** The helper for Git leaves out the last line break, which belongs to the content here. */
  #content(oid: string): Buffer {
    return execFileSync('git', ['cat-file', 'blob', oid], { cwd: this.dir });
  }

  #tree(version: string) {
    const rows = git(this.dir, ['ls-tree', '-l', version]).split('\n');
    return rows
      .filter((row) => row !== '')
      .map((row) => {
        const [details, path] = row.split('\t');
        const [mode, type, sha, size] = details.split(/ +/);
        return type === 'blob' ? { path, mode, type, sha, size: Number(size) } : { path, mode, type, sha };
      });
  }

  #read(name: string): unknown {
    const [path, query = ''] = name.split('?');
    const [kind, ...rest] = path.split('/');
    const key = decodeURIComponent(rest.join('/'));
    switch (kind) {
      case '': {
        const branch = git(this.dir, ['symbolic-ref', '--short', 'HEAD']);
        return { full_name: this.fullName, default_branch: branch };
      }
      case 'ref':
        return { ref: `refs/${key}`, object: { type: 'commit', sha: this.head(key.replace('heads/', '')) } };
      case 'matching-refs':
        return this.#refs(`refs/${key}`).map(({ ref, sha }) => ({ ref, object: { type: 'commit', sha } }));
      case 'commits': {
        const [tree, parents = ''] = git(this.dir, ['log', '-1', '--format=%T%n%P', key]).split('\n');
        const message = git(this.dir, ['log', '-1', '--format=%B', key]);
        const list = parents.split(' ').filter((sha) => sha !== '');
        return { sha: key, tree: { sha: tree }, parents: list.map((sha) => ({ sha })), message };
      }
      case 'trees':
        // Only one level is listed here, which must not pass for a complete recursive answer.
        if (query !== '') throw new Error(`unexpected ${name}`);
        return { sha: key, truncated: false, tree: this.#tree(key) };
      case 'blobs':
        return { sha: key, encoding: 'base64', content: this.#content(key).toString('base64') };
      case 'pulls':
        return this.#list(new URLSearchParams(query));
      default:
        throw new Error(`unexpected ${name}`);
    }
  }

  #list(query: URLSearchParams): unknown[] {
    const repo = { full_name: this.fullName };
    const [head, base] = [query.get('head'), query.get('base')];
    return this.pulls
      .filter(({ branch, target }) => {
        return (head === null || head === `example:${branch}`) && (base === null || base === target);
      })
      .map(({ branch, number, sha, state, target, ...pull }) => ({
        ...pull,
        number,
        state,
        html_url: `https://github.com/${this.fullName}/pull/${number}`,
        base: { ref: target, repo },
        // An open pull request follows its branch.
        head: { ref: branch, sha: state === 'open' ? this.head(branch) : sha, repo },
      }));
  }

  #write(name: string, payload: Fields): unknown {
    switch (name) {
      case 'trees': {
        git(this.dir, ['read-tree', String(payload.base_tree)]);
        const rows = items(payload.tree).map(({ content, mode, path, sha }) =>
          sha === null
            ? `0 ${'0'.repeat(40)}\t${String(path)}\0`
            : `${String(mode)} ${this.#store(String(content))}\t${String(path)}\0`,
        );
        return { sha: this.#index(rows) };
      }
      case 'commits':
        return {
          sha: this.#commit(String(payload.tree), payload.parents as string[], String(payload.message)),
        };
      case 'refs':
        // The zeros make Git refuse a branch that is there already.
        git(this.dir, ['update-ref', String(payload.ref), String(payload.sha), '0'.repeat(40)]);
        return {};
      case 'pulls': {
        const { base, body, draft, head, title } = payload;
        const branch = String(head);
        if (this.pulls.some((pull) => pull.state === 'open' && pull.branch === branch)) throw new Error('422');
        this.pulls.unshift({
          number: 7 + this.pulls.length,
          state: 'open',
          merged_at: null,
          draft,
          title: String(title),
          body: String(body),
          target: String(base),
          branch,
          sha: this.head(branch),
        });
        return {};
      }
      default:
        throw new Error(`unexpected ${name}`);
    }
  }
}

function settings(access: GitAccess): Config {
  return {
    version: 1,
    defaults: {
      context: 'default',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 1,
    },
    projects: {},
    registrations: { stock: url },
    environments: { nodejs: { image: 'node', selectable_checks: [['node', '--test']] } },
    providers: {},
    agents: {},
    git_access: access,
  };
}

export interface World {
  server: Server;
  github: HostedRepository;
  /** The adapter alone, and what the application makes of it. */
  definitions: Definitions;
  service: ProjectEditing;
  source: RegisteredSource;
  records: ProposalRecord[];
}

/** One registered repository. Unless a test says otherwise, changes of its definition may be proposed. */
export async function createWorld(t: TestContext, access: GitAccess = { proposals: [url] }): Promise<World> {
  const server = await serve(t);
  const github = new HostedRepository(await server.create(`${repository}.git`));
  const config = settings(access);
  const secrets = (): Promise<string> => Promise.reject(new Error('No secret is needed'));
  const definitions = createDefinitions({ shared: false, secrets }, github.api);
  const records: ProposalRecord[] = [];
  const service = createProjectEditing({
    definitions,
    now: () => 1000,
    proposalRecords: {
      keep: async (record) => {
        const { by, reference } = record;
        if (records.some((known) => known.reference === reference && known.by.id === by.id)) return;
        records.push(record);
      },
      find: async (references) => records.filter(({ reference }) => references.includes(reference)),
    },
    settings: async () => ({ config, git: createGitRules(access, false), revision: 0 }),
  });
  return { server, github, definitions, service, source: { config, name: 'stock', url }, records };
}
