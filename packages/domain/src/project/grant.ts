import type { Agent, Backend, Comparison, Config } from '@sacty/contracts/config';
import type { Stage } from '@sacty/contracts/policy';
import type { Assignment, Pinned, PinnedProject, Task } from '@sacty/contracts/task';

import { comparisonCommand } from '../job/commands.js';
import { lookup } from '../policy/shape.js';
import { short } from '../policy/text.js';
import { includes, same } from './compare.js';
import { applyEnvironment } from './environment.js';
import { readable, within } from './scope.js';

type ShippedAgents = Readonly<Record<string, readonly Agent[]>>;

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
const shippedAgents: ShippedAgents = {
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
};

/**
 * Whether the settings in force still permit everything that was fixed at
 * intake. The fixed settings are evidence, not a permission. New defaults do
 * not affect an accepted task, but a withdrawn grant stops its next step.
 */
export function allowed(
  task: Task,
  pinned: Pinned,
  { config, revision }: { config: Config; revision: number },
): boolean {
  // Settings without revisions cannot vouch for a revision from another source.
  if (revision === 0 && (task.settings_revision ?? 0) !== 0) return false;
  const grant = currentGrant(task, pinned, config);
  if (grant === undefined) return false;
  const { backend, project } = grant;
  const { agent_names: names, input } = task;
  const { project: before, roles } = pinned;
  return (
    same(backend, pinned.backend) &&
    readable(before, project) &&
    within(input.allowed_paths, project.allowed_paths) &&
    selectable(input.context, config.contexts, project.contexts) &&
    selectable(input.backend, config.backends, project.backends) &&
    keepsComparison(before.comparison, project.comparison) &&
    (!before.overlap_observations || project.overlap_observations === true) &&
    (!before.collect_failures || project.collect_failures === true) &&
    before.checks.every((command) => includes(project.checks, command)) &&
    (Object.keys(names) as Stage[]).every((stage) => agentStands(config, names[stage], roles[stage]))
  );
}

/**
 * The project and the backend of a task under the current settings. Undefined
 * if they, or the environment of the task, are no longer the granted ones.
 */
export function currentGrant(task: Task, pinned: Pinned, config: Config): Grant | undefined {
  const { environment: preparation, input } = task;
  const registered = lookup(config.projects, input.project);
  const backend = lookup(config.backends ?? {}, input.backend);
  if (registered === undefined || backend === undefined) return undefined;
  const project: PinnedProject = { ...registered, pages: undefined };
  const granted = project.environments ?? [];
  if (pinned.environment === undefined) {
    const unused = preparation === undefined && !input.environment && granted.length === 0;
    return unused ? { project, backend } : undefined;
  }

  const name = input.environment ?? '';
  const environment = lookup(config.environments ?? {}, name);
  if (environment === undefined || preparation?.name !== name || !granted.includes(name)) return undefined;
  // The description is only text for people.
  const { description } = pinned.environment;
  if (!same({ ...environment, description }, pinned.environment)) return undefined;
  if (pinned.backend.image !== preparation.image) return undefined;
  return {
    project: applyEnvironment(project, environment),
    backend: { ...backend, image: preparation.image },
  };
}

/**
 * Whether the grant behind a fixed agent is still in force. The provider and
 * the connection must be the same. Another model or effort is only accepted
 * between two shipped agents of the role, which is what an update changes.
 */
export function agentStands(
  { agents, providers }: Pick<Config, 'agents' | 'providers'>,
  name: string | undefined,
  assignment: Assignment | undefined,
  shipped: ShippedAgents = shippedAgents,
): boolean {
  const now = name === undefined ? undefined : lookup(agents, name);
  if (name === undefined || now === undefined || assignment === undefined) return false;
  const { agent, auth } = assignment;
  const connection = lookup(providers, now.provider);
  if (now.provider !== agent.provider || connection === undefined || !same(connection.auth, auth)) return false;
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
