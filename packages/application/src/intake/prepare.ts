import type { Project } from '@sacty/contracts/config';
import { digest, newId } from '@sacty/contracts/digest';
import type { Creator, Input, NewInput, Preparation, Study } from '@sacty/contracts/task';
import { issueCriteria, requestText } from '@sacty/domain/input';
import { compact } from '@sacty/domain/input/fields';
import { chooseLenses, chooseMode, startRequest } from '@sacty/domain/intake';
import { questionMode } from '@sacty/domain/policy';
import { demoImage } from '@sacty/domain/project';
import { inScope } from '@sacty/domain/worktree';

import { ApplicationError, callPort, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { requireInspections, resolveReferences } from '../outputs.js';
import type { Settings } from '../ports.js';
import type { Dependencies } from '../service.js';
import type { Change, NewTask } from '../tasks.js';
import { selectPlace } from './environments.js';
import { acceptInspection } from './inspection.js';
import { assignAgents, fixSettings, type Route } from './pin.js';
import { findStart, type Start } from './start.js';

/** The number of environments that one choice can offer. */
const maxOptions = 32;

/** A validated request and the person who made it. */
export interface Submission {
  input: NewInput;
  creator: Creator;
  /** Only if the task derives a lesson from a record. */
  study?: Study;
}

/** The words of the person, or of the issue that they handed in. */
interface Wording extends Pick<Input, 'title' | 'request'> {
  criteria: string[];
  issue_url?: string;
  issue_author?: Creator;
}

/**
 * Resolves every default and fixes everything that the task relies on later.
 * Nothing is stored or run. The result can be saved in a single step.
 */
export async function prepareTask(
  deps: Pick<Dependencies, 'tasks' | 'sources' | 'contexts' | 'github'>,
  settings: Settings,
  { input, creator, study }: Submission,
  signal?: AbortSignal,
): Promise<{ task: NewTask; change: Change }> {
  const { config, revision } = settings;
  const place = selectPlace(config, input);
  const { project, backend } = place;
  const { environments = [], source } = project;
  const orchestrated = Boolean(config.defaults.orchestrator);
  // Only a shared environment can fetch the source by itself.
  if (source === 'github' && backend.workspace !== 'task') throw new ApplicationError('scope');
  if (input.environment !== undefined && !environments.includes(input.environment)) {
    throw new ApplicationError('scope');
  }
  const allowed_paths = permittedPaths(project, input.allowed_paths);

  const { title, request, criteria, issue_url, issue_author } = await readWording(deps, project, input, signal);
  const { stage, mode } = checkInput(() =>
    startRequest({
      mode: chooseMode(input.mode, orchestrated),
      criteria,
      orchestrated,
      notes: source === 'notes',
      scoped: allowed_paths !== undefined,
      environment: environments.length > 0,
      described: input.issue !== undefined || request !== '',
      referenced: input.from !== undefined,
    }),
  );
  if (input.from !== undefined) {
    const current = { tasks: deps.tasks, settings: async () => settings };
    const references = await resolveReferences(current, input.project, input.from, signal);
    // A change that answers an inspection has to be verified with the same one.
    if (!questionMode(mode)) requireInspections(references, project);
  }

  const material = { title, request, criteria, from: input.from };
  const start = await findStart(deps, config, place, input, material, signal);
  const { base, rules } = start;
  const fixed = !orchestrated || mode === 'prepare' || mode === 'inspect';
  const route: Route = { stage, choosing: !fixed && mustChoose(input, start) };
  const agent_names = assignAgents(config, route);
  const pinned = fixSettings(config, place, start, route, agent_names);
  const { image } = pinned.backend;

  const accepted = compact<NewTask>({
    id: newId(),
    // Only the identity, whatever else the connection knows about the person.
    created_by: { id: creator.id, name: creator.name, source: creator.source },
    issue_author,
    issue_url,
    study,
    input: compact<Input>({
      project: input.project,
      title,
      request,
      criteria: criteria.length === 0 ? undefined : criteria,
      mode,
      context: start.context,
      backend: place.backend_name,
      environment: start.environments?.options[0].name,
      lenses: chooseLenses(input.lenses, orchestrated),
      from: input.from,
      issue: input.issue,
      allowed_paths,
    }),
    state: 'queued',
    stage: route.choosing ? 'choose' : stage,
    base: base.commit,
    excluded: base.excluded,
    source_paths: project.source_paths,
    source_digest: digest(base.files),
    pin_digest: digest(pinned),
    settings_revision: revision,
    context_digest: rules.digest,
    context_versions: rules.versions,
    remote_source: source === 'github' || undefined,
    notes_only: source === 'notes' || undefined,
    github: project.github,
    branch: project.branch,
    demo: demoImage(image),
    agent_names,
    max_reworks: config.defaults.max_reworks,
    carry_corrections: (orchestrated && project.carry_corrections) || undefined,
    environment: describeEnvironment(input, start, image, mode === 'prepare'),
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  });
  const { task, detail, objects } =
    mode === 'inspect'
      ? acceptInspection(accepted, project)
      : { task: accepted, detail: firstStep(accepted), objects: [] };
  return {
    task,
    change: {
      event: { kind: 'created', detail },
      objects: [evidence('pin', pinned), evidence('base', base.files), ...objects],
    },
  };
}

/** The files that may change. Undefined if neither the request nor the project limits them. */
function permittedPaths(project: Project, requested: string[] | undefined): string[] | undefined {
  if (requested === undefined) return project.allowed_paths;
  if (!requested.every((path) => inScope(path, project.allowed_paths))) throw new ApplicationError('scope');
  return requested;
}

export function issueRepository({ github }: Project): string {
  if (!github) throw new ApplicationError('scope', 'このプロジェクトの GitHub 連携を設定してください');
  return github;
}

async function readWording(
  { github }: Pick<Dependencies, 'github'>,
  project: Project,
  { title = '', request = '', criteria, issue: number }: NewInput,
  signal: AbortSignal | undefined,
): Promise<Wording> {
  if (number === undefined) return { title, request, criteria: criteria ?? [] };
  const repository = issueRepository(project);
  const issue = await callPort(() => github.issue(repository, number, signal), signal);
  return {
    ...checkInput(() => requestText(issue.title, issue.body)),
    criteria: criteria ?? issueCriteria(issue.body),
    issue_url: issue.url,
    issue_author: issue.author,
  };
}

/** One option leaves nothing to choose, and neither does a person who has already chosen. */
function mustChoose({ environment }: NewInput, { environments }: Start): boolean {
  const { length } = environments?.options ?? [];
  if (environment !== undefined || length < 2) return false;
  if (length > maxOptions) throw new ApplicationError('invalid', '候補が多いため作業環境を明示してください');
  return true;
}

function describeEnvironment(
  { environment }: NewInput,
  { environments }: Start,
  image: string,
  checking: boolean,
): Preparation | undefined {
  if (environments === undefined) return undefined;
  return compact<Preparation>({
    name: environments.options[0].name,
    image,
    reason: environment === undefined ? '依存定義と必要ファイルが一致' : '依頼時の指定',
    survey: environments.survey,
    checking: checking || undefined,
  });
}

function firstStep({ input, stage }: NewTask): string {
  if (stage === 'choose') return '依頼に適した環境と規約を統括が選択';
  if (input.mode === 'prepare') return '作業環境と変更前の基準版を確認';
  if (stage === 'respond') return '依頼に応じて読み取り専用で回答または提案を作成';
  if (stage === 'plan') return '要件と設計を1つの提案にまとめて確認';
  return '条件が明確なため実装から開始';
}
