import { appendOnGitHub } from '@sacty/system/github-append';
import { stagedFiles } from './append.js';
import { githubSite } from '@sacty/contracts/github';
import { setTimeout as sleep } from 'node:timers/promises';

import { type PreviousPublication, type Publication, PublicationError } from '@sacty/contracts/backend';
import { parseJson } from '@sacty/contracts/json';
import { validCommit } from '@sacty/domain/job';

import { type Repository, withRepository } from './repository.js';

/** Whether this call may have written something that other people can see. */
interface Trace {
  visible: boolean;
}

// The status line of an answer that was requested with its headers. GitHub has
// not carried out such a request. A timeout (408) does not prove that.
const apiRefusal = /^HTTP\/[0-9.]+ 4(?!08)[0-9]{2} /;
// Git only reports this state if the server itself has rejected the branch.
const pushRefusal = /^!\t[^\t\n]*\t\[remote rejected\] /m;
// The server has denied the access before Git could send anything. A line that
// the server has written would begin with "remote:".
const accessRefusal = /^fatal: unable to access '[^'\n]*': The requested URL returned error: 403\b/m;

/** The controller looks for the draft under exactly this name. */
export function headBranch({ id, issue }: Pick<Publication, 'id' | 'issue'>): string {
  return `feat/issue-${issue}-sacty-${id.slice(0, 16)}`;
}

// How long to wait before each look at a pull request. GitHub shows a pushed commit there with a delay.
const confirmationDelays = [0, 500, 1000, 2000, 4000];

/**
 * Publishes a confirmed change as a draft and returns its commit. No file of the
 * repository is checked out or executed. It can be repeated after any failure:
 * an existing branch is compared and never moved. Once a pull request exists,
 * nothing is written, so a base that has moved on since then does not matter.
 *
 * With a previous publication, it instead adds one commit to exactly that draft.
 * See `updateDraft`.
 *
 * Only a PublicationError states what a failure proves. After any other error,
 * the branch, the draft or the added commit may exist.
 */
export async function publish(publication: Publication, token: string, signal?: AbortSignal): Promise<string> {
  const { github } = publication;
  const trace: Trace = { visible: false };
  try {
    return await withRepository({ github, token, signal }, (repository) => {
      return publishFrom(repository, publication, trace);
    });
  } catch (error) {
    if (trace.visible || error instanceof PublicationError) throw error;
    throw new PublicationError('unwritten', error instanceof Error ? error.message : undefined);
  }
}

async function publishFrom(repository: Repository, publication: Publication, trace: Trace): Promise<string> {
  await requireTarget(repository, publication);
  await repository.fetchCommit(publication.base);
  const tree = await applyPatch(repository, publication);
  const { previous } = publication;
  if (previous?.append) {
    const { ref } = previous.append;
    if ((await repository.git(['check-ref-format', '--branch', ref])).trim() !== ref)
      throw new PublicationError('unwritten');
    return appendOnGitHub(repository.gh, publication, await stagedFiles(repository, publication.base), () => {
      trace.visible = true;
    });
  }
  if (previous !== undefined) return updateDraft(repository, publication, previous, tree, trace);

  const name = headBranch(publication);
  const existing = await findBranch(repository, name);
  if (existing !== undefined) await requireSameChange(repository, publication, tree, existing);
  if (await hasPull(repository, publication)) {
    // The branch of a closed or merged draft can be gone. It is not created again.
    if (existing === undefined) throw new Error('作成済みの PR のブランチがありません');
    return existing;
  }

  await requireBase(repository, publication);
  const head = existing ?? (await writeBranch(repository, publication, tree, trace));
  await requireBase(repository, publication);
  if ((await findBranch(repository, name)) !== head) {
    throw new Error('公開用のブランチを確認できません');
  }
  await ensurePull(repository, publication, trace);
  return head;
}

/**
 * Adds a revision to the draft that an earlier call has published. The change
 * still starts from the base of the task, so a file that it no longer touches
 * returns to that base. The base may have moved on since then.
 *
 * It writes only while the branch and the open draft hold the previous commit. A
 * branch or a draft that is gone never appears again. If the revision is already
 * there, it is only confirmed, whatever people have done with the draft since.
 */
