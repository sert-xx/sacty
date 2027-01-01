// どの AI がどれだけ動き、いくらに当たるか。金額はサーバーが保存した値だけを使い、ここでは計算しない。
// 日本語の文と丸め方は、CLI の apps/cli/src/show/costs.ts とそろえる。

import { amount as counted } from '@/features/actions/labels';
import { read, say, text, type Text } from '@/lib/locale';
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
import { type Fact, joined, list, type Notice, sentences, stamp, type Status } from './model';
import type { DetailView } from './types';

type Provider = UsedAgent['provider'];

/** キャッシュを保持する時間。短期と長期の長さは提供元で違う。 */
const LIFETIMES: Readonly<Record<Provider, readonly [short: Text, long: Text]>> = {
  codex: [text('30 分', '30 minutes'), text('12 時間', '12 hours')],
  claude: [text('5 分', '5 minutes'), text('1 時間', '1 hour')],
};
const OTHER_LIFETIMES = [text('短期', 'short-term'), text('長期', 'long-term')] as const;

const GAPS: Readonly<Record<CostGap, Text>> = {
  basis: text('この試行の単価を確認できません', 'The prices for this attempt cannot be confirmed'),
  model: text('このモデルの単価がありません', 'There is no price for this model'),
  count: text('報告のない使用量があります', 'Some usage was not reported'),
  rate: text('単価のない使用量があります', 'Some usage has no price'),
  cache_lifetime: text(
    'キャッシュの保持時間が分からず、書き込みの額が実際より少ない可能性があります',
    'The cache lifetime is unknown, so the amount for cache writes may be lower than it really is',
  ),
  long_context: text(
    '長文の割増を含まない可能性があります',
    'Surcharges for long contexts may not be included',
  ),
};

/** 不足が model でも、どのモデルか決まらないときは、特定のモデルの単価がないようには書かない。 */
const UNASSIGNED = text(
  'どのモデルの分か分からないため、単価を選べません',
  'No price can be selected because it is not known which model this usage belongs to',
);

/** 実行先が伏せるはずの名前。別の版や独自の実行先から届いても、画面には出さない。 */
const ACCOUNT_NAME = /\barn:|(?:^|\D)\d{12}(?!\d)/i;

/** 内訳がない理由。どれも工程の成否とは関係がない。 */
const UNPRICED: Readonly<Record<Exclude<RecordedStatus, 'reported'>, Text>> = {
  undetailed: text(
    '実行先が使用量の内訳に対応していません。運用者が Manager と Runtime の版をそろえると、次の試行から分かります',
    'The backend does not support a usage breakdown. Once the operator matches the Manager and Runtime versions, it is available from the next attempt',
  ),
  unreported: text('CLI が使用量を報告しませんでした', 'The CLI did not report its usage'),
  unobserved: text(
    '結果を受け取れないまま終わったため、使用量が分かりません',
    'The attempt ended before its result was received, so its usage is unknown',
  ),
  unstarted: text('AI は起動していません', 'The AI was never started'),
};

/** 表にない値は、元の値のまま示す。 */
const named = (table: Readonly<Record<string, Text>>, key: string): string => read(lookup(table, key) ?? key);

const equivalentName = (): string => say('標準 API 相当額', 'Standard API equivalent');
const estimateName = (): string => say('CLI の見積額', 'CLI estimate');
const unreported = (): string => say('報告なし', 'Not reported');

/** 区切りは額と同じ形にそろえ、ブラウザーの地域の設定で小数点と紛れないようにする。 */
const countText = (value: number | undefined): string => value?.toLocaleString('en-US') ?? unreported();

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

/** 分かっている分だけの額。どちらの言語でも、下限であることを額と離さずに示す。 */
function lowerLimit(usd: number): string {
  const shown = dollars(usd, true);
  return say(`${shown} 以上`, `At least ${shown}`);
}

/** 不足がある額は「以上」とし、分からない額を 0 にしない。 */
export function amountText({ partial, usd }: Pick<UsageRecord, 'partial' | 'usd'>): string {
  if (usd === undefined) return say('金額不明', 'Amount unknown');
  return partial ? lowerLimit(usd) : dollars(usd);
}

