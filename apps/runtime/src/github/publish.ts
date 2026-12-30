import { type Publication, PublicationError } from '@sacty/contracts/backend';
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

/**
 * Publishes an approved change as a draft and returns its commit. No file of the
 * repository is checked out or executed. It can be repeated after any failure:
 * an existing branch is compared and never moved. Once a pull request exists,
 * nothing is written, so a base that has moved on since then does not matter.
 *
 * Only a PublicationError states what a failure proves. After any other error,
 * the branch or the draft may exist.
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

  const name = headBranch(publication);
  const existing = await findBranch(repository, name);
  if (existing !== undefined) await requireSameChange(repository, publication, tree, existing);
  if (await hasPull(repository, publication)) {
    // The branch of a closed or merged draft can be gone. It is not created again.
    if (existing === undefined) throw new Error('作成済みの PR のブランチがありません');
    return existing;
  }

  await requireBase(repository, publication);
  const head = existing ?? (await createBranch(repository, publication, tree, trace));
  await requireBase(repository, publication);
  if ((await findBranch(repository, name)) !== head) {
    throw new Error('公開用のブランチを確認できません');
  }
  await ensurePull(repository, publication, trace);
  return head;
}

async function requireTarget({ git, gh }: Repository, { github, branch }: Publication): Promise<void> {
  // Also rejects shorthands such as @{-1}, which would stand for another branch.
  const checked = await git(['check-ref-format', '--branch', branch]);
  if (checked.trim() !== branch) throw new Error('基準ブランチの名前が不正です');
  // A renamed or transferred repository answers with its new name.
  const name = await gh(['api', '--hostname', 'github.com', `repos/${github}`, '--jq', '.full_name']);
  if (name.trim().toLowerCase() !== github.toLowerCase()) {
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

async function applyPatch({ git }: Repository, { base, patch }: Publication): Promise<string> {
  await git(['read-tree', base]);
  await git(['apply', '--cached', '--whitespace=nowarn', '-'], patch);
  // Unchanged files stay on the server. Looking for them would fetch them all.
  const tree = (await git(['write-tree', '--missing-ok'])).trim();
  const original = (await git(['rev-parse', `${base}^{tree}`])).trim();
  if (tree === original) throw new Error('公開する変更がありません');
  return tree;
}

async function createBranch(
  repository: Repository,
  publication: Publication,
  tree: string,
  trace: Trace,
): Promise<string> {
  const { base, message } = publication;
  const commit = ['commit-tree', '-p', base, '-F', '-', tree];
  const head = (await repository.git(commit, `${message}\n`)).trim();
  const name = headBranch(publication);
  const ref = `refs/heads/${name}`;
  // The empty expectation makes the push fail if the branch exists by now.
  const push = ['push', '--quiet', '--porcelain', `--force-with-lease=${ref}:`, 'origin', `${head}:${ref}`];
  trace.visible = true;
  const { stdout, stderr, code } = await repository.attempt('git', push);
  if (code === 0) return head;
  const refused = pushRefusal.test(stdout.toString()) || accessRefusal.test(stderr.toString());
  // Another call may have created it in the meantime.
  if (refused && (await findBranch(repository, name)) === undefined) throw new PublicationError('refused');
  throw new Error('公開用のブランチを作成できたか確認できません');
}

/** Accepts what an earlier call pushed before its response was lost. */
async function requireSameChange(
  { git, fetchCommit }: Repository,
  { base, message }: Publication,
  tree: string,
  head: string,
): Promise<void> {
  await fetchCommit(head);
  const commit = await git(['cat-file', 'commit', head]);
  const text = commit.slice(commit.indexOf('\n\n') + 2);
  // The author directly after the parent rules out a merge.
  const sameChange = commit.startsWith(`tree ${tree}\nparent ${base}\nauthor `);
  if (!sameChange || text.trim() !== message.trim()) throw new PublicationError('collision');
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
  const create = ['api', '--hostname', 'github.com', `repos/${github}/pulls`, ...post];
  trace.visible = true;
  const { stdout, code } = await repository.attempt('gh', create, JSON.stringify(payload));
  if (code === 0) return;
  if (!apiRefusal.test(stdout.toString())) throw new Error('PR を作成できたか確認できません');
  // GitHub also refuses a second one for the same branch.
  if (!(await hasPull(repository, publication))) throw new PublicationError('refused');
}

/** Anyone can use the same branch name in a fork. */
function isOwnPull(pull: unknown, name: string): boolean {
  return (
    typeof pull === 'object' &&
    pull !== null &&
    'headRefName' in pull &&
    pull.headRefName === name &&
    'isCrossRepository' in pull &&
    pull.isCrossRepository === false
  );
}
