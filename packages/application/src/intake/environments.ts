import type { Backend, Config, Environment, Project } from '@sacty/contracts/config';
import type { Option } from '@sacty/contracts/job';
import type { ContextSnapshot, NewInput, Survey } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import {
  decideEnvironment,
  type EnvironmentDecision,
  matchEnvironment,
  pick,
  resolveEnvironment,
} from '@sacty/domain/project';

import { placeNeeds, projectRoot } from '../engine/places.js';
import { ApplicationError, callPort, checkInput } from '../errors.js';
import { type ResolvedProject, type SurveyedProject, truncatedListing } from '../ports.js';
import type { Dependencies } from '../service.js';

/** A project together with the backend that a request selected. */
export interface Place {
  project: Project;
  backend_name: string;
  backend: Backend;
  /** Only for a registered project. Read once for this request, so nothing here may read Git again. */
  registered?: ResolvedProject;
}

/** What a request says about its environment. */
export interface Choices extends Pick<NewInput, 'project' | 'context' | 'environment' | 'allowed_paths'> {
  /** Whether an agent decides what the facts leave open. Nothing is read for that agent otherwise. */
  delegated?: boolean;
}

/** What one commit of a project can be worked on with. */
export interface Environments {
  /** Its candidates are all environments that fit, even if only one of them is left as an option. */
  survey: Survey;
  /** Why one environment is used, or why the facts leave it open. Absent if none fits. */
  decision?: EnvironmentDecision;
  /**
   * What is left to choose from, in the order of the project. A decision leaves
   * one. Otherwise, the first one is the default for work that makes no choice.
   */
  options: Option[];
  /** The settings by name, with the image for the selected backend. Every option is among them. */
  profiles: Record<string, Environment>;
  /** The rules at the surveyed commit, for every option. */
  contexts: Record<string, ContextSnapshot>;
}

/**
 * Finds a registered entry that the project permits. The project can replace a
 * default that it does not permit, but never an explicit request.
 */
function select<T>(
  table: Readonly<Record<string, T>> | undefined,
  requested: string | undefined,
  fallback: string,
  permitted: readonly string[] | undefined,
): [name: string, entry: T] {
  const name = pick(requested, fallback, permitted);
  const entry = name === undefined ? undefined : lookup(table ?? {}, name);
  if (name === undefined || entry === undefined) throw new ApplicationError('scope');
  return [name, entry];
}

export function findProject({ projects }: Config, name: string): Project {
  const project = lookup(projects, name);
  if (project === undefined) throw new ApplicationError('scope');
  return project;
}

export function selectPlace(config: Config, input: Pick<NewInput, 'project' | 'backend'>): Place {
  const project = findProject(config, input.project);
  const { backends, defaults } = config;
  const [backend_name, backend] = select(backends, input.backend, defaults.backend, project.backends);
  return { project, backend_name, backend };
}

export function selectContext(
  { contexts, defaults }: Config,
  project: Project,
  requested: string | undefined,
  preferred: string = defaults.context,
): string {
  const [name] = select(contexts, requested, preferred, project.contexts);
  return name;
}

/** Why no environment of this backend can get the code. Only a shared one can fetch it by itself. */
export function fetchProblem({ project, backend }: Pick<Place, 'project' | 'backend'>): string | undefined {
  if (project.source !== 'github' || backend.workspace === 'task') return undefined;
  return 'GitHub から取得する対象には、workspace: task の実行先が必要です。別の実行先を選ぶか、運用者に設定を確認してください';
}

/**
 * The environments of a project that the selected backend can run, and why the
 * others cannot be used. A definition can name some that the operator does not offer.
 */
function resolveAll(
  config: Config,
  place: Place,
): { usable: Map<string, Environment>; missing: Record<string, string[]> } {
  const { project, backend_name, registered } = place;
  const unfetched = fetchProblem(place);
  const usable = new Map<string, Environment>();
  const excluded = Object.entries(registered?.excluded ?? {});
  const missing = excluded.map(([name, reason]): [string, string[]] => [name, [reason]]);
  for (const name of project.environments ?? []) {
    const { environment, problem } = resolveEnvironment(config, name, backend_name);
    if (environment === undefined) missing.push([name, [problem]]);
    else if (unfetched !== undefined) missing.push([name, [unfetched]]);
    else usable.set(name, environment);
  }
  return { usable, missing: Object.fromEntries(missing) };
}

/**
 * Compares one commit of a project with its environments. Everything is read at
 * this commit, and nothing from the project is run. A name that is not
 * registered for the backend only excludes this one environment. A person who
 * names an environment is held to the same conditions as a rule or an agent.
 */
