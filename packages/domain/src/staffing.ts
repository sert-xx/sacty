import type { Config, ProviderName } from '@sacty/contracts/config';
import { Stage } from '@sacty/contracts/policy';
import type { AgentOption, AgentStage, Reassignment, StageOptions } from '@sacty/contracts/staffing';
import type { Assignment, Pinned, Task } from '@sacty/contracts/task';
import { exact, oneOf } from './job/shape.js';
import { integer } from './policy/shape.js';
import { fixPrices } from './pricing.js';
import { fixedAssignment, permittedProviders } from './project.js';
import { keepsRules } from './switching.js';

const stages = Object.values(Stage).filter((s): s is AgentStage => s !== 'verify');
export const isReassignment = exact<Reassignment>(
  {
    revision: integer,
    stage: oneOf(...stages),
    provider: oneOf('auto', 'claude', 'codex'),
    when: oneOf('next', 'restart'),
  },
  {},
);

export function mayReassign(task: Task) {
  const post = task.external_review?.rounds.at(-1)?.publication;
  if (
    !task.attempts ||
    (task.operation && task.operation.step !== 'interpret') ||
    task.group_stopped ||
    task.bundle?.stopping ||
    task.bundle?.pending ||
    task.page_pending ||
    (task.repair_pull?.confirmed && task.repair_pull.writable) ||
    task.after ||
    task.deferred_problem ||
    task.jira_report?.status === 'sending' ||
    task.jira_report?.status === 'unknown' ||
    post?.status === 'pending' ||
    post?.status === 'unresolved'
  )
    return false;
  return ['running', 'queued', 'paused', 'proposal', 'blocked', 'ready'].includes(task.state);
}

function option(
  { agent: { provider, model }, auth }: Assignment,
  config: Config,
  backend: string,
): AgentOption {
  const info: AgentOption = { provider, auth: auth.mode, ...(model && { model }) };
  // Only describe a connection. Do not give out the route, identifiers or any credential reference.
  if (auth.mode === 'openai-compatible' && auth.base_url) info.destination = new URL(auth.base_url).host;
  if (auth.mode === 'bedrock' && auth.region) info.destination = auth.region;
  if (model && config.pricing) {
    const { models } = fixPrices(config.pricing, backend, provider);
    const entry = Object.entries(models).find(
      ([name, price]) => model === name || price.aliases?.includes(model),
    );
    if (entry) {
      const { input, output } = entry[1].rates;
      info.rates = { ...(input !== undefined && { input }), ...(output !== undefined && { output }) };
    }
  }
  return info;
}

function available(task: Task, stage: AgentStage): boolean {
  if (!task.agent_names[stage === 'replan' ? 'decide' : stage]) return false;
  if (stage === task.stage) return true;
  if (task.bundle || task.member?.role === 'reference' || task.notes_only || task.external_review) return false;
  if (stage === 'choose') return false;
  if (stage === 'review' && task.agent_names.decide) return false;
  return true;
}

/** A running group of parallel attempts is restarted only as a whole. Never interrupt a check. */
export function stageOptions(task: Task, pinned: Pinned, config: Config): StageOptions[] {
  if (!mayReassign(task)) return [];
  const allowed = permittedProviders(task, pinned, config);
  const live = [task.active, ...(task.peers ?? [])].filter((a) => a !== undefined);
  const list: StageOptions[] = [];
  for (const stage of stages) {
    const first = fixedAssignment(pinned, stage);
    if (!first || !available(task, stage)) continue;
    const current = live.find((a) => a.spec.stage === stage)?.agent?.provider;
    const preferred = task.preferences?.[stage]?.provider;
    const choices = allowed.flatMap((name: ProviderName) => {
      const pick = fixedAssignment(pinned, stage, name);
      if (
        !pick ||
        !keepsRules(pinned, stage, first.agent.provider, name) ||
        (current && !keepsRules(pinned, stage, current, name))
      )
        return [];
      return [option(pick, config, task.input.backend)];
    });
    if (choices.length < 2 && !preferred) continue;
    const restart =
      task.state === 'running' &&
      !task.unmet &&
      current &&
      task.stage === stage &&
      live.every((a) => a.spec.stage === stage && a.agent?.provider === current && !a.verify_id)
        ? live.length
        : 0;
    list.push({ stage, choices, restart, ...(preferred && { preferred }), ...(current && { current }) });
  }
  return list;
}
