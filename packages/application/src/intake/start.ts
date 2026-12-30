import type { Config, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { ContextSnapshot } from '@sacty/contracts/task';
import type { Snapshot } from '@sacty/contracts/worktree';
import { lookup } from '@sacty/domain/policy/shape';
import { conflictingNeeds } from '@sacty/domain/project';

import { ApplicationError, callPort } from '../errors.js';
import type { Dependencies } from '../service.js';
import {
  type Choices,
  type Environments,
  findEnvironments,
  type Place,
  selectContext,
} from './environments.js';

/** The stated versions are those before the change, so they have to admit the new one first. */
const versionAdvice =
  '版を変える依頼なら、先に対象の定義に書かれた版の範囲を、今の版とこの環境の版の両方を認めるように直し、基準ブランチに反映してください。反映した後に、この環境を指定して新しく依頼できます';

/** The version and the rules that a task starts from. */
export interface Start {
  base: Snapshot;
  /** The name of the project itself if Git defines it, since its definition selects the rules. */
  context: string;
  rules: ContextSnapshot;
  /** Only for a project with environments. The first option is the default, so there is at least one. */
  environments?: Environments;
}

/**
 * Reads the version to work on and the rules at that same version. Without a
 * repository, `material` identifies what the task is based on instead. The
 * rules of a registered project have already been read with its definition.
 */
export async function findStart(
  deps: Pick<Dependencies, 'sources' | 'contexts'>,
  config: Config,
  place: Place,
  input: Choices,
  material: unknown,
  signal?: AbortSignal,
): Promise<Start> {
  const { project, registered } = place;
  if ((project.environments ?? []).length > 0) {
    const environments = await findEnvironments(deps, config, place, input, signal);
    const option = environments.options.at(0);
    if (option === undefined) throw unsuitable(project, input, environments);
    const { context } = option;
    const base = await readBase(deps, project, environments.survey.commit, signal);
    return { base, context, rules: environments.contexts[context], environments };
  }

  const context = registered === undefined ? selectContext(config, project, input.context) : input.project;
  const load = async (commit?: string): Promise<ContextSnapshot> => {
    if (registered !== undefined) return registered.guidance.snapshot;
    const selection = { project: input.project, commit };
    const loaded = await callPort(() => deps.contexts.load(config, [context], selection, signal), signal);
    return loaded[context];
  };
  if (project.source === 'notes') {
    return { base: { commit: digest(material), files: {}, excluded: 0 }, context, rules: await load() };
  }

  const commit = registered?.commit ?? (await callPort(() => deps.sources.resolve(project, signal), signal));
  const rules = await load(commit);
  // A registered project answers in its base environment, whatever its rules name for a change.
  const named = rules.stages.implement?.references?.environments ?? [];
  if (registered === undefined && named.length > 0) {
    throw new ApplicationError('scope', '規約に指定した作業環境をプロジェクトに登録してください');
  }
  return { base: await readBase(deps, project, commit, signal), context, rules };
}

/** The runtime fetches the files of a GitHub project by itself. */
async function readBase(
  { sources }: Pick<Dependencies, 'sources'>,
  project: Project,
  commit: string,
  signal: AbortSignal | undefined,
): Promise<Snapshot> {
  if (project.source === 'github') return { commit, files: {}, excluded: 0 };
  return callPort(() => sources.capture(project, commit, signal), signal);
}

/** No other environment is used instead, so the person has to learn what to do next. */
function unsuitable(
  { environments = [] }: Project,
  { environment }: Choices,
  found: Environments,
): ApplicationError {
  const { missing = {} } = found.survey;
  const refused = environments.filter((name) => environment === undefined || name === environment);
  const reasons = refused.map((name) => `${name}（${(lookup(missing, name) ?? []).join('、')}）`);
  // Nothing is known against them, but the rules of the project have not been applied to them.
  const others = environments.filter((name) => !refused.includes(name) && lookup(missing, name) === undefined);
  const sentences = [
    environment === undefined
      ? '適合する作業環境がありません'
      : `指定した作業環境 ${environment} は適合しません。別の環境には自動で替えません`,
    ...(environment !== undefined && onlyVersionsConflict(found, environment)
      ? [versionAdvice, otherVersionAdvice(others)]
      : [
          ...(others.length > 0 ? [replacementAdvice(others)] : []),
          '対象の版、source_paths、実行先に誤りがなければ、不足を満たす作業環境の登録を運用者に依頼してください',
        ]),
    `適合しない理由: ${reasons.join('、')}`,
  ];
  return new ApplicationError('scope', sentences.join('。'));
}

/** Only for a person who picked the wrong version. A move to another version would end up in the old one. */
function otherVersionAdvice(others: readonly string[]): string {
  return others.length > 0
    ? `版を変えない依頼なら、${selectionAdvice(others)}`
    : '版を変えない依頼なら、今の版に合う作業環境の登録を運用者に依頼してください';
}

/** The condition matters: whoever needs the named environment would get the result of another one. */
export function replacementAdvice(others: readonly string[]): string {
  return `指定した環境でなくてよければ、${selectionAdvice(others)}`;
}

function selectionAdvice(others: readonly string[]): string {
  return `指定を外すか、ほかの候補（${others.join('、')}）を指定してください`;
}

/**
 * Whether the environment has every tool, and only the versions that the project
 * states now speak against it. A request to move to another version meets the
 * same refusal, although no other registration could help it.
 */
function onlyVersionsConflict({ profiles, survey }: Environments, name: string): boolean {
  const { missing = {}, needs = [] } = survey;
  const conflicts = conflictingNeeds(lookup(profiles, name)?.tools, [], needs);
  const reasons = lookup(missing, name) ?? [];
  // The survey puts a label in front of what the same comparison has found.
  return (
    reasons.length > 0 && reasons.every((reason) => conflicts.some((conflict) => reason.endsWith(conflict)))
  );
}