export async function findEnvironments(
  { sources, contexts }: Pick<Dependencies, 'sources' | 'contexts'>,
  config: Config,
  place: Place,
  input: Choices,
  signal?: AbortSignal,
): Promise<Environments> {
  const { project, backend_name, registered } = place;
  const { usable, missing: unusable } = resolveAll(config, place);
  // In a large repository, only what is near the files of this request matters.
  const allowed_paths = input.allowed_paths ?? project.allowed_paths;
  const surveyable: Project = { ...project, allowed_paths, environments: [...usable.keys()] };
  const profiles = Object.fromEntries(usable);
  const commit = registered?.commit ?? (await callPort(() => sources.resolve(project, signal), signal));
  const surveyed = await callPort(async () => {
    try {
      return await sources.survey(surveyable, commit, profiles, signal);
    } catch (error) {
      if (truncatedListing(error)) throw tooLarge(input.project, place, error);
      throw error;
    }
  }, signal);
  const { report, requirements } = surveyed;
  const missing: Record<string, string[]> = { ...report.missing, ...unusable };

  const fitting: { name: string; environment: Environment; context: string }[] = [];
  for (const name of report.candidates ?? []) {
    if (input.environment !== undefined && input.environment !== name) continue;
    const environment = usable.get(name);
    if (environment === undefined) throw new ApplicationError('settings');
    // The definition of a registered project has already selected the only rules there are.
    const context =
      registered === undefined
        ? selectContext(config, project, input.context, environment.context)
        : input.project;
    fitting.push({ name, environment, context });
  }

  // One call, so that all options rely on the same state of each repository.
  const names = [...new Set(fitting.map(({ context }) => context))];
  const selection = { project: input.project, commit };
  const snapshots =
    registered === undefined
      ? await callPort(() => contexts.load(config, names, selection, signal), signal)
      : { [input.project]: registered.guidance.snapshot };

  const options: Option[] = [];
  for (const { name, environment, context } of fitting) {
    const material = snapshots[context].stages.implement;
    const match = checkInput(() =>
      matchEnvironment(name, environment, context, material, (files) => surveyed.missing(files)),
    );
    if (match.option === undefined) missing[name] = match.missing;
    else options.push(match.option);
  }
  const survey: Survey = {
    ...report,
    backend: backend_name,
    candidates: options.map(({ name }) => name),
    missing,
  };
  if (options.length === 0) return { survey, options, profiles, contexts: {} };

  const decision = decideEnvironment(options, profiles, requirements, input.environment);
  const left = decision.name === undefined ? options : options.filter(({ name }) => name === decision.name);
  const explained =
    decision.name === undefined && input.delegated === true
      ? await describePlaces(surveyed, survey, decision.undecided, allowed_paths, signal)
      : { survey, decision };
  return {
    ...explained,
    options: left,
    profiles,
    contexts: Object.fromEntries(left.map(({ context }) => [context, snapshots[context]])),
  };
}

/**
 * Only source paths let GitHub list a very large repository in parts. The
 * settings can state them, but a definition in Git cannot, so the advice differs.
 */
function tooLarge(name: string, { project, registered }: Place, cause: Error): ApplicationError {
  const sentences = [cause.message];
  if (registered !== undefined) {
    sentences.push(
      'Git の URL で登録したプロジェクトでは、リポジトリ全体の一覧が必要です。allowed_paths や依頼の変更範囲を絞っても進めません',
      'コードを読まない相談や調査は、対象を指定せずに依頼できます',
      'コードを扱うなら、運用者が運用設定の projects に、登録とは別の名前で source: github と source_paths を指定した対象を用意し、その名前で依頼してください。登録した Git の規約は、その対象には効きません',
      // The first project in the settings would replace the registrations and the standard environments.
      '今の運用設定に projects がなければ、そこには加えず、別の運用設定と別の -state で動かしてください。加えると、登録と標準の作業環境が使われなくなります',
    );
  } else if (project.source_paths === undefined) {
    sentences.push(
      `運用者が運用設定の projects.${name}.source_paths に、変更するコード、テスト、依存の定義を含むフォルダーやファイルだけを書き、再起動してください。Manager を使う場合は、その運用設定も同じにします`,
      'allowed_paths や依頼の変更範囲を絞っても進めません',
    );
  } else {
    sentences.push(
      `運用者が運用設定の projects.${name}.source_paths を、さらに小さいフォルダーやファイルに分けて書き、再起動してください。Manager を使う場合は、その運用設定も同じにします`,
      'それでも同じ表示になるなら、途中のフォルダーの直下に項目が多すぎるため、その場所は扱えません',
    );
  }
  return new ApplicationError('scope', sentences.join('。'), { cause });
}

/**
 * Adds what the project says about the places that the request can mean. If the
 * facts do not tell several places apart, there is nothing to describe.
 */
async function describePlaces(
  surveyed: SurveyedProject,
  survey: Survey,
  undecided: string[],
  allowed: string[] | undefined,
  signal: AbortSignal | undefined,
): Promise<Pick<Environments, 'survey' | 'decision'>> {
  const { places = [] } = placeNeeds(survey, allowed);
  const paths = places.map(({ path }) => path).filter((path) => path !== projectRoot);
  if (paths.length === 0) return { survey, decision: { undecided } };
  const { notes, unread } = await callPort(() => surveyed.describePlaces(paths), signal);
  const remarks = unread === undefined ? [] : [`${unread} を読めないため、場所の説明を補えません`];
  return {
    survey: Object.keys(notes).length === 0 ? survey : { ...survey, place_notes: notes },
    decision: { undecided: [...undecided, ...remarks] },
  };
}
