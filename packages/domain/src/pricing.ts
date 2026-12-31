/**
 * What the attempts of a task are worth at the prices that were fixed for them.
 * Every amount is exact or, if something is missing, a lower limit that names
 * the reason. Nothing is rounded here, and what is unknown never looks free.
 */
import type { ProviderName } from '@sacty/contracts/config';
import type { Usage } from '@sacty/contracts/job';
import type { ModelPrice, PriceBasis, Pricing } from '@sacty/contracts/pricing';
import {
  CostGap,
  type AttemptRecord,
  type CostSummary,
  type PricedUsage,
  type UsageRecord,
  type UsedAgent,
} from '@sacty/contracts/task';
import { TokenKind, type ModelUsage } from '@sacty/contracts/usage';

import { lookup } from './policy/shape.js';

/** The number of tokens that a rate is for. */
const unit = 1_000_000;
const tokenKinds = Object.values(TokenKind);
const cacheWrites: readonly TokenKind[] = [TokenKind.cacheWriteShort, TokenKind.cacheWriteLong];

/** Selects the prices of one attempt. Store them with its reservation. */
export function fixPrices(pricing: Pricing, backend: string, provider: ProviderName): PriceBasis {
  const list = lookup(pricing.backends ?? {}, backend) ?? pricing.common;
  return { edition: pricing.edition, backend, provider, models: list[provider] };
}

/** Expects a usage that validateResult has accepted. Whatever it lacks is recorded and never stops the work. */
export function priceUsage(usage: Usage, agent: UsedAgent, basis: PriceBasis | undefined): UsageRecord {
  const { details } = usage;
  // Among the totals, zero can also mean that the CLI has not reported an amount.
  const reported = details?.reported_usd ?? (usage.reported_usd || undefined);
  const estimate = reported !== undefined && { reported_usd: reported };
  if (details === undefined) return { status: 'undetailed', ...estimate };

  const { status, models = [] } = details;
  if (status === 'unstarted') return { status, usd: 0 };
  // A CLI that has run cannot have used nothing.
  if (status !== 'reported' || !models.some(hasTokens)) return { status: 'unreported', ...estimate };

  const priced = models.map((model) => priceModel(model, agent, basis));
  const complete = priced.every(({ gaps }) => gaps === undefined);
  const usd = total(priced, complete);
  return {
    status,
    models: priced,
    ...(usd !== undefined && { usd, edition: basis?.edition }),
    ...(usd !== undefined && !complete && { partial: true }),
    ...estimate,
  };
}

/** Pass the sources of the current settings, if they can be read. */
export function costSummary(records: readonly AttemptRecord[], sources: Pricing['sources'] = {}): CostSummary {
  // A repeated notice about an attempt adds nothing. The first record is the one that was fixed.
  const attempts = records.filter(({ id }, i) => records.findIndex((record) => record.id === id) === i);
  const usages = attempts.map(({ usage }) => usage);
  const unknown = usages.filter(({ usd }) => usd === undefined).length;
  const partial = usages.filter((usage) => usage.usd !== undefined && usage.partial === true).length;
  const usd = total(usages, attempts.length > 0 && unknown + partial === 0);
  const estimates = usages.map((usage) => usage.reported_usd).filter((amount) => amount !== undefined);
  const editions = new Set(usages.map(({ edition }) => edition).filter((name) => name !== undefined));
  return {
    attempts: attempts.length,
    ...(usd !== undefined && { usd }),
    unknown,
    partial,
    subscription: attempts.filter(({ agent }) => agent.auth === 'subscription').length,
    ...(estimates.length > 0 && { reported_usd: sum(estimates) }),
    reported: estimates.length,
    editions: [...editions].map((name) => {
      const known = lookup(sources, name);
      return { name, ...(known !== undefined && { sources: known }) };
    }),
  };
}

function hasTokens({ tokens, cache_write = 0 }: ModelUsage): boolean {
  return cache_write > 0 || tokenKinds.some((kind) => (tokens[kind] ?? 0) > 0);
}

function priceModel(usage: ModelUsage, agent: UsedAgent, basis: PriceBasis | undefined): PricedUsage {
  if (basis === undefined) return { ...usage, gaps: [CostGap.basis] };
  const name = usage.model ?? agent.model;
  const found = Object.entries(basis.models).find(
    ([model, { aliases = [] }]) => name !== undefined && (model === name || aliases.includes(name)),
  );
  if (found === undefined) return { ...usage, gaps: [CostGap.model] };

  const [pricedAs, price] = found;
  const { amount, gaps } = priceTokens(usage, price);
  const usd = total([{ usd: amount }], gaps.length === 0);
  return {
    ...usage,
    priced_as: pricedAs,
    ...(price.overridden === true && { overridden: true }),
    ...(usd !== undefined && { usd }),
    ...(gaps.length > 0 && { gaps }),
  };
}

