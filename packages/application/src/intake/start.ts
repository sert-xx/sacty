import type { Config, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { ContextSnapshot, NewInput, Survey } from '@sacty/contracts/task';
import type { Snapshot } from '@sacty/contracts/worktree';
import { lookup } from '@sacty/domain/policy/shape';

import { ApplicationError, callPort } from '../errors.js';
import type { Dependencies } from '../service.js';
import { findEnvironments, selectContext, type Environments, type Place } from './environments.js';

/** The version and the rules that a task starts from. */
export interface Start {
  base: Snapshot;
  context: string;
  rules: ContextSnapshot;
  /** Only for a project with environments. The first option is the default, so there is at least one. */
  environments?: Environments;
}

type Choices = Pick<NewInput, 'project' | 'context' | 'environment'>;

/**
 * Reads the version to work on and the rules at that same version. Without a
 * repository, `material` identifies what the task is based on instead.
 */
export async function findStart(
  deps: Pick<Dependencies, 'sources' | 'contexts'>,
  config: Config,
  place: Place,
  input: Choices,
  material: unknown,
  signal?: AbortSignal,
): Promise<Start> {
  const { project } = place;
  if ((project.environments ?? []).length > 0) {
    const environments = await findEnvironments(deps, config, place, input, signal);
    const option = environments.options.at(0);
    if (option === undefined) throw unsuitable(project, input, environments.survey);
    const { context } = option;
    const base = await readBase(deps, project, environments.survey.commit, signal);
    return { base, context, rules: environments.contexts[context], environments };
  }

  const context = selectContext(config, project, input.context);
  const load = async (commit?: string): Promise<ContextSnapshot> => {
    const selection = { project: input.project, commit };
    const loaded = await callPort(() => deps.contexts.load(config, [context], selection, signal), signal);
    return loaded[context];
  };
  if (project.source === 'notes') {
    return { base: { commit: digest(material), files: {}, excluded: 0 }, context, rules: await load() };
  }

  const commit = await callPort(() => deps.sources.resolve(project, signal), signal);
  const rules = await load(commit);
  if ((rules.stages.implement?.references?.environments ?? []).length > 0) {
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

function unsuitable(
  { environments = [] }: Project,
  { environment }: Choices,
  { missing = {} }: Survey,
): ApplicationError {
  const reasons = environments
    .filter((name) => environment === undefined || name === environment)
    .map((name) => `${name}（${(lookup(missing, name) ?? []).join('、')}）`);
  return new ApplicationError(
    'scope',
    `適合する作業環境がありません。対象の版、source_paths と実行先を確認してください。${reasons.join('、')}`,
  );
}