async function updateDraft(
  repository: Repository,
  publication: Publication,
  previous: PreviousPublication,
  tree: string,
  trace: Trace,
): Promise<string> {
  const { number } = previous;
  await repository.fetchCommit(previous.head);
  const pull = await readPull(repository, publication, number);
  const existing = await findBranch(repository, headBranch(publication));
  // A merge can remove the branch. The pull request keeps its last commit.
  const current = existing ?? pull.head;
  if (current !== previous.head) {
    await requireSameChange(repository, publication, tree, current);
    return confirmPull(repository, publication, number, current);
  }

  if (existing === undefined) throw new Error('更新する PR のブランチがありません');
  // A revision can also bring back exactly what is published.
  if ((await treeOf(repository, current)) === tree) {
    return confirmPull(repository, publication, number, current);
  }
  if (!pull.draft || pull.head !== current) throw new Error('更新する PR が公開時のドラフトではありません');
  const head = await writeBranch(repository, publication, tree, trace);
  return confirmPull(repository, publication, number, head);
}

async function requireTarget({ git, gh }: Repository, { github, branch }: Publication): Promise<void> {
  // Also rejects shorthands such as @{-1}, which would stand for another branch.
  const checked = await git(['check-ref-format', '--branch', branch]);
  if (checked.trim() !== branch) throw new Error('基準ブランチの名前が不正です');
  // A renamed or transferred repository answers with its new name.
  const name = await gh([
    'api',
    '--hostname',
    githubSite(github).host,
    `repos/${githubSite(github).name}`,
    '--jq',
    '.full_name',
  ]);
  if (name.trim().toLowerCase() !== githubSite(github).name.toLowerCase()) {
    throw new Error('公開先のリポジトリが設定と一致しません');
  }
}

/** Returns nothing if the branch does not exist. A failed request is an error. */
async function findBranch({ git }: Repository, name: string): Promise<string | undefined> {
  const ref = `refs/heads/${name}`;
  const listing = await git(['ls-remote', '--refs', 'origin', ref]);
  // The remote also lists longer names that end with this one.
  const row = listing.split('\n').find((line) => line.endsWith(`\t${ref}`));
  if (row === undefined) return undefined;
  const commit = row.slice(0, row.indexOf('\t'));
  if (!validCommit(commit)) throw new Error('ブランチの版を確認できません');
  return commit;
}

async function requireBase(repository: Repository, { branch, base }: Publication): Promise<void> {
  if ((await findBranch(repository, branch)) !== base) {
    throw new Error('基準ブランチが承認時の版から変わっています');
  }
}

async function applyPatch(repository: Repository, { base, patch }: Publication): Promise<string> {
  const { git } = repository;
  await git(['read-tree', base]);
  await git(['apply', '--cached', '--whitespace=nowarn', '-'], patch);
  // Unchanged files stay on the server. Looking for them would fetch them all.
  const tree = (await git(['write-tree', '--missing-ok'])).trim();
  if (tree === (await treeOf(repository, base))) throw new Error('公開する変更がありません');
  return tree;
}

/** The commit must have been fetched. */
async function treeOf({ git }: Repository, commit: string): Promise<string> {
  return (await git(['rev-parse', `${commit}^{tree}`])).trim();
}

/** The only parent of the published commit. */
function parentOf({ base, previous }: Publication): string {
  return previous?.head ?? base;
}

/**
 * Pushes one commit that has the tree. A new branch must not exist yet. A
 * previous one must still hold the previous commit, which is the parent, so
 * nothing on the branch can be lost.
 */
async function writeBranch(
  repository: Repository,
  publication: Publication,
  tree: string,
  trace: Trace,
): Promise<string> {
  const { message, previous } = publication;
  const commit = ['commit-tree', '-p', parentOf(publication), '-F', '-', tree];
  const head = (await repository.git(commit, `${message}\n`)).trim();
  const name = headBranch(publication);
  const ref = `refs/heads/${name}`;
  // Despite its name, the option only adds a condition here. An empty expectation
  // makes the push fail if the branch exists by now, any other one if it has moved
  // or is gone. Without it, the push would create a deleted branch again.
  const lease = `--force-with-lease=${ref}:${previous?.head ?? ''}`;
  const push = ['push', '--quiet', '--porcelain', lease, 'origin', `${head}:${ref}`];
  trace.visible = true;
  const { stdout, stderr, code } = await repository.attempt('git', push);
  if (code === 0) return head;
  const refused = pushRefusal.test(stdout.toString()) || accessRefusal.test(stderr.toString());
  // Another call may have written it in the meantime.
  if (refused && (await findBranch(repository, name)) === previous?.head) throw new PublicationError('refused');
  throw new Error('公開用のブランチに書き込めたか確認できません');
}

