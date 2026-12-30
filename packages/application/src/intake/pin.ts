import type { Config, Environment } from '@sacty/contracts/config';
import type { Option } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type { Assignment, Pinned, Selection, Task } from '@sacty/contracts/task';
import { compact } from '@sacty/domain/input/fields';
import { lookup } from '@sacty/domain/policy/shape';
import { applyEnvironment } from '@sacty/domain/project';

import { ApplicationError } from '../errors.js';
import type { Environments, Place } from './environments.js';
import type { Start } from './start.js';

/** The first stage, and whether the orchestrator chooses an environment before it. */
export interface Route {
  stage: Stage;
  choosing: boolean;
}

/**
 * Fixes the settings of a task. Before a choice, every option is fixed as well,
 * so that the choice cannot bring in anything that was changed after intake.
 */
export function fixSettings(
  config: Config,
  { project, backend }: Place,
  { base, rules, environments }: Start,
  { stage, choosing }: Route,
  agents: Task['agent_names'],
): Pinned {
  const option = environments?.options.at(0);
  const environment = option && environmentOf(config, option);
  const roles = Object.entries(agents).map(([name, agent]) => [name, assignmentOf(config, agent)] as const);
  return compact<Pinned>({
    selection: choosing && environments ? fixOptions(config, environments, stage, project.checks) : undefined,
    environment,
    versions: rules.versions,
    project: { ...(environment ? applyEnvironment(project, environment) : project), pages: undefined },
    reserved_dirs: base.reserved_dirs,
    // Until the choice has been made, only the image of the backend is certain.
    backend: { ...backend, image: choosing || !environment ? backend.image : environment.image },
    context: rules.stages,
    roles: Object.fromEntries(roles),
    timeout: config.defaults.timeout_seconds,
  });
}

function fixOptions(
  config: Config,
  { options, contexts }: Environments,
  then: Stage,
  checks: string[][],
): Selection {
  const profiles = options.map((option) => [option.name, environmentOf(config, option)] as const);
  return { then, choices: options, profiles: Object.fromEntries(profiles), contexts, checks };
}

function environmentOf({ environments = {} }: Config, { name }: Option): Environment {
  const environment = lookup(environments, name);
  if (environment === undefined) throw new ApplicationError('settings');
  return environment;
}

/** The names of the agents for the stages that the task can reach from its first one. */
export function assignAgents({ defaults }: Config, { stage, choosing }: Route): Task['agent_names'] {
  const { agent, plan_agent, review_agent, orchestrator } = defaults;
  const names: Task['agent_names'] = { plan: plan_agent, implement: agent, review: review_agent };
  if (!orchestrator) return names;
  names.observe = review_agent;
  names.decide = orchestrator;
  if (stage === 'respond') names.respond = orchestrator;
  if (choosing) names.choose = orchestrator;
  return names;
}

function assignmentOf({ agents, providers }: Config, name: string): Assignment {
  const agent = lookup(agents, name);
  const provider = agent && lookup(providers, agent.provider);
  if (agent === undefined || provider === undefined) throw new ApplicationError('settings');
  return { agent, auth: provider.auth };
}
