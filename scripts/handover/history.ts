import { builtinAgent } from '@sacty/config/builtin';
import type { ProviderName } from '@sacty/contracts/config';
import { Lens } from '@sacty/contracts/policy';
import type { ClaudeRates, PriceFile, PriceList, Rates } from '@sacty/contracts/pricing';
import type { AttemptRecord } from '@sacty/contracts/task';
import type { TokenCounts, TokenKind } from '@sacty/contracts/usage';

/** docker/test-provider.mjs が、1 回の試行に 1 度だけ付ける使用量。 */
export const fixtureTokens: Readonly<Record<ProviderName, TokenCounts>> = {
  codex: { input: 7000, cache_read: 3000, output: 1000 },
  claude: { input: 6000, cache_read: 3000, cache_write_short: 1000, output: 1000 },
};

/** 1 回の試行。金額は 100 万分の 1 ドル。undefined は不明を表し、0 と区別する。 */
export interface Row {
  provider: ProviderName;
  model: string;
  stage: string;
  lens?: string;
  code?: string;
  micro?: number;
}

/** 製品の計算を使わずに求めた金額。単価は 100 万トークンあたりなので、掛けた値がそのまま 100 万分の 1 ドルになる。 */
export function amount(rates: Rates, provider: ProviderName): number {
  const counts = Object.entries(fixtureTokens[provider]) as [TokenKind, number][];
  return Math.round(counts.reduce((sum, [kind, count]) => sum + count * (rates[kind] ?? Number.NaN), 0));
}

/** この単価のときに、記録に残るはずの行。担当とモデルは内蔵の割り当てから引く。 */
export function expectedRows(prices: PriceList) {
  type Outcome = Pick<Row, 'code' | 'micro'>;
  const row = (provider: ProviderName, role: string, stage: string, rest: Partial<Row> = {}): Row => {
    const { model = '' } = builtinAgent(provider, role);
    return { provider, model, stage, micro: amount(prices[provider][model].rates, provider), ...rest };
  };
  const observe = (provider: ProviderName, outcome: Outcome = {}): Row[] =>
    Object.values(Lens).map((lens) => row(provider, 'reviewer', 'observe', { lens, ...outcome }));
  return {
    observe,
    implement: (provider: ProviderName, outcome: Outcome = {}): Row =>
      row(provider, 'author', 'implement', outcome),
    /** 3 つの観点と総合判断。模擬の API は Codex の scope に最初だけ空の要約を返すので、取り直しが 1 行増える。 */
    judge: (provider: ProviderName): Row[] => {
      const rejected = row(provider, 'reviewer', 'observe', { lens: Lens.scope, code: 'invalid_output' });
      const repeated = provider === 'codex' ? [rejected] : [];
      return [...observe(provider), ...repeated, row(provider, 'lead', 'decide')];
    },
  };
}

/** Claude の入力と出力を半額にした設定と、それを当てはめた単価の一覧。 */
export function halvedPrices(list: PriceList): { file: PriceFile; prices: PriceList } {
  const prices = structuredClone(list);
  const claude: Record<string, ClaudeRates> = {};
  for (const [model, { rates }] of Object.entries(prices.claude)) {
    const { input = 0, output = 0 } = rates;
    claude[model] = { input: input / 2, output: output / 2 };
    Object.assign(rates, claude[model]);
  }
  return { file: { version: 1, prices: { claude } }, prices };
}

export function recordedRows(attempts: readonly AttemptRecord[]): Row[] {
  return attempts.map(({ agent, stage, lens, code, usage: { usd } }) => ({
    provider: agent.provider,
    model: agent.model ?? '',
    stage,
    lens,
    code,
    micro: usd === undefined ? undefined : Math.round(usd * 1_000_000),
  }));
}

/**
 * 比べるための表記。同時に動いた試行は終わる順が決まらないので、同じ担当の
 * 同じ工程が続く間だけ並べ替える。担当や工程が替わる順は、そのまま残す。
 */
export function describeRows(rows: readonly Row[]): string[] {
  const groups: Row[][] = [];
  for (const row of rows) {
    const [last] = groups.at(-1) ?? [];
    if (last?.provider === row.provider && last.stage === row.stage) groups.at(-1)?.push(row);
    else groups.push([row]);
  }
  return groups.flatMap((group) => group.map(describeRow).sort());
}

function describeRow({ provider, model, stage, lens, code, micro }: Row): string {
  const work = lens === undefined ? stage : `${stage}/${lens}`;
  return `${provider} ${model} ${work} ${code ?? 'ok'} ${micro ?? '不明'}`;
}

/**
 * 今の試行の環境だけがある、と言えない理由。見つからないことと、ほかの環境が
 * 残っていることは原因が違うので、分けて示す。
 */
export function environmentProblem(found: readonly string[], current: string): string | undefined {
  if (!found.includes(current)) {
    return `作業中の環境 ${current} を確認できません。見つかった環境: ${found.join(' ') || 'なし'}`;
  }
  const left = found.filter((name) => name !== current);
  return left.length > 0 ? `前の担当の環境が残っています。${left.join(' ')}` : undefined;
}

/** 出来事がこの順に起きたか。間にほかの出来事があってもよい。 */
export function follows(kinds: readonly string[], wanted: readonly string[]): boolean {
  let found = 0;
  for (const kind of kinds) if (kind === wanted[found]) found++;
  return found === wanted.length;
}
