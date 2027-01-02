import type { Project } from '@sacty/contracts/config';
import { digest, newId } from '@sacty/contracts/digest';
import type { DefinitionVersion } from '@sacty/contracts/project';
import type { Creator, Input, NewInput, Pinned, Preparation, Study } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { issueCriteria, requestText } from '@sacty/domain/input';
import { compact } from '@sacty/domain/input/fields';
import { chooseLenses, chooseMode, startRequest } from '@sacty/domain/intake';
import { questionMode } from '@sacty/domain/policy';
import { lookup } from '@sacty/domain/policy/shape';
import { demoImage, withdrawal } from '@sacty/domain/project';
import { inScope } from '@sacty/domain/worktree';

import { confirmStart, implementationNotice } from '../cli-fit.js';
import { ApplicationError, callPort, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { requireInspections, resolveReferences } from '../outputs.js';
import { packObjects, packOf } from '../pack.js';
import { permitsDrafts, WithdrawnError } from '../permission.js';
import type { ResolvedProject, Settings } from '../ports.js';
import { layerNotices } from '../projects.js';
import type { Dependencies } from '../service.js';
import type { Change, NewTask } from '../tasks.js';
import { type Environments, fetchProblem, type Place } from './environments.js';
import { acceptInspection } from './inspection.js';
import { issueRepository, withBaseImage, type Opened } from './open.js';
import { assignAgents, fixSettings, type Route } from './pin.js';
import { findStart, replacementAdvice, type Start } from './start.js';

/** The number of environments that one choice can offer. */
const maxOptions = 32;

/** A validated request, opened with the settings of the same call, and the person who made it. */
export interface Submission extends Opened {
  creator: Creator;
  /** Continue a consultation on the same record, with fresh citations even without references. */
  continuation?: string;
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
  { input, place, creator, study, continuation }: Submission,
  signal?: AbortSignal,
): Promise<{ task: NewTask; change: Change; pinned: Pinned }> {
  const { config, revision } = settings;
  const { project, registered } = place;
  const { environments = [], source } = project;
  const orchestrated = Boolean(config.defaults.orchestrator);
  const unfetched = fetchProblem(place);
  if (unfetched !== undefined) throw new ApplicationError('scope', unfetched);
  if (input.environment !== undefined && !environments.includes(input.environment)) {
    throw excludedEnvironment(input.environment, input.project, place);
  }
  const allowed_paths = permittedPaths(project, input.allowed_paths);

  const { title, request, criteria, issue_url, issue_author } = await readWording(deps, project, input, signal);
  const { stage: initial, mode } = checkInput(() =>
    startRequest({
      mode: chooseMode(input.mode, orchestrated),
      criteria,
      orchestrated,
      notes: source === 'notes',
      scoped: allowed_paths !== undefined,
      environment: environments.length > 0,
      described: input.issue !== undefined || request !== '',
      referenced: input.from !== undefined || input.services !== undefined,
    }),
  );
  const stage = continuation && mode === 'plan' ? 'respond' : initial;
  if (input.from !== undefined) {
    const current = { tasks: deps.tasks, settings: async () => settings };
    const references = await resolveReferences(current, input.project, input.from, signal);
    // A change that answers an inspection has to be verified with the same one.
    if (!questionMode(mode)) requireInspections(references, project);
  }

  const material = { title, request, criteria, from: input.from };
  const delegated = orchestrated && mode !== 'prepare' && mode !== 'inspect';
  const start = await findStart(deps, config, place, { ...input, delegated }, material, signal);
  const { base, rules } = start;
  const route: Route = { stage, choosing: delegated && mustChoose(input, start) };
  const agent_names = assignAgents(config, route);
  const based = route.choosing || start.environments === undefined;
  const pinned = fixSettings(config, based ? withBaseImage(config, place) : place, start, route, agent_names);
  const { image } = pinned.backend;
  // An inspection only runs commands. No CLI has to keep a prohibition there.
  if (mode !== 'inspect') confirmStart(pinned, stage, continuation ? 'recheck' : 'new');
  // The registration selects the method, and only for work that can lead to a change. A question
  // about a registered project never gets the environment that a change would need.
  const code = source !== 'notes' && mode !== 'inspect' && mode !== 'prepare';
  const changing = code && (registered === undefined || start.environments !== undefined);
  // Nobody can withdraw the method after a choice, so one simulated option is enough against it.
  const images = [image, ...Object.values(pinned.selection?.profiles ?? {}).map((profile) => profile.image)];
  const drafted = changing && !images.some(demoImage) && permitsDrafts(settings, project);

  const accepted = compact<NewTask>({
    id: continuation ?? newId(),
    // Only the identity, whatever else the connection knows about the person.
    created_by: { id: creator.id, name: creator.name, source: creator.source },
    issue_author,
    issue_url,
    study,
    definition: registered && versionOf(registered.definition),
    page_targets: registered?.definition.definition.pages,
    requested_paths: registered && stage === 'respond' ? (input.allowed_paths ?? null) : undefined,
    input: compact<Input>({
      project: input.project,
      target: input.target,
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
    pr_first: drafted || undefined,
    branch: project.branch,
    demo: demoImage(image),
    agent_names,
    max_reworks: config.defaults.max_reworks,
    carry_corrections: (orchestrated && project.carry_corrections) || undefined,
    environment: describeEnvironment(start, route, image, mode === 'prepare'),
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    // Only from the start, because a list that begins later would look complete.
    attempts: [],
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  });
  const { task, detail, objects } =
    mode === 'inspect'
      ? acceptInspection(accepted, pinned.project)
      : { task: accepted, detail: describeStart(accepted, pinned), objects: [] };
  if (registered !== undefined) confirmAccepted(task, pinned, settings);
  const packs = registered === undefined ? {} : packsOf(registered);
  return {
    task,
    pinned,
    change: {
      event: { kind: 'created', detail },
      objects: [
        evidence('pin', pinned),
        evidence('base', base.files),
        ...packObjects(pinned, packs),
        ...objects,
      ],
    },
  };
}

/**
 * Applies the check of every later step to the task as it would be stored. One
 * that would stop right away is refused with the same reason instead.
 */
function confirmAccepted(task: NewTask, pinned: Pinned, settings: Settings): void {
  const reason = withdrawal({ ...task, revision: 0, created: 0, updated: 0 }, pinned, settings);
  if (reason !== undefined) throw new WithdrawnError(reason);
}

/** What a task shows about its definition. The content stays with the fixed settings. */
function versionOf({ url, commit, digest: identity }: DefinitionVersion): DefinitionVersion {
  return { url, commit, digest: identity };
}

function packsOf({ guidance: { pack, snapshot } }: ResolvedProject): Record<string, Files> {
  const name = packOf(snapshot.stages);
  return name === undefined || pack === undefined ? {} : { [name]: pack };
}

/** Whoever needs this environment has to learn who can permit it, and not only what there is instead. */
function excludedEnvironment(name: string, owner: string, { project, registered }: Place): ApplicationError {
  const { environments = [], source } = project;
  // A change of a registered project always has candidates, so this is a question.
  if (registered !== undefined && environments.length === 0) {
    return new ApplicationError(
      'scope',
      `作業環境 ${name} はこの依頼では選べません。相談と調査では指定を外し、開発を頼むときに指定してください`,
    );
  }
  if (source === 'notes') {
    return new ApplicationError(
      'scope',
      `作業環境 ${name} は選べません。このプロジェクトは資料だけを扱うので、指定を外してください`,
    );
  }
  const sentences = [
    ...permissionAdvice(name, owner, registered),
    '反映した後に、この環境を指定して新しく依頼できます',
    environments.length > 0
      ? replacementAdvice(environments)
      : '指定した環境でなくてよければ、指定を外してください',
  ];
  return new ApplicationError('scope', sentences.join('。'));
}

/** Why the environment cannot be used, and what has to change before it can. */
function permissionAdvice(
  name: string,
  owner: string,
  registered: ResolvedProject | undefined,
): [reason: string, advice: string] {
  if (registered === undefined) {
    return [
      `作業環境 ${name} は、このプロジェクトでは許可されていません`,
      `この環境が必要なら、運用設定の environments への登録と、projects.${owner}.environments への追加を運用者に依頼してください`,
    ];
  }
  const reason = lookup(registered.excluded ?? {}, name);
  if (reason !== undefined) {
    return [
      `作業環境 ${name} は使えません（${reason}）`,
      'この環境が必要なら、運用設定の environments にある登録と検証の確認を運用者に依頼してください',
    ];
  }
  // Without a list in the definition, every registered environment is a candidate.
  return [
    `作業環境 ${name} は、この対象では許可されていません`,
    'この環境が必要なら、運用設定の environments への登録を運用者に依頼し、repositories.yaml の対象に environments があれば、そこにも加えてください',
  ];
}

/** The files that may change. Undefined if neither the request nor the project limits them. */
function permittedPaths(project: Project, requested: string[] | undefined): string[] | undefined {
  if (requested === undefined) return project.allowed_paths;
  if (!requested.every((path) => inScope(path, project.allowed_paths))) throw new ApplicationError('scope');
  return requested;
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
  { environments }: Start,
  { choosing }: Route,
  image: string,
  checking: boolean,
): Preparation | undefined {
  if (environments === undefined) return undefined;
  return compact<Preparation>({
    ...explainChoice(environments, choosing),
    name: environments.options[0].name,
    image,
    survey: environments.survey,
    checking: checking || undefined,
  });
}

/** The method stays open until an agent has chosen. Work without such a choice takes the first option. */
function explainChoice(
  { decision }: Pick<Environments, 'decision'>,
  choosing: boolean,
): Pick<Preparation, 'method' | 'reason'> {
  if (decision?.name !== undefined) return { method: decision.method, reason: decision.reason };
  const open = `登録された情報だけでは決まりません（${(decision?.undecided ?? []).join('、')}）`;
  if (choosing) return { reason: `${open}。候補から選びます` };
  return { method: 'rule', reason: `${open}。先に登録された候補を使います` };
}

/**
 * A proposal is useful on its own, so what would stop its implementation is only
 * a notice. So is a layer without guidance, because a project may do without it.
 */
function describeStart(task: NewTask, pinned: Pinned): string {
  const notices = layerNotices(pinned.context_record, pinned.versions);
  const proposing = task.input.mode === 'plan' || (pinned.selection?.then ?? task.stage) === 'plan';
  const notice = proposing ? implementationNotice(pinned) : undefined;
  if (notice !== undefined) notices.push(notice);
  if (task.pr_first === true) {
    notices.push(
      `変更を実装した場合は、検証後に ${task.github} へドラフト PR を自動で作成し、差分の承認は GitHub でのマージで行います`,
    );
  }
  return [firstStep(task), ...notices].join('。');
}

function firstStep({ input, stage }: NewTask): string {
  if (stage === 'choose') return '依頼に適した環境と規約を候補から選択';
  if (input.mode === 'prepare') return '作業環境と変更前の基準版を確認';
  if (stage === 'respond') return '依頼に応じて読み取り専用で回答または提案を作成';
  if (stage === 'plan') return '要件と設計を1つの提案にまとめて確認';
  return '条件が明確なため実装から開始';
}
