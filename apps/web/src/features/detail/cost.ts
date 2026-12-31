// どの AI がどれだけ動き、いくらに当たるか。金額はサーバーが保存した値だけを使い、ここでは計算しない。
// 文と丸め方は、CLI の apps/cli/src/show/costs.ts とそろえる。

import { lookup } from '@/lib/lookup';
import { authName, providerName } from '@/lib/recipients';
import type {
  AttemptRecord,
  CostGap,
  CostSummary,
  PricedUsage,
  RecordedStatus,
  UsageRecord,
  UsedAgent,
} from '@/lib/types';
import { attention } from './focus';
import { AGENT_STOPS, EVENTS, LENSES, nameOf, OBSERVERS, STAGES } from './labels';
import { type Fact, list, type Notice, stamp, type Status } from './model';
import type { DetailView } from './types';

type Provider = UsedAgent['provider'];

/** キャッシュを保持する時間。短期と長期の長さは提供元で違う。 */
const LIFETIMES: Readonly<Record<Provider, readonly [short: string, long: string]>> = {
  codex: ['30 分', '12 時間'],
  claude: ['5 分', '1 時間'],
};

const LENS_WORK: Readonly<Record<string, string>> = { ...OBSERVERS, counterexample: '比較する操作の検討' };

const GAPS: Readonly<Record<CostGap, string>> = {
  basis: 'この試行の単価を確認できません',
  model: 'このモデルの単価がありません',
  count: '報告のない使用量があります',
  rate: '単価のない使用量があります',
  cache_lifetime: 'キャッシュの保持時間が分からず、書き込みの額が実際より少ない可能性があります',
  long_context: '長文の割増を含まない可能性があります',
};

/** 不足が model でも、どのモデルか決まらないときは、特定のモデルの単価がないようには書かない。 */
const UNASSIGNED = 'どのモデルの分か分からないため、単価を選べません';

/** 実行先が伏せるはずの名前。別の版や独自の実行先から届いても、画面には出さない。 */
const ACCOUNT_NAME = /\barn:|(?:^|\D)\d{12}(?!\d)/i;

/** 内訳がない理由。どれも工程の成否とは関係がない。 */
const UNPRICED: Readonly<Record<Exclude<RecordedStatus, 'reported'>, string>> = {
  undetailed:
    '実行先が使用量の内訳に対応していません。運用者が Manager と Runtime の版をそろえると、次の試行から分かります',
  unreported: 'CLI が使用量を報告しませんでした',
  unobserved: '結果を受け取れないまま終わったため、使用量が分かりません',
  unstarted: 'AI は起動していません',
};

/**
 * 丸めるのは表示だけ。0 より大きい額には、0 でない数字が必ず残る桁を使う。
 * 「以上」と添える額は、実際より大きく見せないよう切り捨てる。
 */
export function dollars(amount: number, atLeast = false): string {
  if (amount === 0) return '$0';
  const places = Math.max(4, 1 - Math.floor(Math.log10(amount)));
  const unit = 10 ** places;
  // 2 進数の誤差で 1 つ小さくならないよう、桁に現れない幅を足してから切り捨てる。
  const shown = atLeast ? Math.floor(amount * unit + 1e-6) / unit : amount;
  const digits = { minimumFractionDigits: places, maximumFractionDigits: places };
  return `$${shown.toLocaleString('en-US', digits)}`;
}

/** 不足がある額は「以上」とし、分からない額を 0 にしない。 */
export function amountText({ partial, usd }: Pick<UsageRecord, 'partial' | 'usd'>): string {
  if (usd === undefined) return '金額不明';
  return partial ? `${dollars(usd, true)} 以上` : dollars(usd);
}

