/**
 * Tells people, before any work, what the prohibitions of a project mean for the
 * CLI that starts and for the one that may take over. A conflict is no fault of
 * the login or the provider, so nothing here selects another CLI.
 */
import type { Agent, Bundle, Config, ProviderName } from '@sacty/contracts/config';
import type { Stage } from '@sacty/contracts/policy';
import type { Pinned, ProjectStop } from '@sacty/contracts/task';
import { projectAdvice } from '@sacty/domain/job/prohibitions';
import { startProblems } from '@sacty/domain/job/start';
import { lookup } from '@sacty/domain/policy/shape';
import { cliNames, guidanceOf, keepsProhibitions } from '@sacty/domain/switching';

import { ApplicationError } from './errors.js';

type Fixed = Pick<Pinned, 'context' | 'roles'>;

/** The stages that a request can start with, in words that a person would use. */
const work = { respond: '相談と調査', plan: '開発の提案', implement: '実装' };
const starts = ['respond', 'plan', 'implement'] as const;
/** Every stage with rules of its own. The others follow one of these. */
const guided = { ...work, review: 'レビュー', decide: '総合判断' };
const guidedStages = [...starts, 'review', 'decide'] as const;

/** The reasons that one message lists. The rest follows once these are corrected. */
const maxReasons = 3;
const recheck = '規約の Git で禁止を見直して push した後、この依頼で作業条件を再確認してください';

/**
 * Refuses a request whose first stage could not start. A later stage is only a
 * matter of a notice, because nobody has asked for it yet.
 */
export function confirmStart({ context, roles }: Fixed, stage: Stage, next: 'new' | 'recheck' = 'new'): void {
  const name = lookup(work, stage);
  const agent = roles[stage]?.agent;
  const reasons = conflicts(context, stage, agent);
  if (name === undefined || agent === undefined || reasons === undefined) return;
  const advice = projectAdvice(
    reasons,
    next === 'recheck' ? recheck : '規約の Git で禁止を見直して push し、もう一度依頼してください',
  );
  throw new ApplicationError('scope', `${refusal(agent, name)}。${reasons.join('')}${advice}`);
}

/** Tells that a proposal can be made, but not carried out with the rules that were fixed for it. */
export function implementationNotice(
  { context, roles }: Fixed,
  next: 'new' | 'recheck' = 'new',
): string | undefined {
  const agent = roles.implement?.agent;
  const reasons = conflicts(context, 'implement', agent);
  if (agent === undefined || reasons === undefined) return undefined;
  const advice = projectAdvice(
    reasons,
    next === 'recheck'
      ? recheck
      : '実装まで進めるには、規約の Git で禁止を見直して push し、新しく依頼してください',
  );
  return `提案は作れますが、${refusal(agent, work.implement)}。${reasons.join('')}${advice}`;
}

/** What a preview says about the CLIs that new requests would use. */
export interface Fit {
  stops: ProjectStop[];
  /** The most important one first. The first sentence of each makes sense alone. */
  notes: string[];
}

/** Empty without a login, because no CLI is known then. */
export function describeFit({ agents, alternates = {}, defaults }: Config, stages: Bundle): Fit {
  // All roles use the same CLI, so any of them tells which one it is.
  const agent = lookup(agents, defaults.agent);
  if (agent === undefined) return { stops: [], notes: [] };
  const successor = lookup(alternates, defaults.agent);

  const blocked = new Map<string, { reasons: string[]; names: string[] }>();
  for (const stage of starts) {
    const reasons = conflicts(stages, stage, agent);
    if (reasons !== undefined) {
      const key = reasons.join('');
      const names = blocked.get(key)?.names ?? [];
      blocked.set(key, { reasons, names: [...names, work[stage]] });
    }
  }
  const stops = [...blocked.values()].map(({ names, reasons }) => ({
    message: `${refusal(agent, names.join('、'))}。${projectAdvice(reasons, '必要なら、規約の Git で禁止を見直して push してください')}`,
    reasons,
  }));

  const notes = successor === undefined ? [] : describeHolds(stages, agent, successor);
  const used = cliNames[agent.provider];
  const unused = countUnused(stages, agent.provider);
  if (unused > 0) {
    const other = cliNames[agent.provider === 'claude' ? 'codex' : 'claude'];
    const scope =
      successor === undefined
        ? `使う CLI（${used}）には適用しません`
        : `${used} が担当する間は適用しません。${other} が引き継いだ工程では適用します${describeReturn(stages, agent, successor)}`;
    notes.push(
      `${other} 用の禁止 ${unused} 件は、${scope}。${used} でも必要な制限は実行環境で設定してください`,
    );
  }
  return { stops, notes };
}

