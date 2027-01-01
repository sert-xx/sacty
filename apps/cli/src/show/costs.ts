/**
 * Which agents have worked on a task, and what that is worth. Every amount comes
 * from the service, and nothing is calculated here. The words and the rounding
 * are those of apps/web/src/features/detail/cost.ts.
 */
import type { Auth, ProviderName } from '@sacty/contracts/config';
import { Outage, type Usage } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import {
  ActionKind,
  type AttemptRecord,
  type CostGap,
  type CostSummary,
  type Detail,
  type PricedUsage,
  type RecordedStatus,
  type UsageRecord,
  type UsedAgent,
} from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { cliNames } from '@sacty/domain/switching';

import { row } from '../extra/output.js';
import { localTime } from './labels.js';

type Names<K extends string = string> = Readonly<Record<K, string>>;

const stageNames: Names<Stage> = {
  choose: '作業環境の選択',
  respond: '相談',
  plan: '要件・設計',
  replan: '分担の見直し',
  implement: '実装',
  verify: '検証',
  review: 'レビュー',
  observe: '観測',
  decide: '総合判断',
};
const reviewNames: Names = { acceptance: '受け入れ条件', scope: '変更範囲', maintenance: '保守性' };
const observerNames: Names = {
  acceptance: '受け入れ条件',
  scope: '委任範囲',
  maintenance: '既存の動作',
  counterexample: '比較する操作の検討',
};
export const authNames: Names<Auth['mode']> = {
  subscription: '定額契約',
  'api-key': 'API キー',
  runtime: '実行環境で設定された接続先',
  bedrock: 'Amazon Bedrock',
  'openai-compatible': '運用者が指定した OpenAI 互換の接続先',
};
/** How long a cache is kept for a short and for a long time. */
const lifetimes: Readonly<Record<ProviderName, readonly [short: string, long: string]>> = {
  codex: ['30 分', '12 時間'],
  claude: ['5 分', '1 時間'],
};
const gapNames: Names<CostGap> = {
  basis: 'この試行の単価を確認できません',
  model: 'このモデルの単価がありません',
  count: '報告のない使用量があります',
  rate: '単価のない使用量があります',
  cache_lifetime: 'キャッシュの保持時間が分からず、書き込みの額が実際より少ない可能性があります',
  long_context: '長文の割増を含まない可能性があります',
};
/** Replaces the text of the gap `model` if there is no single model that it could be about. */
const unassigned = 'どのモデルの分か分からないため、単価を選べません';
/** The runtime hides such a name itself, but one of another version or origin may not. */
const accountName = /\barn:|(?:^|\D)\d{12}(?!\d)/i;
const unpriced: Names<Exclude<RecordedStatus, 'reported'>> = {
  undetailed:
    '実行先が使用量の内訳に対応していません。運用者が Manager と Runtime の版をそろえると、次の試行から分かります',
  unreported: 'CLI が使用量を報告しませんでした',
  unobserved: '結果を受け取れないまま終わったため、使用量が分かりません',
  unstarted: 'AI は起動していません',
};
/** Why a result was not adopted. Any other reason is shown by its code. */
const reasons: Names = {
  provider_auth: '認証を使えず',
  provider_quota: '利用上限に到達',
  provider_model: '指定のモデルを使えず',
  provider_missing: 'CLI が見つからず',
  unexpected_model: '指定と違うモデルを使用',
  cli: 'CLI が失敗',
  process: 'CLI を実行できず',
  output_limit: '出力の上限で停止',
  auth: '認証を確認',
  limit: '利用上限に到達',
  turn_limit: 'ターン上限で停止',
  timeout: '時間切れ',
  invalid_output: '応答の形式を確認',
  too_large: '結果が大きく保存できず',
};
/** A task stopped because of its agent. The last three codes never lead to another provider. */
const agentStops: ReadonlySet<string> = new Set([
  'providers_unavailable',
  ...Object.values(Outage),
  'auth',
  'limit',
  'unexpected_model',
]);

const named = (names: Names, key: string): string => lookup(names, key) ?? key;

