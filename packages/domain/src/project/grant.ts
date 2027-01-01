import type { Agent, Backend, Comparison, Config, Environment, ProviderName } from '@sacty/contracts/config';
import type { Stage } from '@sacty/contracts/policy';
import { defaultBaseEnvironment } from '@sacty/contracts/project';
import type { TargetDefinition } from '@sacty/contracts/project';
import type { Assignment, Pinned, PinnedProject, Task } from '@sacty/contracts/task';

import { choiceOf, locate } from '../operations.js';
import { comparisonCommand } from '../job/commands.js';
import { lookup } from '../policy/shape.js';
import { short } from '../policy/text.js';
import { includes, same } from './compare.js';
import { applyEnvironment, resolveEnvironment, sameEnvironment } from './environment.js';
import { within } from './scope.js';
import { currentProject, fixedTarget, sourceWithdrawal } from './source.js';
import type { CurrentSettings, Withdrawal } from './source.js';

type ShippedAgents = Readonly<Record<string, readonly Agent[]>>;

type RevisedSettings = CurrentSettings & { revision: number };

/** What the current settings grant to a task, with its environment applied. */
export interface Grant {
  project: PinnedProject;
  backend: Backend;
}

/**
 * The agents that were verified for a release, by role. Add every new built-in
 * agent here and keep the previous one while accepted tasks may still finish
 * with it. Removing an entry withdraws it. No setting can extend this list.
 */
