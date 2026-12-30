import { AgentRole } from '@sacty/contracts/config';
import type { Agent, AgentDefaults, Config, ProviderName } from '@sacty/contracts/config';

/** The only place that maps a provider and a role to a model. */
const builtin: Readonly<Record<ProviderName, Readonly<Record<AgentRole, Readonly<Agent>>>>> = {
  codex: {
    lead: { provider: 'codex', model: 'gpt-6.1-sol', reasoning_effort: 'medium' },
    author: { provider: 'codex', model: 'gpt-6.1-terra', reasoning_effort: 'medium' },
    reviewer: { provider: 'codex', model: 'gpt-6.1-terra', reasoning_effort: 'medium' },
    gather: { provider: 'codex', model: 'gpt-6-luna', reasoning_effort: 'medium' },
  },
  claude: {
    lead: { provider: 'claude', model: 'claude-opus-5-6', reasoning_effort: 'xhigh' },
    author: { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
    reviewer: { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
    gather: { provider: 'claude', model: 'claude-sonnet-5-6', reasoning_effort: 'medium' },
  },
};

const unknownProvider = '内蔵の担当を使える接続先は claude または codex です';

function isProvider(name: string): name is ProviderName {
  return Object.hasOwn(builtin, name);
}

function isRole(name: string): name is AgentRole {
  return Object.hasOwn(AgentRole, name);
}

/** Resolves one role for an explicitly chosen provider. */
export function builtinAgent(provider: string, role: string): Agent {
  if (!isProvider(provider)) throw new Error(unknownProvider);
  if (!isRole(role)) throw new Error('内蔵の担当にない役割です');
  return { ...builtin[provider][role] };
}

/** Every role for the connected provider. Codex is preferred over Claude Code. */
export function builtinAgents(providers: Readonly<Config['providers']>): Record<AgentRole, Agent> {
  const names = Object.keys(providers);
  if (names.length === 0) throw new Error('providers に claude または codex の接続が必要です');
  if (!names.every(isProvider)) throw new Error(unknownProvider);
  return structuredClone(builtin[names.includes('codex') ? 'codex' : 'claude']);
}

/**
 * The agents and their assignment for resolved settings. The providers are the
 * only input, so that no setting can replace an agent or a model.
 */
export function useBuiltinAgents(
  providers: Readonly<Config['providers']>,
  orchestrated: boolean,
): { agents: Record<AgentRole, Agent>; defaults: AgentDefaults } {
  const defaults: AgentDefaults = {
    agent: AgentRole.author,
    plan_agent: AgentRole.lead,
    review_agent: AgentRole.reviewer,
  };
  if (orchestrated) defaults.orchestrator = AgentRole.lead;
  return { agents: builtinAgents(providers), defaults };
}
