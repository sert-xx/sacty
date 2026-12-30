import { checkIssue } from './fields.js';

/** Where an issue is. This tells nothing about who wrote it or who hands it in. */
export interface IssueLocation {
  /** The repository as owner/name, as written. GitHub ignores the case. */
  github: string;
  number: number;
}

const urlPattern =
  /^https:\/\/github\.com\/(?!.*\.\.)([A-Za-z0-9][A-Za-z0-9_.-]*\/(?!\.\/)[A-Za-z0-9_.-]+)\/issues\/([1-9][0-9]{0,9})$/;

/**
 * Reads the address of an issue on GitHub. Anything after the number could mean
 * a single comment, so it is refused instead of dropped. The error does not
 * repeat the text, which can hold a token.
 */
export function parseIssueUrl(url: string): IssueLocation {
  const [, github, digits] = urlPattern.exec(url) ?? [];
  if (github === undefined || digits === undefined) {
    throw new Error(
      'Issue の URL は https://github.com/所有者/リポジトリ/issues/番号 の形で指定してください。番号より後ろの ? や # は含めません',
    );
  }
  const number = Number(digits);
  checkIssue(number);
  return { github, number };
}
