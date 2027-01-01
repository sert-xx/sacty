import { type Publication, PublicationError } from '@sacty/contracts/backend';
import { githubSite } from '@sacty/contracts/github';
import { parseJson } from '@sacty/contracts/json';
import { validCommit } from '@sacty/domain/job';

export type FileChanges = { additions: { path: string; contents: string }[]; deletions: { path: string }[] };
type Cli = (args: readonly string[], input?: string) => Promise<string>;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('GitHub の応答を解釈できません');
  return value as Record<string, unknown>;
}
/** Only an explicit rejection of the mutation proves absence. A timeout or
 * partial result must keep the reconciliation path. Never expose the response. */
export function rejectedAppend(stdout: string): boolean {
  try {
    const { errors, data } = record(parseJson(stdout));
    if (data !== null && data !== undefined && record(data).createCommitOnBranch !== null) return false;
    if (!Array.isArray(errors) || !errors.length) return false;
    return errors.every((row) => {
      const { type, extensions } = record(row);
      const code = type ?? (extensions ? record(extensions).code : undefined);
      return (
        typeof code === 'string' &&
        [
          'FORBIDDEN',
          'INSUFFICIENT_SCOPES',
          'NOT_FOUND',
          'STALE_DATA',
          'UNPROCESSABLE',
          'undefinedField',
          'variableRequiresValidType',
        ].includes(code)
      );
    });
  } catch {
    return false;
  }
}
const mutation = 'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}';

/**
 * The target is read again inside the publisher. The mutation compares the old
 * head atomically. Never replace it with a plain update, even for an older server.
 */
export async function appendOnGitHub(
  gh: Cli,
  publication: Publication,
  fileChanges: FileChanges,
  beforeWrite: () => void,
): Promise<string> {
  const { github, base, branch, message, previous } = publication;
  const target = previous?.append;
  if (
    !target ||
    !previous ||
    previous.head !== base ||
    target.ref === branch ||
    (!fileChanges.additions.length && !fileChanges.deletions.length)
  )
    throw new PublicationError('unwritten');
  const { host, name, url } = githubSite(github);
  const args = ['api', '--hostname', host];
  const repo = record(parseJson(await gh([...args, 'repos/' + name])));
  const pr = record(parseJson(await gh([...args, 'repos/' + name + '/pulls/' + previous.number])));
  const into = record(pr.base),
    from = record(pr.head);
  if (
    typeof repo.id !== 'number' ||
    String(repo.html_url).toLowerCase() !== url.toLowerCase() ||
    repo.archived !== false ||
    record(repo.permissions).push !== true ||
    typeof repo.default_branch !== 'string' ||
    repo.default_branch === target.ref ||
    pr.state !== 'open' ||
    pr.merged !== false ||
    pr.number !== previous.number ||
    String(pr.html_url).toLowerCase() !== url.toLowerCase() + '/pull/' + previous.number ||
    into.ref !== branch ||
    into.sha !== target.comparison ||
    record(into.repo).id !== repo.id ||
    from.ref !== target.ref ||
    from.sha !== base ||
    record(from.repo).id !== repo.id ||
    target.ref.startsWith('refs/')
  )
    throw new PublicationError('collision');
  const [headline, ...body] = message.split('\n');
  const input = {
    branch: { repositoryNameWithOwner: name, branchName: target.ref },
    expectedHeadOid: base,
    message: { headline, body: body.join('\n').trim() },
    fileChanges,
  };
  const payload = JSON.stringify({ query: mutation, variables: { input } });
  beforeWrite();
  const raw = await gh([...args, 'graphql', '--method', 'POST', '--input', '-'], payload);
  if (rejectedAppend(raw)) throw new PublicationError('refused');
  const response = record(parseJson(raw));
  if (response.errors !== undefined) throw new Error('追記の結果を確認できません');
  const { oid } = record(record(record(response.data).createCommitOnBranch).commit);
  if (typeof oid !== 'string' || !validCommit(oid)) throw new Error('追記のコミットを確認できません');
  return oid;
}
