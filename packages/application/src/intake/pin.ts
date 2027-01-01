import { AgentRole } from '@sacty/contracts/config';
import type { Backend, Config, Environment } from '@sacty/contracts/config';
import type { Option } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type { Assignment, Pinned, Selection, Task } from '@sacty/contracts/task';
import { compact } from '@sacty/domain/input/fields';
import { lookup } from '@sacty/domain/policy/shape';
import { applyEnvironment, incompatibility } from '@sacty/domain/project';

import { ApplicationError } from '../errors.js';
import type { Environments, Place } from './environments.js';
import type { Start } from './start.js';

/** The first stage, and whether an agent chooses an environment before it. */
export interface Route {
  stage: Stage;
  choosing: boolean;
}

/**
 * Fixes the settings of a task. Before a choice, every option is fixed as well,
 * so that the choice cannot bring in anything that was changed after intake.
 * The rules, their versions and their origins come from the same snapshot.
 */
export function fixSettings(
  config: Config,
  place: Place,
  { base, rules, environments }: Start,
  { stage, choosing }: Route,
  agents: Task['agent_names'],
): Pinned {
  const { project, backend, registered } = place;
  const option = environments?.options.at(0);
  const environment = option && environments && profileOf(environments, option);
  const { alternates, providers } = config;
  const assign = (known: Config['agents']): Pinned['roles'] =>
    Object.fromEntries(
      Object.entries(agents).map(([name, agent]) => [name, assignmentOf(known, providers, agent)]),
    );
  return compact<Pinned>({
    selection: choosing && environments ? fixOptions(environments, stage, project.checks) : undefined,
    environment,
    versions: rules.versions,
    context_record: rules.record,
    context_origins: rules.origins,
    context_anonymous: rules.anonymous,
    definition: registered?.definition,
    project: { ...(environment ? applyEnvironment(project, environment) : project), pages: undefined },
    reserved_dirs: base.reserved_dirs,
    // Until the choice has been made, only the image of the backend is certain.
    backend: choosing || !environment ? baseBackend(place) : { ...backend, image: environment.image },
    context: rules.stages,
    roles: assign(config.agents),
    alternates: alternates && assign(alternates),
    timeout: config.defaults.timeout_seconds,
  });
}

/**
 * The backend with the base image. Only the local Docker can fix the content of
 * a tag before the first run. Anywhere else, a registered project needs a digest
 * instead. A project of the settings file may still use a tag, without that proof.
 */
function baseBackend({ backend, backend_name, registered }: Place): Backend {
  if (registered === undefined || incompatibility(backend, backend) === undefined) return backend;
  const { base_environment: name } = registered.definition.definition;
  throw new ApplicationError(
    'scope',
    `実行先 ${backend_name} の基本環境 ${name} は、イメージの内容を固定できません。運用者が、レジストリの @sha256 ダイジェストで登録してください`,
  );
}

function fixOptions(environments: Environments, then: Stage, checks: string[][]): Selection {
  const { options, contexts } = environments;
  const profiles = options.map((option) => [option.name, profileOf(environments, option)] as const);
  return { then, choices: options, profiles: Object.fromEntries(profiles), contexts, checks };
}

/** Already holds the image for the backend of the task, unlike the settings themselves. */
function profileOf({ profiles }: Environments, { name }: Option): Environment {
  const environment = lookup(profiles, name);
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
  // A name from a fixed list is a small task, so the orchestrator is not needed for it.
  if (choosing) names.choose = AgentRole.gather;
  return names;
}

function assignmentOf(agents: Config['agents'], providers: Config['providers'], name: string): Assignment {
  const agent = lookup(agents, name);
  const provider = agent && lookup(providers, agent.provider);
  if (agent === undefined || provider === undefined) throw new ApplicationError('settings');
  return { agent, auth: provider.auth };
}
