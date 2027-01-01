import { PublicationError, type Publication } from '@sacty/contracts/backend';
import type { PullAddress, PullRevision } from '@sacty/contracts/reviews';
import { appendOnGitHub, type FileChanges } from '@sacty/system/github-append';
import { callApi, fields, items, repoRoute } from './gh.js';
import { GitHubError } from './error.js';
import type { Gh } from './gh.js';
import { holdsVersion, identify, requireUnreserved, type Release } from './publish.js';

type Read = (address: PullAddress, signal?: AbortSignal) => Promise<PullRevision>;
function prepare(release: Release): Publication {
  const { task, version } = release;
  const link = task.repair_pull;
  const target = identify(release);
  if (
    !link?.confirmed ||
    link.confirmed.digest !== task.candidate?.digest ||
    link.confirmed.head !== target.base ||
    link.head !== target.base ||
    link.github !== target.github ||
    link.branch !== target.branch ||
    link.fork ||
    !link.writable ||
    !link.open ||
    link.ref === link.branch ||
    target.previous ||
    task.pr_first ||
    task.published_url
  )
    throw new GitHubError('target');
  return {
    ...target,
    patch: version.patch,
    body: '',
    previous: { head: link.head, number: link.number, append: { ref: link.ref, comparison: link.base } },
  };
}
async function check(release: Release, read: Read, signal?: AbortSignal): Promise<PullRevision> {
  const link = release.task.repair_pull;
  if (!link) throw new GitHubError('target');
  const pr = await read(link, signal);
  if (!pr.open || pr.fork || pr.branch !== link.branch || pr.ref !== link.ref || pr.base !== link.base)
    throw new GitHubError('changed');
  return pr;
}

export async function findRepair(
  gh: Gh,
  release: Release,
  read: Read,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const publication = prepare(release);
  const link = release.task.repair_pull;
  if (!link) throw new GitHubError('target');
  const pr = await read(link, signal);
  if (pr.head === publication.base) return undefined;
  if (await holdsVersion(gh, publication, release.version, pr.head, signal)) return pr.head;
  // A subsequent push, merge or close must not turn a confirmed write into a second write.
  // The comparison is bounded by immutable object ids. Inspect only direct children.
  const github = publication.github;
  for (let page = 1; page <= 30; page++) {
    const route = repoRoute(
      github,
      '/compare/' + publication.base + '...' + pr.head + '?per_page=100&page=' + page,
    );
    const result = fields(await callApi(gh, route, signal));
    if (result.status !== 'ahead' || fields(result.merge_base_commit).sha !== publication.base)
      throw new GitHubError('unavailable');
    const commits = items(result.commits);
    for (const commit of commits) {
      const parents = items(commit.parents);
      if (
        parents.length === 1 &&
        parents[0].sha === publication.base &&
        typeof commit.sha === 'string' &&
        /^[a-f0-9]{40}$/.test(commit.sha) &&
        (await holdsVersion(gh, publication, release.version, commit.sha, signal))
      )
        return commit.sha;
    }
    if (commits.length < 100) throw new GitHubError('changed');
  }
  throw new GitHubError('unavailable');
}
/** Control may write only for a local checkout. Remote sources always use the publisher. */
export async function appendRepair(
  gh: Gh,
  release: Release,
  read: Read,
  signal?: AbortSignal,
): Promise<string> {
  const publication = prepare(release);
  const { publisher, task, version } = release;
  if (!publisher && (task.remote_source || release.project.source === 'github'))
    throw new GitHubError('publisher');
  await requireUnreserved(gh, publication, release.reserved, signal);
  const pr = await check(release, read, signal);
  if (pr.head !== publication.base || !pr.writable) throw new GitHubError('changed');
  if (publisher) return publisher(publication, signal);
  if (/^(?:old mode|new mode|(?:new|deleted) file mode (?!100644))/m.test(version.patch))
    throw new PublicationError('unwritten');
  const changes: FileChanges = { additions: [], deletions: [] };
  for (const [path, file] of Object.entries(version.delta)) {
    if (file === null) changes.deletions.push({ path });
    else if (file.executable) throw new PublicationError('unwritten');
    else changes.additions.push({ path, contents: file.data });
  }
  return appendOnGitHub(
    async (args, input) => {
      try {
        return await gh(args, { input, signal });
      } catch (error) {
        if (error instanceof GitHubError && error.code === 'refused') throw new PublicationError('refused');
        throw error;
      }
    },
    publication,
    changes,
    () => signal?.throwIfAborted(),
  );
}