function totalFact({ attempts, partial, unknown, usd }: CostSummary): Fact {
  const name = equivalentName();
  if (usd === undefined)
    return [
      name,
      say(
        `不明（${attempts} 件のうち ${unknown} 件の金額が分かりません）`,
        `Unknown (no amount for ${unknown} of ${counted(attempts, 'attempt')})`,
      ),
    ];
  const reasons = joined(
    [
      unknown > 0 ? say(`不明 ${unknown} 件`, `${unknown} unknown`) : '',
      partial > 0 ? say(`一部だけ ${partial} 件`, `${partial} partial`) : '',
    ].filter(Boolean),
  );
  if (!reasons) return [name, dollars(usd)];
  return [
    say(`${name}（分かっている分の小計）`, `${name} (subtotal of known amounts)`),
    say(`${lowerLimit(usd)}（${reasons}）`, `${lowerLimit(usd)} (${reasons})`),
  ];
}

function agentCounts(records: readonly AttemptRecord[]): string {
  const counts = new Map<string, number>();
  for (const { agent } of records) counts.set(agent.provider, (counts.get(agent.provider) ?? 0) + 1);
  return joined(
    [...counts].map(([provider, count]) => {
      const name = providerName(provider);
      return say(`${name} ${count} 件`, `${name}: ${counted(count, 'attempt')}`);
    }),
  );
}

/**
 * CLI が報告した合計。報告がない場合と 0 の場合を区別できないので、値があるときだけ示す。
 * 試行の記録がある依頼では、一部の試行の額を総額に見せないよう、件数を添える costOverview に任せる。
 */
