import { subscriptions } from './github/subscriptions.js';
import type { GitHubSubscription, Match } from '@sacty/contracts/automation';
import { reviewGateway } from './github/external.js';
import type { Issue, PullFeed, Task } from '@sacty/contracts/task';
import type { Entry } from '@sacty/contracts/worktree';

import { readFeed } from './github/feed.js';
import { callApi, systemGh } from './github/gh.js';
import type { Gh } from './github/gh.js';
import { inspectPull } from './github/inspect.js';
import type { PullRequest } from './github/inspect.js';
import { findPublished, publishDraft } from './github/publish.js';
import type { Release } from './github/publish.js';
import { listFiles, readFile, readIssue, resolveBranch } from './github/repository.js';

export { GitHubError } from './github/error.js';
export type { GitHubFailure } from './github/error.js';
export type { Gh, GhOptions } from './github/gh.js';
export type { PullRequest } from './github/inspect.js';
export { headBranch } from './github/publish.js';
export type { Release } from './github/publish.js';
export type { Ruling } from './github/text.js';

/** Every repository is given as owner/name and has to come from the settings. */
export interface GitHub {
  reviews: ReturnType<typeof reviewGateway>;
  feed: {
    list(github: string, rule: GitHubSubscription, since: number, signal?: AbortSignal): Promise<Match[]>;
  };
  /** Rejects if GitHub does not accept the login of this host, for example after it was revoked. */
  confirmLogin(signal?: AbortSignal): Promise<void>;
  /** Reads an open issue. Its author is not the person who made the request. */
  issue(repo: string, number: number, signal?: AbortSignal): Promise<Issue>;
  /** Returns the current commit of a branch. */
  resolve(repo: string, branch: string, signal?: AbortSignal): Promise<string>;
  /** Lists the readable files of a commit without fetching them. */
  inventory(
    repo: string,
    commit: string,
    paths: readonly string[] | undefined,
    signal?: AbortSignal,
  ): Promise<Entry[]>;
  manifestFile(repo: string, entry: Entry, signal?: AbortSignal): Promise<Buffer>;
  /**
   * Returns the address of the draft. Repeat it to reconcile an uncertain outcome.
   * With `pr_previous`, it adds the version to the draft in `published_url` instead.
   */
  publish(release: Release, signal?: AbortSignal): Promise<string>;
  /** Finds what an earlier `publish` with `pr_first` has left, without writing anything. */
  findPullRequest(release: Release, signal?: AbortSignal): Promise<string | undefined>;
  /** Reads whether a published pull request still has its version, and what has become of it. */
  inspectPullRequest(release: Release, url: string, signal?: AbortSignal): Promise<PullRequest>;
  /**
   * Reads the state, the checks and the posts of the pull request in `published_url`.
   * It needs the commit in `pr_head`, which an inspection confirms first. `pr_feed`
   * may hold the earlier look, so that only new and edited posts cost a request.
   *
   * `partial` means that posts are missing or that the permission of an author is
   * not known. The posts that are there still count. Checks that cannot be read are
   * only `unknown`. It rejects if GitHub gives no clear answer, never with an empty feed.
   */
  readPullFeed(task: Task, signal?: AbortSignal): Promise<PullFeed>;
}

export function createGitHub(gh: Gh = systemGh): GitHub {
  return {
    reviews: reviewGateway(gh),
    feed: { list: (repo, rule, since, signal) => subscriptions(gh, repo, rule, since, signal) },
    async confirmLogin(signal) {
      // Every kind of token may read this. It does not count against the limit.
      await callApi(gh, 'rate_limit', signal);
    },
    issue: (repo, number, signal) => readIssue(gh, repo, number, signal),
    resolve: (repo, branch, signal) => resolveBranch(gh, repo, branch, signal),
    inventory: (repo, commit, paths, signal) => listFiles(gh, repo, commit, paths, signal),
    manifestFile: (repo, entry, signal) => readFile(gh, repo, entry, signal),
    publish: (release, signal) => publishDraft(gh, release, signal),
    findPullRequest: (release, signal) => findPublished(gh, release, signal),
    inspectPullRequest: (release, url, signal) => inspectPull(gh, release, url, signal),
    readPullFeed: (task, signal) => readFeed(gh, task, signal),
  };
}
