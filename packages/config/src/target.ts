import { configuredGithub } from '@sacty/contracts/github';
import { definitionFiles } from '@sacty/contracts/project';
import type {
  ProjectDefinition,
  ProjectFault,
  ProjectFaultCode,
  TargetDefinition,
} from '@sacty/contracts/project';
import type { NewInput, TaskMode } from '@sacty/contracts/task';
import { checkIssue } from '@sacty/domain/input/fields';
import { lookup } from '@sacty/domain/policy/shape';

import { parseGitUrl } from './git-url.js';

export interface TargetRequest extends Pick<NewInput, 'target' | 'issue' | 'issue_url'> {
  /** With the default applied. */
  mode: TaskMode;
}

export type TargetChoice =
  | {
      /** Absent if the work proceeds without code, so that no repository is fetched. */
      target?: string;
      /** The number, also if the request has the URL of the issue. */
      issue?: number;
      fault?: never;
    }
  | {
      fault: ProjectFault;
      /** The names to choose from. */
      candidates: string[];
      target?: never;
    };

interface IssueLink {
  /** The key of the repository. */
  key: string;
  number: number;
}

/** Whether the work is about code even if the request names none. */
const needsCode: Readonly<Record<TaskMode, boolean>> = {
  ask: false,
  research: false,
  epic: false,
  'research-epic': false,
  page: false,
  inspect: true,
  plan: true,
  quick: true,
  auto: true,
  prepare: true,
};

const issuePattern = /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/issues\/([1-9][0-9]*)$/;

/**
 * Selects the repository of a request. It never picks one of several. A target
 * with an error counts as well, since it could be the one that was meant.
 */
export function chooseTarget(
  definition: ProjectDefinition,
  request: TargetRequest,
  hosts: readonly string[] = [],
): TargetChoice {
  const { targets, faults = {} } = definition;
  const { issue, issue_url: url, mode, target } = request;
  const names = Object.keys(targets);
  const refuse = (code: ProjectFaultCode, message: string, candidates = names): TargetChoice => ({
    fault: { code, message },
    candidates,
  });

  if (url !== undefined && issue !== undefined) {
    return refuse('invalid', 'Issue は番号か URL のどちらか一方で指定してください');
  }
  const link = url === undefined ? undefined : readIssueUrl(url, hosts);
  if (url !== undefined && link === undefined) {
    return refuse(
      'invalid',
      'Issue の URL は https://github.com/所有者/リポジトリ/issues/番号 の形で指定してください。? や # から後ろは含めません',
    );
  }

  const accept = (name: string, { repository }: TargetDefinition): TargetChoice => {
    const { key } = parseGitUrl(repository);
    const github = configuredGithub(repository, hosts);
    if (link !== undefined && link.key !== key) {
      return refuse('invalid', `Issue は対象 ${name} とは別のリポジトリのものです。どちらかを直してください`);
    }
    if (issue !== undefined && github === undefined) {
      return refuse(
        'invalid',
        `対象 ${name} は github.com にないため、Issue を使えません。内容を本文に書いてください`,
      );
    }
    const number = link?.number ?? issue;
    return number === undefined ? { target: name } : { target: name, issue: number };
  };

  if (target !== undefined) {
    const fault = lookup(faults, target);
    if (fault !== undefined) return { fault, candidates: names };
    const chosen = lookup(targets, target);
    if (chosen !== undefined) return accept(target, chosen);
    return refuse('invalid', `指定した対象は ${definitionFiles.repositories} にありません。${listed(names)}`);
  }
  if (link === undefined && issue === undefined && !needsCode[mode]) return {};

  const broken = Object.entries(faults);
  const matching = Object.entries(targets).filter(
    ([, { repository }]) => link === undefined || parseGitUrl(repository).key === link.key,
  );
  const [first] = matching;
  const [fault] = broken;
  if (first === undefined && fault === undefined) {
    return names.length === 0
      ? refuse(
          'invalid',
          `このプロジェクトには作業対象がありません。プロジェクトの編集者が ${definitionFiles.project} と ${definitionFiles.repositories} に対象を定義してください。相談や調査は対象なしで依頼できます`,
        )
      : refuse('invalid', `Issue のリポジトリは対象にありません。${listed(names)}`);
  }
  if (first !== undefined && matching.length + broken.length === 1) return accept(...first);
  // The only target there is has an error, so its reason helps more than a choice.
  if (fault !== undefined && names.length + broken.length === 1) return { fault: fault[1], candidates: names };

  const options = first === undefined ? names : matching.map(([name]) => name);
  const repositories = new Set(Object.values(targets).map(({ repository }) => parseGitUrl(repository).key));
  const advice = issue !== undefined && repositories.size > 1 ? 'target か Issue の URL' : 'target';
  const errors = broken.map(([name]) => name).join('、');
  return refuse(
    'ambiguous',
    `対象を1件に決められません。${advice} を指定してください。${listed(options)}` +
      (errors === '' ? '' : `。定義に不備がある対象: ${errors}`),
    options,
  );
}

function listed(names: readonly string[]): string {
  return names.length === 0 ? '選べる対象はありません' : `選べる対象: ${names.join('、')}`;
}

function readIssueUrl(text: string, hosts: readonly string[]): IssueLink | undefined {
  const [, repository, digits] = issuePattern.exec(text) ?? [];
  if (repository === undefined || digits === undefined) return undefined;
  const number = Number(digits);
  try {
    checkIssue(number);
    if (!configuredGithub(repository, hosts)) return undefined;
    return { key: parseGitUrl(repository).key, number };
  } catch {
    return undefined;
  }
}