export function usageFacts({ cost, task: { demo, usage } }: Pick<DetailView, 'cost' | 'task'>): Fact[] {
  const rows: Fact[] = [];
  if (usage?.input_tokens || usage?.output_tokens)
    rows.push([
      say('入出力トークン', 'Input / output tokens'),
      `${countText(usage.input_tokens)} / ${countText(usage.output_tokens)}`,
    ]);
  if (usage?.reported_usd && (demo || !cost)) rows.push([estimateName(), dollars(usage.reported_usd)]);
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
  if (t.demo)
    return {
      ...plain,
      notes: [say('デモのため、費用の計算は対象外です。', 'This is a demo, so costs are not calculated.')],
    };
  if (!cost)
    return {
      ...plain,
      notes: [
        say(
          'この依頼には試行ごとの記録がありません。担当した AI と費用の内訳は、後からは分かりません。',
          'This task has no records of its attempts. The AI that worked on it and the cost breakdown cannot be determined afterward.',
        ),
      ],
    };
  const unfinished = t.active
    ? [say('実行中の分は、終わってから加わります。', 'Work in progress is added after it finishes.')]
    : [];
  if (cost.attempts === 0)
    return {
      ...plain,
      facts: [],
      notes: [
        say('終わった AI の試行は、まだありません。', 'No AI attempts have finished yet.'),
        ...unfinished,
      ],
    };

  const records = list(t.attempts);
  const facts: Fact[] = [totalFact(cost), [say('担当', 'Agents'), agentCounts(records)]];
  if (cost.reported_usd !== undefined) {
    const estimate = dollars(cost.reported_usd);
    facts.push([
      estimateName(),
      say(
        `${estimate}（${cost.reported} 件が報告。上の額には足していません）`,
        `${estimate} (reported by ${counted(cost.reported, 'attempt')}; not added to the amount above)`,
      ),
    ]);
  }
  const replaced = records.some(({ usage }) => list(usage.models).some((model) => model.overridden));
  const notes = [
    replaced
      ? say(
          '標準 API の単価（運用者が置き換えた分を含む）で換算した額で、請求額ではありません。',
          'Amounts are converted at standard API prices, including prices replaced by the operator. They are not billed amounts.',
        )
      : say(
          '公開されている標準 API の単価で換算した額で、請求額ではありません。',
          'Amounts are converted at published standard API prices. They are not billed amounts.',
        ),
  ];
  if (cost.subscription > 0)
    notes.push(
      say(
        `定額契約の試行 ${cost.subscription} 件も同じように換算しています。契約の料金とは別です。`,
        `This includes ${counted(cost.subscription, 'attempt')} covered by a subscription, converted in the same way. It is separate from the subscription fee.`,
      ),
    );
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

function lensName(stage: string, lens: string): string {
  if (stage === 'review') return nameOf(LENSES, lens, lens);
  if (lens === 'counterexample') return say('比較する操作の検討', 'Considering an operation to compare');
  return nameOf(OBSERVERS, lens, lens);
}

function workName({ lens, part, stage }: AttemptRecord): string {
  const name = nameOf(STAGES, stage, stage);
  if (lens) {
    const viewpoint = lensName(stage, lens);
    return say(`${name}（${viewpoint}）`, `${name} (${viewpoint})`);
  }
  return part ? say(`${name}（分担 ${part}）`, `${name} (part ${part})`) : name;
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
  if (model === undefined) return { kind: 'unnamed', text: say('CLI の報告なし', 'Not reported by the CLI') };
  const hidden = say('名前を伏せたモデル', 'Model with its name withheld');
  if (ACCOUNT_NAME.test(model)) return { kind: 'hidden', text: hidden };
  if (priced !== undefined) return { kind: 'named', text: model };
  if (model === 'private-model') return { kind: 'hidden', text: hidden };
  const joint = provider === 'codex' ? /^mixed(?::(.+))?$/.exec(model) : null;
  if (!joint) return { kind: 'named', text: model };

  const several = say('複数のモデルを使った可能性', 'Possibly more than one model');
  const [, candidates = ''] = joint;
  if (!candidates) return { kind: 'joint', text: several };
  const names = candidates.split('/').map((name) => (name === 'private-model' ? hidden : name));
  // 名前にも / を使えるので、3 つ以上に分かれたら、どこが名前の区切りかを決めつけない。
  const shown = names.length === 2 ? joined(names) : names.join('/');
  return { kind: 'joint', text: say(`${several}（${shown}）`, `${several} (${shown})`) };
}

function modelNames({ agent, usage }: AttemptRecord): string {
  const labels = list(usage.models).map((used) => modelLabel(agent, used));
  const known = labels.filter(({ kind }) => kind !== 'unnamed').map((label) => label.text);
  if (known.length) return joined(known);
  if (!agent.model) return say('モデル不明', 'Model unknown');
  return say(`${agent.model}（指定）`, `${agent.model} (specified)`);
}

/** 結果を受け取れなかった試行の符号は、AI を使えなかった証拠にならない。 */
function outcomeOf({ code, usage }: AttemptRecord): Status {
  if (code === 'reassigned')
    return { label: say('担当交代で中断', 'Interrupted for reassignment'), tone: 'hold' };
  if (usage.status === 'unobserved')
    return { label: say('結果を受け取れず', 'Result not received'), tone: 'hold' };
  if (code === undefined) return { label: say('採用', 'Adopted'), tone: 'good' };
  const reason = nameOf(EVENTS, code, code);
  return { label: say(`不採用 · ${reason}`, `Not adopted · ${reason}`), tone: 'attention' };
}

function attemptFacts({ agent, revision, started, usage }: AttemptRecord): Fact[] {
  const { edition, reported_usd: estimate, status } = usage;
  const provider = providerName(agent.provider);
  const auth = authName(agent.auth);
  const rows: Fact[] = [
    [say('担当', 'Agent'), say(`${provider}（${auth}）`, `${provider} (${auth})`)],
    [
      say('指定したモデル', 'Specified model'),
      agent.model ?? say('指定なし（CLI の既定）', 'Not specified (CLI default)'),
    ],
    [say('開始', 'Started'), stamp(started)],
    [say('記録した版', 'Recorded in version'), `r${revision}`],
    [equivalentName(), amountText(usage)],
  ];
  if (status !== 'reported')
    rows.push([say('内訳がない理由', 'Why there is no breakdown'), named(UNPRICED, status)]);
  if (estimate !== undefined) rows.push([estimateName(), dollars(estimate)]);
  // 内訳に対応していない実行先は、報告がない場合も 0 を返す。
  else if (status === 'undetailed')
    rows.push([estimateName(), say('報告がないか、0 です', 'Not reported, or 0')]);
  else if (status === 'reported' || status === 'unreported') rows.push([estimateName(), unreported()]);
  if (edition) rows.push([say('料金版', 'Price edition'), edition]);
  return rows;
}

function modelFacts(agent: UsedAgent, usage: PricedUsage): Fact[] {
  const { cache_write: write, gaps, overridden, reasoning, tokens } = usage;
  const [short, long] = (lookup(LIFETIMES, agent.provider) ?? OTHER_LIFETIMES).map(read);
  const label = modelLabel(agent, usage);
  // 英語では回数と読めないよう、トークンの数であることを名前に入れる。
  const writes = say('キャッシュの書き込み', 'Cache write tokens');
  const rows: Fact[] = [
    [say('使われたモデル', 'Model used'), usedModel(agent, usage, label)],
    [say('通常の入力', 'Regular input tokens'), countText(tokens.input)],
    [say('キャッシュの読み取り', 'Cache read tokens'), countText(tokens.cache_read)],
  ];
  // 保持時間を分けない CLI では、書き込みの合計だけが報告される。
  if (write === undefined || tokens.cache_write_short !== undefined)
    rows.push([say(`${writes}（${short}）`, `${writes} (${short})`), countText(tokens.cache_write_short)]);
  if (write === undefined || tokens.cache_write_long !== undefined)
    rows.push([say(`${writes}（${long}）`, `${writes} (${long})`), countText(tokens.cache_write_long)]);
  if (write !== undefined) {
    const sum = countText(write);
    rows.push([
      writes,
      write > 0 ? say(`${sum}（保持時間は報告なし）`, `${sum} (lifetime not reported)`) : '0',
    ]);
  }
  const output = countText(tokens.output);
  const inner = countText(reasoning);
  rows.push([
    say('出力', 'Output tokens'),
    reasoning === undefined ? output : say(`${output}（うち推論 ${inner}）`, `${output} (reasoning: ${inner})`),
  ]);
  const amount = amountText({ usd: usage.usd, partial: gaps && true });
  rows.push([
    equivalentName(),
    overridden
      ? say(`${amount}（運用者の単価を含む）`, `${amount} (includes prices set by the operator)`)
      : amount,
  ]);
  const unclear = label.kind === 'unnamed' || label.kind === 'joint';
  const reason = (gap: CostGap) => (gap === 'model' && unclear ? read(UNASSIGNED) : named(GAPS, gap));
  if (gaps?.length) rows.push([say('金額の不足', 'Missing from the amount'), gaps.map(reason).join('\n')]);
  return rows;
}

/** 報告がないことと、指定と違うことを分ける。別名で指定することもあるので、違いは名前についてだけ言う。 */
function usedModel(
  agent: UsedAgent,
  { model, priced_as: priced }: PricedUsage,
  { kind, text: shown }: ModelLabel,
): string {
  if (kind === 'unnamed' && priced)
    return say(
      `${shown}。指定した ${priced} で試算`,
      `${shown}. Estimated at the price of ${priced}, the specified model`,
    );
  if (kind === 'hidden')
    return say(
      `${shown}。元の名前はアカウントの情報を含む可能性があります`,
      `${shown}. The original name may contain account information`,
    );
  if (kind !== 'named') return shown;
  if (agent.model === undefined || agent.model === model || agent.model === priced) return shown;
  return say(
    `${shown}（指定した ${agent.model} とは別の名前）`,
    `${shown} (a different name from ${agent.model}, which was specified)`,
  );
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
    if (event) {
      const provider = providerName(agent.provider);
      const at = stamp(event.at);
      return {
        title: say(`${provider} の認証を使えませんでした`, `Could not use the authentication for ${provider}`),
        body: say(`${event.detail}（${at} の記録）`, sentences(event.detail, `(Recorded ${at})`)),
      };
    }
  }
  return null;
}

export const agentNotice = (view: DetailView): Notice | null => agentStop(view) ?? authNotice(view);

/** 内蔵の単価の出典。https のページだけをリンクにする。 */
export const sourceLink = (url: string): string | null => (/^https:\/\/\S+$/.test(url) ? url : null);
