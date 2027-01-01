import { githubLink, validGithubId } from '@sacty/contracts/github';
import { checkIssue } from './fields.js';

/** Where an issue is. This tells nothing about who wrote it or who hands it in. */
export interface IssueLocation {
  /** The repository as owner/name, as written. GitHub ignores the case. */
  github: string;
  number: number;
}

/**
 * Reads the address of an issue on GitHub. Anything after the number could mean
 * a single comment, so it is refused instead of dropped. The error does not
 * repeat the text, which can hold a token.
 */
export function parseIssueUrl(url: string, hosts: readonly string[] | 'syntax' = []): IssueLocation {
  const link = githubLink(url, 'issues');
  if (!link || (hosts !== 'syntax' && !validGithubId(link.github, hosts))) {
    throw new Error(
      'Issue の URL は https://github.com/所有者/リポジトリ/issues/番号 の形で指定してください。番号より後ろの ? や # は含めません',
    );
  }
  const { github, number } = link;
  checkIssue(number);
  return { github, number };
}