/**
 * Rounds for display only. Something above zero always keeps a digit other than
 * zero. An amount that is only a lower limit is never rounded up.
 */
export function dollars(amount: number, atLeast = false): string {
  if (amount === 0) return '$0';
  const places = Math.max(4, 1 - Math.floor(Math.log10(amount)));
  const unit = 10 ** places;
  // Without this margin, the binary form of an exact amount could lose its last digit.
  const shown = atLeast ? Math.floor(amount * unit + 1e-6) / unit : amount;
  const digits = { minimumFractionDigits: places, maximumFractionDigits: places };
  return `$${shown.toLocaleString('en-US', digits)}`;
}

/** The essentials for the overview. Nothing is added for a task without these records. */
export function costBrief(detail: Detail): string[] {
  const { cost, task } = detail;
  const lines = loginLines(detail);
  if (task.demo || cost === undefined || cost.attempts === 0) return lines;
  return [...lines, ...totalLines(cost, task.attempts), row('担当と費用の内訳', `show ${task.id} -costs`)];
}

/** Every attempt in the order of their ends, so that the last one is next to the prompt. */
export function costLines(detail: Detail): string[] {
  const { cost, task } = detail;
  const { active, attempts = [], demo, id, input, problem, usage } = task;
  const resume = resumeLines(detail);
  const lines = [row('担当と費用', input.title, id)];
  if (problem !== undefined && resume.length > 0) lines.push(problem.message, ...resume);
  lines.push(...loginLines(detail));
  if (demo) return [...lines, ...usageLines(usage), 'デモのため、費用の計算は対象外です。'];
  if (cost === undefined) {
    const missing =
      'この依頼には試行ごとの記録がありません。担当した AI と費用の内訳は、後からは分かりません。';
    return [...lines, ...usageLines(usage), missing];
  }
  const unfinished = active === undefined ? [] : ['実行中の分は、終わってから加わります。'];
  if (cost.attempts === 0) return [...lines, '終わった AI の試行は、まだありません。', ...unfinished];

  const replaced = attempts.some(({ usage: { models = [] } }) => models.some(({ overridden }) => overridden));
  const prices = replaced ? '標準 API の単価（運用者が置き換えた分を含む）' : '公開されている標準 API の単価';
  lines.push(...totalLines(cost, attempts), `${prices}で換算した額で、請求額ではありません。`);
  if (cost.subscription > 0) {
    lines.push(`定額契約の試行 ${cost.subscription} 件も同じように換算しています。契約の料金とは別です。`);
  }
  lines.push(...unfinished, '', '試行ごとの明細（終わった順。AI を使わない検証は含みません）');
  return [...lines, ...attempts.flatMap((record, i) => attemptLines(record, i + 1)), ...sourceLines(cost)];
}

/** The command that goes on, for a task that waits because its agents could not be used. */
export function resumeLines({ actions, task }: Detail): string[] {
  const { id, problem, revision } = task;
  if (problem === undefined || !agentStops.has(problem.code)) return [];
  if (!actions.includes(ActionKind.retry)) return [];
  return [row('再開', `retry ${id} -rev ${revision}`, '使える状態に戻した後に実行します')];
}

/**
 * A login that somebody still has to repair although the other provider has taken
 * over. It disappears with a later attempt of the same provider that ends in
 * another way. The service has put the instructions into the history.
 */
function loginLines({ history, task }: Detail): string[] {
  const { attempts = [], problem } = task;
  if (problem !== undefined && agentStops.has(problem.code)) return [];
  const latest = new Map(attempts.map((record) => [record.agent.provider, record]));
  return [...latest.values()].flatMap(({ code, revision, usage }) => {
    if (code !== Outage.auth || usage.status === 'unobserved') return [];
    const event = history.find((item) => item.kind === 'handover' && item.revision === revision);
    return event === undefined ? [] : [row('認証の確認', event.detail, `${localTime(event.at)} の記録`)];
  });
}

