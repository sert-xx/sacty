/**
 * Which provider does the next work of a task, and when the other one takes
 * over. Every answer follows from the fixed agents, the settings in force and
 * the records of the attempts, so that a restart cannot change it. Nothing here
 * counts a repair or a retry, and nothing touches an approval.
 */
import type { Agent, Bundle, Config, Material, ProviderName } from '@sacty/contracts/config';
import { Outage, type Problem } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type { AttemptRecord, Pinned, Task } from '@sacty/contracts/task';

import { canTakeOver } from './job/start.js';
import { fixedAssignment, permittedProviders, usedProviders } from './project.js';

/** What stays the same if another provider does it. Never a verification, which has no agent. */
export type Work = Pick<AttemptRecord, 'stage' | 'digest' | 'lens' | 'part'>;

/** The problem tells why nobody can go on, and what has to happen before a retry. */
export type Choice = { provider: ProviderName } | { problem: Problem };

export const cliNames: Readonly<Record<ProviderName, string>> = { claude: 'Claude Code', codex: 'Codex' };

export const noGuidance: Material = { rules: [], skills: {} };
/** The stages that follow the rules of another one. */
const guides: Partial<Record<Stage, Stage>> = { observe: 'review', replan: 'plan' };

/**
 * What people read about each outage, after the name of the CLI, and who can end
 * it. An accepted task keeps its image and its reference to the login, so no
 * remedy may lead people to change one of them and to retry.
 */
const explanations: Readonly<Record<Outage, { state: string; remedy: string }>> = {
  provider_missing: {
    state: 'は実行環境に入っていません',
    remedy:
      '運用者が、実行環境のイメージを確認してください。別のイメージに替えた場合は、再試行ではなく新しい依頼が必要です',
  },
  provider_auth: {
    state: 'は認証を使えません',
    remedy: '運用者が、登録済みの参照先にあるログインか鍵を更新してください',
  },
  provider_model: {
    state: 'は指定のモデルを使えません',
    remedy: '運用者が、契約で使えるモデルかを確認してください',
  },
  provider_quota: {
    state: 'は利用上限に達しています',
    remedy: '上限の解除を待つか、運用者が契約を確認してください',
  },
};

/**
 * Replaces the text about a login if the CLI was never started. Then no provider
 * has refused it: it could not be read, or what was read is no login. The two
 * are not told apart.
 */
const unreadLogin: (typeof explanations)[Outage] = {
  state: 'の認証情報を用意できず、この試行では AI に何も送信していません',
  remedy:
    '保管先の一時的な不調でも起きます。運用者が、登録済みの参照先を読めるかを先に確かめ、ログインか鍵に不備があるときだけ更新してください',
};

/**
 * Whether the attempt has proven that its provider cannot be used. If its result
 * was never received, nobody knows what it has done, whatever its code says.
 */
export function isOutage({ code, usage }: AttemptRecord): boolean {
  return outageOf(code) !== undefined && usage.status !== 'unobserved';
}

/**
 * Selects the provider for a work: the one that has succeeded last, or else the
 * one that the task starts with. Each can be found unavailable once for the same
 * work, until a person hands the task back.
 */
export function chooseProvider(task: Task, work: Work, pinned: Pinned, config: Config): Choice {
  const start = fixedAssignment(pinned, work.stage)?.agent.provider;
  const failures = outages(task, work);
  const failed = failures.map(({ agent }) => agent.provider);
  const left = permittedProviders(task, pinned, config).filter(
    // Without records, nobody could tell that a provider has already been tried.
    (provider) => !failed.includes(provider) && (task.attempts !== undefined || provider === start),
  );
  const preference = work.stage === 'verify' ? undefined : task.preferences?.[work.stage];
  if (preference && !failed.includes(preference.provider)) {
    // Removing permission for the chosen connection must not silently re-route a pending decision.
    if (!left.includes(preference.provider))
      return {
        problem: {
          code: 'providers_unavailable',
          message: '選んだ担当を現在の設定で利用できません。担当と送信先を確認してください。',
        },
      };
    left.sort((a, b) => Number(b === preference.provider) - Number(a === preference.provider));
  }
  const replaced = start === undefined ? failed : [start, ...failed];
  const provider = left.find((next) => replaced.every((from) => keepsRules(pinned, work.stage, from, next)));
  return provider === undefined ? { problem: unavailable(failures, left) } : { provider };
}

/**
 * Selects one provider for works that would run at the same time, because they
 * share an environment. Works that need the other provider wait for the next
 * reservation. If one of them has no provider left, none is started: the results
 * so far are kept, and the others would most likely fail as well.
 */
export function assignTogether<T extends Work>(
  task: Task,
  works: readonly T[],
  pinned: Pinned,
  config: Config,
): { provider: ProviderName; works: T[] } | { problem: Problem } {
  let provider: ProviderName | undefined;
  const together: T[] = [];
  for (const work of works) {
    const choice = chooseProvider(task, work, pinned, config);
    if ('problem' in choice) return choice;
    provider ??= choice.provider;
    if (choice.provider === provider) together.push(work);
  }
  if (provider === undefined) throw new TypeError('予約する作業がありません');
  return { provider, works: together };
}