function totalFact({ attempts, partial, unknown, usd }: CostSummary): Fact {
  const name = '標準 API 相当額';
  if (usd === undefined) return [name, `不明（${attempts} 件のうち ${unknown} 件の金額が分かりません）`];
  const missing = [unknown > 0 ? `不明 ${unknown} 件` : '', partial > 0 ? `一部だけ ${partial} 件` : ''];
  const reasons = missing.filter(Boolean).join('、');
  return reasons
    ? [`${name}（分かっている分の小計）`, `${dollars(usd, true)} 以上（${reasons}）`]
    : [name, dollars(usd)];
}

function agentCounts(records: readonly AttemptRecord[]): string {
  const counts = new Map<string, number>();
  for (const { agent } of records) counts.set(agent.provider, (counts.get(agent.provider) ?? 0) + 1);
  return [...counts].map(([provider, count]) => `${providerName(provider)} ${count} 件`).join('、');
}

/**
 * CLI が報告した合計。報告がない場合と 0 の場合を区別できないので、値があるときだけ示す。
 * 試行の記録がある依頼では、一部の試行の額を総額に見せないよう、件数を添える costOverview に任せる。
 */
export function usageFacts({ cost, task: { demo, usage } }: Pick<DetailView, 'cost' | 'task'>): Fact[] {
  const rows: Fact[] = [];
  if (usage?.input_tokens || usage?.output_tokens)
    rows.push([
      '入出力トークン',
      `${usage.input_tokens.toLocaleString()} / ${usage.output_tokens.toLocaleString()}`,
    ]);
  if (usage?.reported_usd && (demo || !cost)) rows.push(['CLI の見積額', dollars(usage.reported_usd)]);
  return rows;
}

export interface CostOverview {
  facts: Fact[];
  notes: string[];
  rows: AttemptRow[];
  editions: CostSummary['editions'];
}

export function costOverview({ cost, task: t }: DetailView): CostOverview {
  const plain = { facts: usageFacts({ cost, task: t }), rows: [], editions: [] };
  if (t.demo) return { ...plain, notes: ['デモのため、費用の計算は対象外です。'] };
  if (!cost)
    return {
      ...plain,
      notes: ['この依頼には試行ごとの記録がありません。担当した AI と費用の内訳は、後からは分かりません。'],
    };
  const unfinished = t.active ? ['実行中の分は、終わってから加わります。'] : [];
  if (cost.attempts === 0)
    return { ...plain, facts: [], notes: ['終わった AI の試行は、まだありません。', ...unfinished] };

  const records = list(t.attempts);
  const facts: Fact[] = [totalFact(cost), ['担当', agentCounts(records)]];
  if (cost.reported_usd !== undefined)
    facts.push([
      'CLI の見積額',
      `${dollars(cost.reported_usd)}（${cost.reported} 件が報告。上の額には足していません）`,
    ]);
  const replaced = records.some(({ usage }) => list(usage.models).some((model) => model.overridden));
  const prices = replaced ? '標準 API の単価（運用者が置き換えた分を含む）' : '公開されている標準 API の単価';
  const notes = [`${prices}で換算した額で、請求額ではありません。`];
  if (cost.subscription > 0)
    notes.push(`定額契約の試行 ${cost.subscription} 件も同じように換算しています。契約の料金とは別です。`);
  return { facts, notes: [...notes, ...unfinished], rows: attemptRows(records), editions: cost.editions };
}

export interface AttemptRow {
  id: string;
  /** 終わった順の番号。CLI の表示と同じになる。 */
  number: number;
  work: string;
  agent: string;
  outcome: Status;
  amount: string;
  facts: Fact[];
  /** 使われたモデルごとの明細。 */
  models: Fact[][];
}

/** 新しい順に並べる。 */
export function attemptRows(records: readonly AttemptRecord[]): AttemptRow[] {
  return records
    .map((record, index) => ({
      id: record.id,
      number: index + 1,
      work: workName(record),
      agent: `${providerName(record.agent.provider)} · ${modelNames(record)}`,
      outcome: outcomeOf(record),
      amount: amountText(record.usage),
      facts: attemptFacts(record),
      models: list(record.usage.models).map((model) => modelFacts(record.agent, model)),
    }))
    .reverse();
}