export const shippedAgents: ShippedAgents = {
  lead: [
    { provider: 'codex', model: 'gpt-6.1-sol', reasoning_effort: 'medium' },
    { provider: 'claude', model: 'claude-opus-5-6', reasoning_effort: 'xhigh' },
  ],
  author: [
    { provider: 'codex', model: 'gpt-6.1-terra', reasoning_effort: 'medium' },
    { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
  ],
  reviewer: [
    { provider: 'codex', model: 'gpt-6.1-terra', reasoning_effort: 'medium' },
    { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
  ],
  gather: [
    { provider: 'codex', model: 'gpt-6-luna', reasoning_effort: 'medium' },
    { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
  ],
};

/**
 * Whether the settings in force still permit everything that was fixed at
 * intake. The fixed settings are evidence, not a permission. New defaults do
 * not affect an accepted task, but a withdrawn grant stops its next step.
 */
export function allowed(task: Task, pinned: Pinned, settings: RevisedSettings): boolean {
  return withdrawal(task, pinned, settings) === undefined;
}

/**
 * The reason why `allowed` refuses a task. Undefined if it does not. The task
 * relies on every provider in `used`, so none of them may be withdrawn. An empty
 * list states that none has worked yet, and then one that is left is enough.
 * Without any record, the task relies on the provider that it starts with.
 */
export function withdrawal(
  task: Task,
  pinned: Pinned,
  settings: RevisedSettings,
  used?: readonly ProviderName[],
): Withdrawal | undefined {
  const reason = releaseWithdrawal(task, pinned, settings);
  if (reason !== undefined) return reason;
  if (task.operation?.step === 'interpret') {
    // Reading a registered resource is not permission to pass its data to an agent after withdrawal.
    const { connection, binding } = task.operation.choice;
    const current = locate(settings.config, connection, task);
    if (!current || choiceOf(connection, current).binding !== binding) return refusal(pinned);
  }
  return keepsAgents(task, pinned, settings.config, used) ? undefined : refusal(pinned);
}

/**
 * The same for a step that runs no agent, such as an approval of a verified
 * version or its publication. Only the connections of the agents are left out.
 */
export function releaseWithdrawal(
  task: Task,
  pinned: Pinned,
  settings: RevisedSettings,
): Withdrawal | undefined {
  const source = sourceWithdrawal(task, pinned, settings);
  if (source !== undefined) return source;
  return permitsExecution(task, pinned, settings) ? undefined : refusal(pinned);
}

function refusal({ definition }: Pinned): Withdrawal {
  return definition === undefined ? 'revoked' : 'forbidden';
}

function permitsExecution(task: Task, pinned: Pinned, settings: RevisedSettings): boolean {
  const { config, revision } = settings;
  // Settings without revisions cannot vouch for a revision from another source.
  if (revision === 0 && (task.settings_revision ?? 0) !== 0) return false;
  const grant = currentGrant(task, pinned, settings);
  if (grant === undefined) return false;
  const { backend, project } = grant;
  const { input } = task;
  const { definition, project: before } = pinned;
  // The definition of a registered project selects its guidance under the name of the project.
  const guided =
    definition === undefined
      ? selectable(input.context, config.contexts, project.contexts)
      : input.context === input.project;
  return (
    guided &&
    same(backend, pinned.backend) &&
    within(input.allowed_paths, project.allowed_paths) &&
    selectable(input.backend, config.backends, project.backends) &&
    keepsComparison(before.comparison, project.comparison) &&
    (!before.overlap_observations || project.overlap_observations === true) &&
    (!before.collect_failures || project.collect_failures === true) &&
    before.checks.every((command) => includes(project.checks, command))
  );
}

function keepsAgents(
  task: Task,
  pinned: Pinned,
  config: Config,
  used: readonly ProviderName[] | undefined,
): boolean {
  if (used === undefined) return stands(task, config, (stage) => fixedAssignment(pinned, stage));
  const permitted = permittedProviders(task, pinned, config);
  return used.length === 0 ? permitted.length > 0 : used.every((provider) => permitted.includes(provider));
}

/**
 * The providers whose accepted results a task relies on, and those that work on
 * it right now. One that has only failed is not among them. Undefined if the
 * task was accepted without these records.
 */
export function usedProviders({
  attempts,
  active,
  peers = [],
  development,
}: Pick<Task, 'attempts' | 'active' | 'peers' | 'development'>): ProviderName[] | undefined {
  if (attempts === undefined) return undefined;
  // A new work confirmation fixes the providers again. Old usage and source permissions remain in force.
  const accepted = attempts.filter(
    ({ code, revision }) => code === undefined && (!development || revision > development.revision),
  );
  const providers = [...accepted, active, ...peers].flatMap((attempt) => attempt?.agent?.provider ?? []);
  return [...new Set(providers)];
}

/**
 * The providers that may work on a task now, in the order to try them. All of
 * them were fixed at intake, and the settings in force still permit them for
 * every stage. The one that has succeeded last comes first. It says nothing about
 * prohibitions of a single CLI, which `canTakeOver` compares.
 */
export function permittedProviders(task: Task, pinned: Pinned, config: Config): ProviderName[] {
  const { roles, alternates = {} } = pinned;
  const fixed = [roles, alternates].flatMap((agents) =>
    Object.values(agents).flatMap((assignment) => assignment?.agent.provider ?? []),
  );
  const recent = task.attempts?.findLast(({ code, assigned }) => code === undefined && !assigned)?.agent
    .provider;
  return [...new Set(fixed)]
    .filter((provider) => stands(task, config, (stage) => fixedAssignment(pinned, stage, provider)))
    .sort((a, b) => Number(b === recent) - Number(a === recent));
}

/** The agent that was fixed for a stage. Without a provider, it is the one that the task starts with. */
export function fixedAssignment(
  { roles, alternates = {} }: Pick<Pinned, 'roles' | 'alternates'>,
  stage: Stage,
  provider?: ProviderName,
): Assignment | undefined {
  // Dividing the rest of the work is up to the orchestrator as well.
  const name = stage === 'replan' ? 'decide' : stage;
  if (provider === undefined) return roles[name];
  return [roles[name], alternates[name]].find((assignment) => assignment?.agent.provider === provider);
}

/** Whether the settings in force still grant the agent of every stage that the task can reach. */
function stands(
  { agent_names: names }: Task,
  config: Config,
  assignmentOf: (stage: Stage) => Assignment | undefined,
): boolean {
  return (Object.keys(names) as Stage[]).every((stage) =>
    agentStands(config, names[stage], assignmentOf(stage)),
  );
}

/**
 * The project and the backend of a task under the current settings. Undefined
 * if they, or the environment of the task, are no longer the granted ones.
 */
export function currentGrant(task: Task, pinned: Pinned, settings: CurrentSettings): Grant | undefined {
  const { config } = settings;
  const { environment: preparation, input, stage } = task;
  const backend = lookup(config.backends ?? {}, input.backend);
  const project = currentProject(task, pinned, settings);
  if (project === undefined || backend === undefined) return undefined;
  const target = fixedTarget(task, pinned);
  if (pinned.environment === undefined) {
    // An answer runs nothing of the project. Any other work must not leave out its environments.
    const { environments = [] } = project;
    const needed = stage !== 'respond' && (target !== undefined || environments.length > 0);
    if (needed || preparation !== undefined || input.environment) return undefined;
    return { project, backend: { ...backend, image: baseImage(pinned, input.backend, backend, config) } };
  }

  const name = input.environment ?? '';
  if (preparation?.name !== name || !offers(name, project, pinned, target)) return undefined;
  const { environment } = resolveEnvironment(config, name, input.backend);
  if (environment === undefined || !sameEnvironment(environment, pinned.environment)) return undefined;
  if (pinned.backend.image !== preparation.image) return undefined;
  // Until an environment is chosen, the base image runs instead, so that one has to be granted as well.
  if (stage === 'choose' && baseImage(pinned, input.backend, backend, config) !== preparation.image) {
    return undefined;
  }
  const selected = target?.features ? { ...target, checks: project.checks } : target;
  const checks = selected === undefined ? project.checks : selectedChecks(selected, environment);
  if (checks === undefined) return undefined;
  const offered = applyEnvironment({ ...project, checks }, environment);
  return {
    // Last, so that the checks fixed at intake keep their positions.
    project: applyEnvironment(offered, { checks: addedChecks(task, pinned, target, settings) }),
    backend: { ...backend, image: preparation.image },
  };
}

/**
 * The checks that the operator has added for accepted tasks on this target. They
 * replace neither the permission nor the environment, which the caller confirms.
 * A task only runs them after a recheck, and from then on it depends on them.
 */
function addedChecks(
  { input }: Task,
  { definition }: Pinned,
  target: TargetDefinition | undefined,
  { config, git }: CurrentSettings,
): string[][] {
  if (definition === undefined || target === undefined || git === undefined) return [];
  const targets = lookup(config.git_access?.added_checks ?? {}, input.project) ?? {};
  const added = lookup(targets, input.target ?? '');
  if (added === undefined) return [];
  // Either name can stand for something else by now, and then the checks were meant for that.
  const meant =
    git.sameRepository(added.url, definition.url) && git.sameRepository(added.repository, target.repository);
  return meant ? added.checks : [];
}

/**
 * The checks that a target selects, if the environment offers all of them. The
 * commands come from Git, so nothing but the settings makes them safe to run.
 */
export function selectedChecks(
  { checks: selected = [] }: TargetDefinition,
  { checks = [], selectable_checks: selectable = [] }: Environment,
): string[][] | undefined {
  const offered = [...checks, ...selectable];
  return selected.every((command) => includes(offered, command)) ? selected : undefined;
}

/** The definition of a registered project can only narrow the list of the operator. */
function offers(
  name: string,
  { environments = [] }: PinnedProject,
  { definition }: Pinned,
  target: TargetDefinition | undefined,
): boolean {
  if (definition === undefined) return environments.includes(name);
  return target !== undefined && (target.environments?.includes(name) ?? true);
}

/**
 * The image that the settings in force register for the stages without an
 * environment. Only a definition can name another one than that of the backend.
 */
function baseImage(
  { definition }: Pinned,
  backendName: string,
  { image }: Pick<Backend, 'image'>,
  config: Config,
): string {
  if (definition === undefined) return image;
  const { base_environment: name } = definition.definition;
  if (name === defaultBaseEnvironment && !Object.hasOwn(config.environments ?? {}, name)) return image;
  const { environment } = resolveEnvironment(config, name, backendName);
  // No backend uses an empty image, so a withdrawn environment never matches the fixed one.
  return environment?.image ?? '';
}

/**
 * Whether the grant behind a fixed agent is still in force. The provider and
 * the connection must be the same, whichever provider new tasks start with.
 * Another model or effort is only accepted between two shipped agents of the
 * role, which is what an update changes.
 */
export function agentStands(
  { agents, alternates = {}, providers }: Pick<Config, 'agents' | 'alternates' | 'providers'>,
  name: string | undefined,
  assignment: Assignment | undefined,
  shipped: ShippedAgents = shippedAgents,
): boolean {
  if (name === undefined || assignment === undefined) return false;
  const { agent, auth } = assignment;
  const offered = [lookup(agents, name), lookup(alternates, name)];
  const now = offered.find((item) => item?.provider === agent.provider);
  const connection = lookup(providers, agent.provider);
  if (now === undefined || connection === undefined || !same(connection.auth, auth)) return false;
  const known = lookup(shipped, name) ?? [];
  const listed = (wanted: Agent): boolean => known.some((item) => same(item, wanted));
  return same(now, agent) || (listed(now) && listed(agent));
}

/** Whether a project can measure its behavior with this command. */
export function validComparison({ command, input }: Comparison): boolean {
  return comparisonCommand(command) && short(input, 1600);
}

function keepsComparison(before: Comparison | undefined, now: Comparison | undefined): boolean {
  if (before === undefined) return true;
  return now !== undefined && validComparison(now) && same(before, now);
}

function selectable(
  name: string,
  registered: Readonly<Record<string, unknown>> = {},
  granted: readonly string[] = [],
): boolean {
  return Object.hasOwn(registered, name) && (granted.length === 0 || granted.includes(name));
}
