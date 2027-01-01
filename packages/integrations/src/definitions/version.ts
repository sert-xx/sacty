import type { PreparedChange, ProjectReading, ProjectRefusal } from '@sacty/application/ports';
import { definitionDigest, readDefinition } from '@sacty/config/definition';
import type { DefinitionContents } from '@sacty/config/definition';
import { parseGitUrl } from '@sacty/config/git-url';
import { validBranch } from '@sacty/config/load/location';
import { digest } from '@sacty/contracts/digest';
import { definitionFiles } from '@sacty/contracts/project';
import type { DefinitionVersion } from '@sacty/contracts/project';
import type { DefinitionCommit } from '@sacty/contracts/project-edit';
import { judgeChange } from '@sacty/domain/project/impact';

import { GitSourceError } from '../gitsource.js';
import { faultOf } from '../projects/fault.js';
import { readGuidance } from '../projects/guidance.js';
import { commitOf, readFiles } from '../projects/open.js';
import type { RegisteredProject } from '../projects/open.js';
import { judgeTargets } from '../projects/target.js';

// What Git itself says about a definition, also about one with an error.

const paths = Object.values(definitionFiles);
const maxTitle = 200;

export interface CurrentVersion {
  version: DefinitionVersion;
  /** The default branch, without `refs/heads/`. */
  branch: string;
  contents: DefinitionContents;
  fault?: never;
}

export async function readCurrent({ policy, source }: RegisteredProject): Promise<CurrentVersion> {
  const { registered: url } = policy;
  const { origin } = source;
  const branch = (origin.kind === 'remote' ? origin.ref : undefined)?.replace(/^refs\/heads\//, '') ?? '';
  if (!validBranch(branch)) {
    const advice = '既定ブランチを使えません。この Git の管理者が、既定ブランチの設定を確認してください';
    throw new GitSourceError('version', url, advice);
  }
  const contents = await readFiles(source);
  return {
    version: { url, commit: commitOf(source), digest: definitionDigest(contents) },
    branch,
    contents,
  };
}

export interface VersionHistory {
  history: DefinitionCommit[];
  /** Every commit that the default branch itself consists of, as far back as was searched. */
  line: ReadonlySet<string>;
}

export async function readHistory({ source, sources }: RegisteredProject): Promise<VersionHistory> {
  const changes = await sources.history(source, paths);
  const history = changes.map(({ at, commit, title }) => ({ commit, at, title: oneLine(title) }));
  return { history, line: new Set(await sources.line(source)) };
}

/**
 * The files of a version from the history. Others are refused, because a server
 * also has the commits of forks and of branches that were never in force.
 */
export async function readEarlier(
  { policy, source, sources }: RegisteredProject,
  commit: string,
): Promise<DefinitionContents | ProjectRefusal> {
  const changes = await sources.history(source, paths);
  if (!changes.some((change) => change.commit === commit)) {
    const message =
      '復元する版が、設定の履歴にありません。設定を読み直し、履歴に表示された版から選んでください';
    return { fault: { code: 'invalid', message } };
  }
  try {
    return await readFiles(await sources.open({ repository: policy.registered, commit }));
  } catch (error) {
    return { fault: faultOf(error, `復元する版 ${commit.slice(0, 12)} `) };
  }
}

/** The effects of a change of these files alone, at the commit where they are now. */
export async function judge(
  project: RegisteredProject,
  before: DefinitionContents,
  after: DefinitionContents,
): Promise<Pick<PreparedChange, 'impacts' | 'refusal'>> {
  const old = await readOutlook(project, before);
  const next = await readOutlook(project, after, old.fault === undefined ? old : undefined);
  const sameRepository = (a: string, b: string): boolean => parseGitUrl(a).key === parseGitUrl(b).key;
  return judgeChange(old, next, { config: project.config, sameRepository });
}

/**
 * What the preview of the project would show for these files. Guidance from the
 * same place as before is not read again, or a short interruption would look like
 * an effect of the change.
 */
async function readOutlook(
  project: RegisteredProject,
  contents: DefinitionContents,
  known?: ProjectReading,
): Promise<ProjectReading | ProjectRefusal> {
  const { name, policy, source } = project;
  const reading = readDefinition(name, contents);
  if (reading.fault !== undefined) return { fault: reading.fault };
  const { definition, warnings } = reading;
  const opened = { ...project, definition };
  const unmoved =
    known !== undefined && digest(known.definition.definition.context) === digest(definition.context);
  return {
    definition: { url: policy.registered, commit: commitOf(source), digest: reading.digest, definition },
    warnings,
    ...judgeTargets(opened),
    guidance: unmoved ? known.guidance : await readGuidance(opened),
  };
}

/** Anybody who can write to the repository chooses the title, and a terminal shows it too. */
function oneLine(title: string): string {
  const text = title.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return [...text].slice(0, maxTitle).join('');
}
