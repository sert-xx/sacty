import type { Request, Result } from '@sacty/contracts/job';
import type { ModelUsage, TokenCounts, UsageDetails } from '@sacty/contracts/usage';
import { reportedModel } from '@sacty/contracts/usage';
import { validDetails } from '@sacty/domain/job';

import { isRecord } from './sources/query.js';

// The numbers come from the CLIs themselves. They explain a cost, but they are
// no proof of it. Whatever a CLI leaves out stays out and never becomes zero.

/** A CLI was started, but has left nothing that can be counted. */
export const unreported: Readonly<UsageDetails> = Object.freeze({ status: 'unreported' });

/**
 * Adds the reason to a result that has no report. Only for a request that asks,
 * because a controller of an earlier version refuses the field.
 */
export function withStatus(request: Request, result: Result, status: 'unreported' | 'unstarted'): Result {
  const { usage } = result;
  const asking = request.usage_details === true && request.stage !== 'verify';
  if (!asking || usage.details !== undefined) return result;
  return { ...result, usage: { ...usage, details: { status } } };
}

/** Keeps only the estimate. A usage without its models could be priced as another one. */
export function withoutModels({ reported_usd: cost }: UsageDetails): UsageDetails {
  return cost === undefined ? unreported : { ...unreported, reported_usd: cost };
}

/**
 * The number of an AWS account is part of an ARN. Such a name has no public price,
 * so nothing but the name is lost.
 */
const accountName = /^arn:|(?<!\d)\d{12}(?!\d)/i;

function publicName(name: string): string {
  return accountName.test(name) ? 'private-model' : name;
}

/**
 * The official name of a model, which Claude Code states itself beside a dated or
 * another name. For any other service, its meaning has not been confirmed.
 */
export function officialModel(usage: unknown): string | undefined {
  if (!isRecord(usage) || usage.provider !== 'firstParty') return undefined;
  return typeof usage.canonicalModel === 'string' ? usage.canonicalModel : undefined;
}

/**
 * Several models get a name that no price has. Otherwise the counts would be
 * priced as if one of them had used everything.
 */
function jointName(models: readonly string[]): string | undefined {
  const names = models.map(publicName);
  if (names.length <= 1) return names[0];
  const joint = `mixed:${names.join('/')}`;
  return reportedModel.test(joint) ? joint : 'mixed';
}

/**
 * Codex counts as input what it reads from a cache or writes to one as well. It
 * reports no cost and does not tell how long a cache is kept. The models come
 * from its notices. Without any, the usage names none.
 */
export function codexDetails(usage: unknown, models: readonly string[] = []): UsageDetails {
  if (!isRecord(usage)) return unreported;
  const total = count(usage.input_tokens);
  const read = count(usage.cached_input_tokens);
  const written = count(usage.cache_write_input_tokens);
  const rest = (total ?? 0) - (read ?? 0) - (written ?? 0);
  // A part cannot be larger than the whole, and nobody knows which number is wrong.
  if (total !== undefined && !(rest >= 0)) return unreported;
  const complete = total !== undefined && read !== undefined && written !== undefined;
  const tokens = {
    input: complete ? rest : undefined,
    cache_read: read,
    output: count(usage.output_tokens),
  };
  return report([modelUsage(tokens, written, usage.reasoning_output_tokens, jointName(models))]);
}

/** Claude Code counts input and both uses of a cache apart, for each model that it has used. */
export function claudeDetails(envelope: Record<string, unknown>): UsageDetails {
  const { modelUsage: named, total_cost_usd: cost, usage } = envelope;
  const total = isRecord(usage) ? usage : {};
  // One model can be listed under two names, but a report must not name it twice.
  const entries = Object.entries(isRecord(named) ? named : {});
  const groups = Map.groupBy(entries, ([name, value]) => publicName(officialModel(value) ?? name));
  const models = [...groups].map(([name, group]) => {
    const add = (field: string): number | undefined =>
      sum(group.map(([, value]) => (isRecord(value) ? count(value[field]) : undefined)));
    const tokens = {
      input: add('inputTokens'),
      cache_read: add('cacheReadInputTokens'),
      output: add('outputTokens'),
    };
    return modelUsage(tokens, add('cacheCreationInputTokens'), add('thinkingTokens'), name);
  });
  if (models.length === 0) {
    const tokens = {
      input: count(total.input_tokens),
      cache_read: count(total.cache_read_input_tokens),
      output: count(total.output_tokens),
    };
    const { output_tokens_details: output } = total;
    const reasoning = isRecord(output) ? output.thinking_tokens : undefined;
    models.push(modelUsage(tokens, count(total.cache_creation_input_tokens), reasoning));
  }
  return report(withLifetimes(models, total.cache_creation), cost);
}

/**
 * The lifetimes are only reported for all models together. They are assigned if
 * a single model can have written all of it, and never divided.
 */
function withLifetimes(models: ModelUsage[], lifetimes: unknown): ModelUsage[] {
  if (!isRecord(lifetimes)) return models;
  const short = count(lifetimes.ephemeral_5m_input_tokens);
  const long = count(lifetimes.ephemeral_1h_input_tokens);
  const [writer, ...others] = models.filter(({ cache_write: written }) => written !== 0);
  if (writer === undefined || others.length > 0 || short === undefined || long === undefined) return models;
  if (writer.cache_write !== short + long) return models;
  const tokens = { ...writer.tokens, cache_write_short: short, cache_write_long: long };
  const assigned = reported({ ...writer, tokens, cache_write: undefined });
  return models.map((usage) => (usage === writer ? assigned : usage));
}

function modelUsage(
  tokens: TokenCounts,
  written: number | undefined,
  thinking: unknown,
  model?: string,
): ModelUsage {
  // It is part of the output and only shown, so a wrong one does not spoil the rest.
  const reasoning = count(thinking);
  const plausible = reasoning !== undefined && reasoning >= 0 && reasoning <= (tokens.output ?? 0);
  return reported({
    model,
    tokens: reported(tokens),
    cache_write: written,
    reasoning: plausible ? reasoning : undefined,
  });
}

/** The counts and the estimate are checked apart, because one can be right without the other. */
function report(models: ModelUsage[], cost?: unknown): UsageDetails {
  const estimate: UsageDetails = { ...unreported, ...(typeof cost === 'number' && { reported_usd: cost }) };
  const rest = validDetails(estimate) ? estimate : unreported;
  const details: UsageDetails = { ...rest, status: 'reported', models };
  // No turn works without any input, so nothing but zeros is not a report.
  return models.some(used) && validDetails(details) ? details : rest;
}

function used({ cache_write: written = 0, tokens }: ModelUsage): boolean {
  return written > 0 || Object.values(tokens).some((tally) => (tally ?? 0) > 0);
}

/** Undefined if nothing was reported. Anything but an exact integer becomes NaN, which no check accepts. */
function count(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  return Number.isSafeInteger(value) ? (value as number) : NaN;
}

/** Undefined if a part was not reported, because the others would look like the whole sum. */
function sum(parts: readonly (number | undefined)[]): number | undefined {
  const known = parts.filter((part) => part !== undefined);
  return known.length < parts.length ? undefined : known.reduce((total, part) => total + part, 0);
}

/** Leaves out every field that the CLI has not reported. */
function reported<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, field]) => field !== undefined)) as T;
}