function totalLines(cost: CostSummary, attempts: readonly AttemptRecord[] = []): string[] {
  const { attempts: count, partial, reported, reported_usd: estimate, unknown, usd } = cost;
  const missing = [
    ...(unknown > 0 ? [`不明 ${unknown} 件`] : []),
    ...(partial > 0 ? [`一部だけ ${partial} 件`] : []),
  ].join('、');
  const total =
    usd === undefined
      ? `不明（${count} 件のうち ${unknown} 件の金額が分かりません）`
      : missing === ''
        ? dollars(usd)
        : `${dollars(usd, true)} 以上（${missing}）`;
  const incomplete = usd !== undefined && missing !== '';
  const label = `標準 API 相当額${incomplete ? '（分かっている分の小計）' : ''}`;
  const lines = [row(label, total, '請求額ではありません'), row('担当', agentCounts(attempts))];
  if (estimate === undefined) return lines;
  return [...lines, row('CLI の見積額', dollars(estimate), `${reported} 件が報告。上の額には足していません`)];
}

function agentCounts(attempts: readonly AttemptRecord[]): string {
  const counts = new Map<ProviderName, number>();
  for (const { agent } of attempts) counts.set(agent.provider, (counts.get(agent.provider) ?? 0) + 1);
  return [...counts].map(([provider, count]) => `${named(cliNames, provider)} ${count} 件`).join('、');
}

/** Zero can also mean that the CLI has reported nothing, so it is left out. */
function usageLines({ input_tokens: received, output_tokens: sent, reported_usd: cost = 0 }: Usage): string[] {
  const lines = received > 0 || sent > 0 ? [`入力 ${received} / 出力 ${sent} トークン`] : [];
  return cost > 0 ? [...lines, row('CLI の見積額', dollars(cost))] : lines;
}

function amountText({ partial, usd }: Pick<UsageRecord, 'partial' | 'usd'>): string {
  if (usd === undefined) return '金額不明';
  return partial === true ? `${dollars(usd, true)} 以上` : dollars(usd);
}

function attemptLines(record: AttemptRecord, number: number): string[] {
  const { agent, revision, started, usage } = record;
  const { edition, models = [], reported_usd: estimate, status } = usage;
  const who = `${named(cliNames, agent.provider)}（${named(authNames, agent.auth)}）`;
  const model = `指定 ${agent.model ?? 'なし（CLI の既定）'}`;
  const lines = [
    row(`${number}. ${workName(record)}`, outcome(record), amountText(usage)),
    row('   担当', who, model, `${localTime(started)} 開始`, `r${revision}`),
  ];
  if (status !== 'reported') lines.push(row('   内訳がない理由', named(unpriced, status)));
  lines.push(...models.flatMap((used) => modelLines(agent, used)));
  if (estimate !== undefined) lines.push(row('   CLI の見積額', dollars(estimate)));
  // Such a runtime returns zero without a report as well.
  else if (status === 'undetailed') lines.push(row('   CLI の見積額', '報告がないか、0 です'));
  else if (status === 'reported' || status === 'unreported') lines.push(row('   CLI の見積額', '報告なし'));
  return edition === undefined ? lines : [...lines, row('   料金版', edition)];
}

function workName({ lens, part, stage }: AttemptRecord): string {
  const name = named(stageNames, stage);
  if (lens !== undefined) return `${name}（${named(stage === 'review' ? reviewNames : observerNames, lens)}）`;
  return part === undefined ? name : `${name}（分担 ${part}）`;
}

/** Without a received result, no code proves that the provider could not be used. */
function outcome({ code, usage }: AttemptRecord): string {
  if (code === 'reassigned') return '担当交代で中断';
  if (usage.status === 'unobserved') return '結果を受け取れず';
  return code === undefined ? '採用' : `不採用（${named(reasons, code)}）`;
}