function workName({ lens, part, stage }: AttemptRecord): string {
  const name = nameOf(STAGES, stage, stage);
  if (lens) return `${name}（${nameOf(stage === 'review' ? LENSES : LENS_WORK, lens, lens)}）`;
  return part ? `${name}（分担 ${part}）` : name;
}

interface ModelLabel {
  /** CLI が報告した名前は named だけ。ほかは、名前を示せない理由の説明。 */
  kind: 'named' | 'unnamed' | 'joint' | 'hidden';
  text: string;
}

/**
 * CLI が報告した名前と、実行先が名前の代わりに書く目印を分ける。目印に単価が付くことはなく、
 * 件数を分けられない合計は Codex にしかない。当てはまらなければ、同じ綴りでも報告された名前とする。
 */
function modelLabel({ provider }: UsedAgent, { model, priced_as: priced }: PricedUsage): ModelLabel {
  if (model === undefined) return { kind: 'unnamed', text: 'CLI の報告なし' };
  const hidden = '名前を伏せたモデル';
  if (ACCOUNT_NAME.test(model)) return { kind: 'hidden', text: hidden };
  if (priced !== undefined) return { kind: 'named', text: model };
  if (model === 'private-model') return { kind: 'hidden', text: hidden };
  const joint = provider === 'codex' ? /^mixed(?::(.+))?$/.exec(model) : null;
  if (!joint) return { kind: 'named', text: model };

  const text = '複数のモデルを使った可能性';
  const [, candidates = ''] = joint;
  if (!candidates) return { kind: 'joint', text };
  const names = candidates.split('/').map((name) => (name === 'private-model' ? hidden : name));
  // 名前にも / を使えるので、3 つ以上に分かれたら、どこが名前の区切りかを決めつけない。
  return { kind: 'joint', text: `${text}（${names.join(names.length === 2 ? '、' : '/')}）` };
}

function modelNames({ agent, usage }: AttemptRecord): string {
  const labels = list(usage.models).map((used) => modelLabel(agent, used));
  const named = labels.filter(({ kind }) => kind !== 'unnamed').map(({ text }) => text);
  if (named.length) return named.join('、');
  return agent.model ? `${agent.model}（指定）` : 'モデル不明';
}

/** 結果を受け取れなかった試行の符号は、AI を使えなかった証拠にならない。 */
function outcomeOf({ code, usage }: AttemptRecord): Status {
  if (usage.status === 'unobserved') return { label: '結果を受け取れず', tone: 'hold' };
  if (code === undefined) return { label: '採用', tone: 'good' };
  return { label: `不採用 · ${nameOf(EVENTS, code, code)}`, tone: 'attention' };
}

function attemptFacts({ agent, revision, started, usage }: AttemptRecord): Fact[] {
  const { edition, reported_usd: estimate, status } = usage;
  const rows: Fact[] = [
    ['担当', `${providerName(agent.provider)}（${authName(agent.auth)}）`],
    ['指定したモデル', agent.model ?? '指定なし（CLI の既定）'],
    ['開始', stamp(started)],
    ['記録した版', `r${revision}`],
    ['標準 API 相当額', amountText(usage)],
  ];
  if (status !== 'reported') rows.push(['内訳がない理由', nameOf(UNPRICED, status, status)]);
  if (estimate !== undefined) rows.push(['CLI の見積額', dollars(estimate)]);
  // 内訳に対応していない実行先は、報告がない場合も 0 を返す。
  else if (status === 'undetailed') rows.push(['CLI の見積額', '報告がないか、0 です']);
  else if (status === 'reported' || status === 'unreported') rows.push(['CLI の見積額', '報告なし']);
  if (edition) rows.push(['料金版', edition]);
  return rows;
}