/**
 * What the gaps name is left out or counted at the cheapest rate that can apply,
 * so the amount is never more than the whole one.
 */
function priceTokens(usage: ModelUsage, price: ModelPrice): { amount: number; gaps: CostGap[] } {
  const { tokens, cache_write: unspecified } = usage;
  const missing = tokenKinds.filter(
    (kind) => tokens[kind] === undefined && (unspecified === undefined || !cacheWrites.includes(kind)),
  );
  const lengths = possibleLengths(usage, price, !missing.some((kind) => kind !== 'output'));
  const gaps = new Set<CostGap>();
  if (missing.length > 0) gaps.add(CostGap.count);

  let amount = 0;
  for (const kind of tokenKinds) {
    const count = tokens[kind] ?? 0;
    if (count === 0) continue;
    const range = rateRange(price, [kind], lengths);
    if (range === undefined) {
      gaps.add(CostGap.rate);
      continue;
    }
    // A contract can make long requests cheaper, so the normal rate is not always the lower one.
    amount += count * range.lowest;
    if (range.lowest !== range.highest) gaps.add(CostGap.longContext);
  }
  if (unspecified !== undefined && unspecified > 0) {
    const range = rateRange(price, cacheWrites, lengths);
    if (range === undefined) {
      // A rate that is not known could be the cheaper one, so there is no lower limit.
      gaps.add(CostGap.rate).add(CostGap.cacheLifetime);
    } else {
      amount += unspecified * range.lowest;
      // Without a difference, such as in a free contract, the lifetime does not matter.
      if (lengths.some((long) => differs(price, cacheWrites, [long]))) gaps.add(CostGap.cacheLifetime);
      if (cacheWrites.some((kind) => differs(price, [kind], lengths))) gaps.add(CostGap.longContext);
    }
  }
  return { amount: amount / unit, gaps: Object.values(CostGap).filter((gap) => gaps.has(gap)) };
}

/** Whether the requests were long, with both answers if the counts do not tell. */
function possibleLengths(usage: ModelUsage, price: ModelPrice, inputKnown: boolean): boolean[] {
  if (price.long_context === undefined) return [false];
  const { tokens, cache_write = 0, single_request: single } = usage;
  const input = tokenKinds.filter((kind) => kind !== 'output').map((kind) => tokens[kind] ?? 0);
  const exceeds = sum([...input, cache_write]) > price.long_context.above;
  if (exceeds && single === true) return [true];
  // No request can be longer than all of them together.
  return !exceeds && inputKnown ? [false] : [false, true];
}

/** Undefined if one of the rates that can apply is not known. */
function rateRange(
  price: ModelPrice,
  kinds: readonly TokenKind[],
  lengths: readonly boolean[],
): { lowest: number; highest: number } | undefined {
  const rates = lengths.flatMap((long) => kinds.map((kind) => rateOf(price, kind, long)));
  const known = rates.filter((rate) => rate !== undefined);
  if (known.length < rates.length) return undefined;
  return { lowest: Math.min(...known), highest: Math.max(...known) };
}

function differs(price: ModelPrice, kinds: readonly TokenKind[], lengths: readonly boolean[]): boolean {
  const range = rateRange(price, kinds, lengths);
  return range !== undefined && range.lowest !== range.highest;
}

/** A rate that the operator has written for long requests is already the final one. */
function rateOf(price: ModelPrice, kind: TokenKind, long: boolean): number | undefined {
  const { rates, long_context: context } = price;
  const rate = rates[kind];
  if (!long || context === undefined) return rate;
  const factor = kind === 'output' ? context.output_factor : context.input_factor;
  return context.rates?.[kind] ?? (rate === undefined ? undefined : rate * factor);
}

/** Undefined instead of zero if the amounts are not complete, because nothing is known then. */
function total(parts: readonly { usd?: number }[], complete: boolean): number | undefined {
  const usd = sum(parts.map((part) => part.usd ?? 0));
  return complete || usd > 0 ? usd : undefined;
}

function sum(amounts: readonly number[]): number {
  return amounts.reduce((result, amount) => result + amount, 0);
}