function modelLines(agent: UsedAgent, used: PricedUsage): string[] {
  const { cache_write: write, gaps = [], overridden, reasoning, tokens, usd } = used;
  const [short, long] = lifetimes[agent.provider] ?? ['短期', '長期'];
  const count = (value: number | undefined): string => value?.toLocaleString('en-US') ?? '報告なし';
  const cells = [`通常の入力 ${count(tokens.input)}`, `キャッシュの読み取り ${count(tokens.cache_read)}`];
  // Some CLIs only report the sum of what they have written.
  if (write === undefined || tokens.cache_write_short !== undefined) {
    cells.push(`書き込み（${short}） ${count(tokens.cache_write_short)}`);
  }
  if (write === undefined || tokens.cache_write_long !== undefined) {
    cells.push(`書き込み（${long}） ${count(tokens.cache_write_long)}`);
  }
  if (write !== undefined) {
    cells.push(write > 0 ? `書き込み（保持時間は報告なし） ${count(write)}` : '書き込み 0');
  }
  const inner = reasoning === undefined ? '' : `（うち推論 ${count(reasoning)}）`;
  cells.push(`出力 ${count(tokens.output)}${inner}`);
  const amount = amountText({ usd, partial: gaps.length > 0 ? true : undefined });
  const note = overridden === true ? '（運用者の単価を含む）' : '';
  const label = modelLabel(agent, used);
  const lines = [
    row('   使われたモデル', usedModel(agent, used, label), amount + note),
    `     ${cells.join(' / ')}`,
  ];
  const unclear = label.kind === 'unnamed' || label.kind === 'joint';
  const reason = (gap: CostGap): string => (gap === 'model' && unclear ? unassigned : named(gapNames, gap));
  return [...lines, ...gaps.map((gap) => row('     金額の不足', reason(gap)))];
}

interface ModelLabel {
  /** Only `named` shows what the CLI has reported. The others explain why there is no such name. */
  kind: 'named' | 'unnamed' | 'joint' | 'hidden';
  text: string;
}

/**
 * Tells a name from the CLI and a mark of the runtime apart. A mark never has a
 * price, and only Codex leaves a sum of several models that nobody can divide.
 */
function modelLabel({ provider }: UsedAgent, { model, priced_as: priced }: PricedUsage): ModelLabel {
  if (model === undefined) return { kind: 'unnamed', text: 'CLI の報告なし' };
  const hidden = '名前を伏せたモデル';
  if (accountName.test(model)) return { kind: 'hidden', text: hidden };
  if (priced !== undefined) return { kind: 'named', text: model };
  if (model === 'private-model') return { kind: 'hidden', text: hidden };
  const joint = provider === 'codex' ? /^mixed(?::(.+))?$/.exec(model) : null;
  if (joint === null) return { kind: 'named', text: model };

  const text = '複数のモデルを使った可能性';
  const [, list = ''] = joint;
  if (list === '') return { kind: 'joint', text };
  const names = list.split('/').map((name) => (name === 'private-model' ? hidden : name));
  // A name can hold a slash as well, so more than two parts are not taken for separate names.
  return { kind: 'joint', text: `${text}（${names.join(names.length === 2 ? '、' : '/')}）` };
}

/** An alias can be configured as well, so a difference is only claimed for the names. */
function usedModel(
  { model: configured }: UsedAgent,
  { model, priced_as: priced }: PricedUsage,
  { kind, text }: ModelLabel,
): string {
  if (kind === 'unnamed' && priced !== undefined) return `${text}。指定した ${priced} で試算`;
  if (kind === 'hidden') return `${text}。元の名前はアカウントの情報を含む可能性があります`;
  if (kind !== 'named') return text;
  if (configured === undefined || configured === model || configured === priced) return text;
  return `${text}（指定した ${configured} とは別の名前）`;
}

function sourceLines({ editions }: CostSummary): string[] {
  return editions.flatMap(({ name, sources = [] }) => [
    '',
    row('単価の出典', `料金版 ${name}`),
    ...(sources.length === 0 ? ['  この版の出典を読み取れません。計算済みの金額は変わりません。'] : []),
    ...sources.flatMap(({ confirmed, provider, terms, url }) => [
      row(`  ${named(cliNames, provider)}`, url, `${confirmed} に確認`),
      `    ${terms}`,
    ]),
  ]);
}