/** The guidance that an agent follows in a stage. The choice of an environment has none. */
export function guidanceOf(stages: Bundle, stage: Stage): Material {
  return stages[guides[stage] ?? stage] ?? noGuidance;
}

/**
 * Whether `next` can do a stage and keep every prohibition that would have
 * applied to `from`. The preview of a project asks this as well, so that it
 * announces exactly the handovers that a task refuses.
 */
export function keepsProhibitions(stages: Bundle, stage: Stage, from: Agent, next: Agent): boolean {
  return canTakeOver({ agent: from, stage, context: guidanceOf(stages, stage) }, next);
}

/**
 * Whether the shared environment can still hold files or a login of another
 * provider. Remove it before the next attempt. The answer is only right if every
 * attempt that has run there has its record.
 */
export function needsFreshSpace(
  { attempts = [], workspace }: Pick<Task, 'attempts' | 'workspace'>,
  provider: ProviderName,
): boolean {
  const last = attempts.at(-1);
  return workspace !== undefined && last !== undefined && last.agent.provider !== provider;
}

/**
 * The providers that have to stay permitted while the task goes on. A running
 * attempt that names no agent works with the one that its stage starts with.
 * Undefined if the task was accepted without records.
 */
export function reliedProviders(task: Task, pinned: Pinned): ProviderName[] | undefined {
  const used = usedProviders(task);
  if (used === undefined) return undefined;
  const { active, peers = [] } = task;
  const unnamed = [active, ...peers].flatMap((attempt) => {
    if (attempt === undefined || attempt.agent !== undefined) return [];
    return fixedAssignment(pinned, attempt.spec.stage)?.agent.provider ?? [];
  });
  return [...new Set([...used, ...unnamed])];
}

/**
 * The provider whose agent has completed the current version. A version has the
 * ID of its attempt. A repeated publication has to find the same commit, so this
 * only depends on what is fixed by then. Without any record, nobody has taken
 * over. If only this record is missing, no provider is named, because it might
 * be the wrong one.
 */
export function versionAuthor(
  { attempts = [], candidate }: Pick<Task, 'attempts' | 'candidate'>,
  { roles }: Pick<Pinned, 'roles'>,
): ProviderName | undefined {
  if (attempts.length === 0) return roles.implement?.agent.provider;
  return attempts.find(({ id }) => id === candidate?.id)?.agent.provider;
}

/** Tells why the work goes on with another provider. An expired login needs somebody even then. */
export function describeHandover(record: AttemptRecord, next: ProviderName): string {
  const explanation = explain(record);
  if (explanation === undefined) throw new TypeError('利用不能を確認できない試行です');
  const { state, remedy } = explanation;
  const change = `${cliNames[record.agent.provider]} ${state}。同じ工程を ${cliNames[next]} で続けます。`;
  return outageOf(record.code) === Outage.auth ? `${change}${remedy}。` : change;
}

/** Undefined if the attempt proves no outage. */
function explain({ code, usage }: AttemptRecord): (typeof explanations)[Outage] | undefined {
  const outage = outageOf(code);
  if (outage === Outage.auth && usage.status === 'unstarted') return unreadLogin;
  return outage && explanations[outage];
}

/** The records that keep a provider from another try at the same work. */
function outages({ attempts = [], renewed = 0, preferences }: Task, work: Work): AttemptRecord[] {
  const preference = work.stage === 'verify' ? undefined : preferences?.[work.stage];
  const since = Math.max(renewed, preference?.revision ?? 0);
  return attempts.filter(
    (record) =>
      record.revision > since &&
      record.stage === work.stage &&
      record.digest === work.digest &&
      record.lens === work.lens &&
      record.part === work.part &&
      isOutage(record),
  );
}

function outageOf(code: string | undefined): Outage | undefined {
  return Object.values(Outage).find((outage) => outage === code);
}

/** An agent that was not fixed at intake never takes over. */
export function keepsRules(pinned: Pinned, stage: Stage, from: ProviderName, next: ProviderName): boolean {
  if (from === next) return true;
  const agent = fixedAssignment(pinned, stage, from)?.agent;
  const successor = fixedAssignment(pinned, stage, next)?.agent;
  if (agent === undefined || successor === undefined) return false;
  return keepsProhibitions(pinned.context, stage, agent, successor);
}

/** `left` are the providers that could be used, but not without losing a prohibition. */
function unavailable(failures: readonly AttemptRecord[], left: readonly ProviderName[]): Problem {
  const sentences = failures.flatMap((record) => {
    const explanation = explain(record);
    if (explanation === undefined) return [];
    return [`${cliNames[record.agent.provider]} ${explanation.state}。${explanation.remedy}。`];
  });
  for (const provider of left) {
    sentences.push(
      `${cliNames[provider]} では、この工程で規約の禁止を同じように守れると確認できないため、引き継ぎません。`,
    );
  }
  // Its remedy can end in a new request, so the advice to retry must not seem to include that case.
  const missing = failures.some(({ code }) => outageOf(code) === Outage.missing);
  const condition = missing ? 'イメージを替えない場合は、' : '';
  return {
    code: 'providers_unavailable',
    message: `この工程を続けられる AI がありません。${sentences.join('')}${condition}使える状態に戻してから再試行してください。完了済みの成果は残り、同じ工程から続けます。`,
  };
}