const countText = (value: number | undefined): string => value?.toLocaleString() ?? '報告なし';

function modelFacts(agent: UsedAgent, usage: PricedUsage): Fact[] {
  const { cache_write: write, gaps, overridden, reasoning, tokens } = usage;
  const [short, long] = lookup(LIFETIMES, agent.provider) ?? ['短期', '長期'];
  const label = modelLabel(agent, usage);
  const rows: Fact[] = [
    ['使われたモデル', usedModel(agent, usage, label)],
    ['通常の入力', countText(tokens.input)],
    ['キャッシュの読み取り', countText(tokens.cache_read)],
  ];
  // 保持時間を分けない CLI では、書き込みの合計だけが報告される。
  if (write === undefined || tokens.cache_write_short !== undefined)
    rows.push([`キャッシュの書き込み（${short}）`, countText(tokens.cache_write_short)]);
  if (write === undefined || tokens.cache_write_long !== undefined)
    rows.push([`キャッシュの書き込み（${long}）`, countText(tokens.cache_write_long)]);
  if (write !== undefined)
    rows.push(['キャッシュの書き込み', write > 0 ? `${countText(write)}（保持時間は報告なし）` : '0']);
  const output = countText(tokens.output);
  rows.push(['出力', reasoning === undefined ? output : `${output}（うち推論 ${countText(reasoning)}）`]);
  const amount = amountText({ usd: usage.usd, partial: gaps && true });
  rows.push(['標準 API 相当額', overridden ? `${amount}（運用者の単価を含む）` : amount]);
  const unclear = label.kind === 'unnamed' || label.kind === 'joint';
  const reason = (gap: CostGap) => (gap === 'model' && unclear ? UNASSIGNED : nameOf(GAPS, gap, gap));
  if (gaps?.length) rows.push(['金額の不足', gaps.map(reason).join('\n')]);
  return rows;
}

/** 報告がないことと、指定と違うことを分ける。別名で指定することもあるので、違いは名前についてだけ言う。 */
function usedModel(
  agent: UsedAgent,
  { model, priced_as: priced }: PricedUsage,
  { kind, text }: ModelLabel,
): string {
  if (kind === 'unnamed' && priced) return `${text}。指定した ${priced} で試算`;
  if (kind === 'hidden') return `${text}。元の名前はアカウントの情報を含む可能性があります`;
  if (kind !== 'named') return text;
  if (agent.model === undefined || agent.model === model || agent.model === priced) return text;
  return `${text}（指定した ${agent.model} とは別の名前）`;
}

/** AI を使えずに止まっている理由と、再開の方法。 */
const agentStop = (view: DetailView): Notice | null =>
  lookup(AGENT_STOPS, view.task.problem?.code) ? attention(view) : null;

/**
 * もう一方の AI が引き継いだ後も残る、認証の直し。仕事は進むので気付きにくい。同じ提供元の
 * 新しい試行が別の結果になれば消える。文は、引き継いだ時にサーバーが履歴に残したもの。
 */
export function authNotice(view: DetailView): Notice | null {
  if (agentStop(view)) return null;
  const latest = new Map(list(view.task.attempts).map((record) => [record.agent.provider, record]));
  for (const { agent, code, revision, usage } of latest.values()) {
    if (code !== 'provider_auth' || usage.status === 'unobserved') continue;
    const event = list(view.history).find((e) => e.kind === 'handover' && e.revision === revision);
    if (event)
      return {
        title: `${providerName(agent.provider)} の認証を使えませんでした`,
        body: `${event.detail}（${stamp(event.at)} の記録）`,
      };
  }
  return null;
}

export const agentNotice = (view: DetailView): Notice | null => agentStop(view) ?? authNotice(view);

/** 内蔵の単価の出典。https のページだけをリンクにする。 */
export const sourceLink = (url: string): string | null => (/^https:\/\/\S+$/.test(url) ? url : null);
