/**
 * The kinds of tokens that have a price of their own. No token belongs to two of
 * them. A provider keeps a cache for a short or a long time, and what that means
 * in minutes is up to the provider.
 */
export const TokenKind = {
  /** Neither read from a cache nor written to one. */
  input: 'input',
  cacheRead: 'cache_read',
  cacheWriteShort: 'cache_write_short',
  cacheWriteLong: 'cache_write_long',
  /** Includes the reasoning. */
  output: 'output',
} as const;
export type TokenKind = (typeof TokenKind)[keyof typeof TokenKind];

/** The most models that one report can name, and the form of a name. Anything else is not a report. */
export const maxReportedModels = 16;
export const reportedModel = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;

/** An absent count was not reported. It never stands for zero. */
export type TokenCounts = Partial<Record<TokenKind, number>>;

/** What one model has used in one attempt. Only the runtime knows how each CLI counts. */
export interface ModelUsage {
  /**
   * As the CLI names it, by the official name if it states one as well. Absent if
   * it names none. The configured model never fills this gap. A runtime replaces a
   * name that holds the number of an account. It also uses a name of its own, which
   * no price has, for the sum of several models that nobody can divide.
   */
  model?: string;
  tokens: TokenCounts;
  /** Cache writes that the CLI reports without their lifetime. They are in none of the counts above. */
  cache_write?: number;
  /** Already part of the output. Only for display. */
  reasoning?: number;
  /** Proven to be one API request. If absent, the counts can be the sum of several requests. */
  single_request?: true;
}

export const UsageStatus = {
  reported: 'reported',
  /** The CLI was started, but has left no usable report. */
  unreported: 'unreported',
  /** The CLI was never started, so nothing was used. */
  unstarted: 'unstarted',
} as const;
export type UsageStatus = (typeof UsageStatus)[keyof typeof UsageStatus];

/** What a runtime returns about the usage, but only if the request asks for it. */
export interface UsageDetails {
  status: UsageStatus;
  /** Never empty. Present if and only if the status is reported. */
  models?: ModelUsage[];
  /** The estimate of the CLI in US dollars. Zero is a report as well, and it can come without any counts. */
  reported_usd?: number;
}
