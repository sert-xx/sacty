/**
 * Tells people, before any work, what the prohibitions of a project mean for the
 * CLI in use. A conflict is no fault of the login or the provider, so nothing
 * here selects another CLI.
 */
import type { Agent, Bundle, Config, ProviderName } from '@sacty/contracts/config';
import type { Stage } from '@sacty/contracts/policy';
import type { Pinned } from '@sacty/contracts/task';
import { reliesOnRefusal, startProblems } from '@sacty/domain/job/start';
import { lookup } from '@sacty/domain/policy/shape';

import { ApplicationError } from './errors.js';

type Fixed = Pick<Pinned, 'context' | 'roles'>;

const cliNames: Readonly<Record<ProviderName, string>> = { claude: 'Claude Code', codex: 'Codex' };

/** The stages that a request can start with, in words that a person would use. */
const work = { respond: '相談と調査', plan: '開発の提案', implement: '実装' };
const starts = ['respond', 'plan', 'implement'] as const;

/** The reasons that one message lists. The rest follows once these are corrected. */
const maxReasons = 3;

/**
 * Refuses a request whose first stage could not start. A later stage is only a
 * matter of a notice, because nobody has asked for it yet.
 */
export function confirmStart({ context, roles }: Fixed, stage: Stage): void {
  const name = lookup(work, stage);
  const agent = roles[stage]?.agent;
  const reasons = conflicts(context, stage, agent);
  if (name === undefined || agent === undefined || reasons === undefined) return;
  throw new ApplicationError(
    'scope',
    `${refusal(agent, name)}。${reasons}規約の Git で禁止を見直して push し、もう一度依頼してください`,
  );
}

/** Tells that a proposal can be made, but not carried out with the rules that were fixed for it. */
export function implementationNotice({ context, roles }: Fixed): string | undefined {
  const agent = roles.implement?.agent;
  const reasons = conflicts(context, 'implement', agent);
  if (agent === undefined || reasons === undefined) return undefined;
  return `提案は作れますが、${refusal(agent, work.implement)}。${reasons}実装まで進めるには、規約の Git で禁止を見直して push し、新しく依頼してください`;
}

/** What a preview says about the CLI that new requests would use. Empty without a login. */
export function describeFit({ agents, defaults }: Config, stages: Bundle): string[] {
  // All roles use the same CLI, so any of them tells which one it is.
  const agent = lookup(agents, defaults.agent);
  if (agent === undefined) return [];

  const blocked = new Map<string, string[]>();
  const direct: string[] = [];
  for (const stage of starts) {
    const reasons = conflicts(stages, stage, agent);
    const context = stages[stage];
    if (reasons !== undefined) blocked.set(reasons, [...(blocked.get(reasons) ?? []), work[stage]]);
    else if (context !== undefined && reliesOnRefusal({ agent, context, stage })) direct.push(work[stage]);
  }
  const notes = [...blocked].map(
    ([reasons, names]) =>
      `${refusal(agent, names.join('、'))}。${reasons}必要なら、規約の Git で禁止を見直して push してください`,
  );
  if (direct.length > 0) {
    notes.push(
      `${direct.join('、')}では、禁止したコマンドの直接の呼び出しだけを ${cliNames[agent.provider]} が拒否します。別の書き方や、スクリプトの中の操作までは防げません`,
    );
  }

  const unused = countUnused(stages, agent.provider);
  if (unused === 0) return notes;
  const used = cliNames[agent.provider];
  const other = cliNames[agent.provider === 'claude' ? 'codex' : 'claude'];
  return [
    `使う CLI は ${used} です。${other} 用の禁止 ${unused} 件は適用しません。${used} でも必要なら、${used} 用の設定にも書いてください`,
    ...notes,
  ];
}

function refusal({ provider }: Agent, name: string): string {
  return `規約の禁止を守れないため、使う CLI（${cliNames[provider]}）では${name}を始められません`;
}

function conflicts(stages: Bundle, stage: Stage, agent: Agent | undefined): string | undefined {
  const context = stages[stage];
  if (agent === undefined || context === undefined) return undefined;
  const problems = startProblems({ agent, context, stage });
  if (problems.length === 0) return undefined;
  const more = problems.length - maxReasons;
  return [...problems.slice(0, maxReasons), ...(more > 0 ? [`ほか ${more} 件。`] : [])].join('');
}

/** Counts each prohibition once, because the same rules usually apply to every stage. */
function countUnused(stages: Bundle, used: ProviderName): number {
  const denials = Object.values(stages).flatMap((material) => material?.denials ?? []);
  const others = denials.filter(({ provider }) => provider !== used);
  return new Set(others.map((denial) => JSON.stringify(denial))).size;
}