/**
 * Tells where a task waits if its first CLI cannot be used, although the other
 * one is connected. A stage that the first one cannot even start is a stop.
 */
function describeHolds(stages: Bundle, agent: Agent, successor: Agent): string[] {
  const held = guidedStages.filter(
    (stage) =>
      conflicts(stages, stage, agent) === undefined && !keepsProhibitions(stages, stage, agent, successor),
  );
  if (held.length === 0) return [];
  const where = nameStages(held);
  const used = cliNames[agent.provider];
  const other = cliNames[successor.provider];
  const reasons = [...new Set(held.flatMap((stage) => conflicts(stages, stage, successor) ?? []))];
  const remedy =
    reasons.length > 0 ? `${other} 用の禁止を見直して` : `${used} 用と同じ禁止を ${other} 用にも書いて`;
  const advice = projectAdvice(reasons, `引き継げるようにするには、規約の Git で ${remedy} push してください`);
  return [
    `${where}では、${used} が利用上限や認証切れなどで使えなくなっても、${other} に引き継がず保留にします。規約の禁止を ${other} で同じように守れると確認できないためです。${reasons.join('')}${advice}`,
  ];
}

/**
 * Tells where a task waits once the successor cannot be used either, although
 * the first CLI could go on by then. Continues the sentences about the rules of
 * the successor, because only these can keep the work from going back.
 */
function describeReturn(stages: Bundle, agent: Agent, successor: Agent): string {
  const held = guidedStages.filter(
    (stage) =>
      conflicts(stages, stage, agent) === undefined &&
      keepsProhibitions(stages, stage, agent, successor) &&
      !keepsProhibitions(stages, stage, successor, agent),
  );
  if (held.length === 0) return '';
  const used = cliNames[agent.provider];
  const other = cliNames[successor.provider];
  return `。その後 ${other} も使えなくなると、${nameStages(held)}では ${used} に戻さず保留にします。${other} 用の禁止を ${used} で同じように守れると確認できないためです`;
}

function nameStages(held: readonly (keyof typeof guided)[]): string {
  if (held.length === guidedStages.length) return '環境の選定以外';
  return held.map((stage) => guided[stage]).join('、');
}

function refusal({ provider }: Agent, name: string): string {
  return `規約の禁止を守れないため、使う CLI（${cliNames[provider]}）では${name}を始められません`;
}

/** Each reason ends its own sentence. Undefined instead of an empty list. */
function conflicts(stages: Bundle, stage: Stage, agent: Agent | undefined): string[] | undefined {
  if (agent === undefined) return undefined;
  const problems = startProblems({ agent, context: guidanceOf(stages, stage), stage });
  if (problems.length === 0) return undefined;
  const more = problems.length - maxReasons;
  return [...problems.slice(0, maxReasons), ...(more > 0 ? [`ほか ${more} 件。`] : [])];
}

/** Counts each prohibition once, because the same rules usually apply to every stage. */
function countUnused(stages: Bundle, used: ProviderName): number {
  const denials = Object.values(stages).flatMap((material) => material?.denials ?? []);
  const others = denials.filter(({ provider }) => provider !== used);
  return new Set(others.map((denial) => JSON.stringify(denial))).size;
}