/** Accepts what an earlier call pushed before its response was lost. */
async function requireSameChange(
  { git, fetchCommit }: Repository,
  publication: Publication,
  tree: string,
  head: string,
): Promise<void> {
  await fetchCommit(head);
  const commit = await git(['cat-file', 'commit', head]);
  const text = commit.slice(commit.indexOf('\n\n') + 2);
  // The author directly after the parent rules out a merge.
  const sameChange = commit.startsWith(`tree ${tree}\nparent ${parentOf(publication)}\nauthor `);
  if (!sameChange || text.trim() !== publication.message.trim()) throw new PublicationError('collision');
}

interface Pull {
  /** The commit that GitHub shows for it, also after the branch is gone. */
  head: string;
  /** Nobody has closed it, merged it or marked it as ready. */
  draft: boolean;
}

const pullFields = [
  'number',
  'state',
  'isDraft',
  'baseRefName',
  'headRefName',
  'headRefOid',
  'isCrossRepository',
];

/** Rejects a pull request between any other branches than those of the publication. */
async function readPull({ gh }: Repository, publication: Publication, number: number): Promise<Pull> {
  const { github, branch } = publication;
  const view = ['pr', 'view', String(number), '--repo', github, '--json', pullFields.join(',')];
  const pull = parseJson(await gh(view));
  const mismatch = new Error('更新する PR が依頼の公開先と一致しません');
  if (!isOwnPull(pull, headBranch(publication))) throw mismatch;
  const { headRefOid: head } = pull;
  if (pull.number !== number || pull.baseRefName !== branch) throw mismatch;
  if (typeof head !== 'string' || !validCommit(head)) throw mismatch;
  return { head, draft: pull.state === 'OPEN' && pull.isDraft === true };
}

/** Waits until the pull request shows the commit. A pushed branch alone does not prove that it does. */
async function confirmPull(
  repository: Repository,
  publication: Publication,
  number: number,
  head: string,
): Promise<string> {
  for (const delay of confirmationDelays) {
    await sleep(delay);
    if ((await readPull(repository, publication, number)).head === head) return head;
  }
  throw new Error('PR に更新が反映されたか確認できません');
}

/** Counts a closed one as well. The controller checks the state of the draft with its own login. */
async function hasPull({ gh }: Repository, publication: Publication): Promise<boolean> {
  const name = headBranch(publication);
  const target = ['--repo', publication.github, '--head', name];
  const filter = ['--state', 'all', '--limit', '100', '--json', 'headRefName,isCrossRepository'];
  const pulls = parseJson(await gh(['pr', 'list', ...target, ...filter]));
  if (!Array.isArray(pulls)) throw new Error('既存の PR を確認できません');
  return pulls.some((pull) => isOwnPull(pull, name));
}

/** Never opens a second draft, not even if the first one was closed. */
async function ensurePull(repository: Repository, publication: Publication, trace: Trace): Promise<void> {
  // Another call may have finished in the meantime.
  if (await hasPull(repository, publication)) return;
  const { github, branch, title, body } = publication;
  const payload = { title, body, head: headBranch(publication), base: branch, draft: true };
  // Only with the headers can a refusal of GitHub be told from a lost answer.
  const post = ['--include', '--method', 'POST', '--input', '-'];
  const create = [
    'api',
    '--hostname',
    githubSite(github).host,
    `repos/${githubSite(github).name}/pulls`,
    ...post,
  ];
  trace.visible = true;
  const { stdout, code } = await repository.attempt('gh', create, JSON.stringify(payload));
  if (code === 0) return;
  if (!apiRefusal.test(stdout.toString())) throw new Error('PR を作成できたか確認できません');
  // GitHub also refuses a second one for the same branch.
  if (!(await hasPull(repository, publication))) throw new PublicationError('refused');
}

/** Anyone can use the same branch name in a fork. */
function isOwnPull(pull: unknown, name: string): pull is Record<string, unknown> {
  return (
    typeof pull === 'object' &&
    pull !== null &&
    'headRefName' in pull &&
    pull.headRefName === name &&
    'isCrossRepository' in pull &&
    pull.isCrossRepository === false
  );
}
