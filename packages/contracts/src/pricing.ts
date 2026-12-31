/**
 * Prices are only for the control process. Nothing in this file except a
 * PriceSource may become part of a response, a request or a log.
 */
import type { ProviderName } from './config.js';
import type { TokenKind } from './usage.js';

/** US dollars for one million tokens. Zero means free. An absent rate is unknown. */
export type Rates = Partial<Record<TokenKind, number>>;

type WrittenRates<CacheWrite extends string> = Partial<
  Record<'input' | 'output' | 'cached_input' | CacheWrite, number>
>;
/** As an operator writes them. The names tell how long this provider keeps a cache. */
export type CodexRates = WrittenRates<'write_30m' | 'write_12h'>;
export type ClaudeRates = WrittenRates<'write_5m' | 'write_1h'>;

/** By the name of a built-in model. Every rate left out keeps the value that it would have without this entry. */
export interface PriceOverrides {
  /** Below `long` are the rates of a request that exceeds the limit for long context. */
  codex?: Record<string, CodexRates & { long?: CodexRates }>;
  claude?: Record<string, ClaudeRates>;
}

/**
 * The content of SACTY_PRICING_FILE as YAML, or of SACTY_PRICING_JSON. Only the
 * reader of the settings knows this format. Everything else uses `Pricing`.
 */
export interface PriceFile {
  version: 1;
  /** For every backend. */
  prices?: PriceOverrides;
  /** By the name of a backend in the settings of the control process. Each rate precedes the one above. */
  backends?: Record<string, PriceOverrides>;
}

/** Applies to a whole request if its input, cached or not, has more tokens than the limit. */
export interface LongContext {
  above: number;
  /** Multiplies every rate except that of the output. */
  input_factor: number;
  output_factor: number;
  /** Written by the operator for such a request. Each one takes the place of the multiplied rate as it is. */
  rates?: Rates;
}

export interface ModelPrice {
  rates: Rates;
  /** Other exact names of the same model. No name is ever matched by a part of it. */
  aliases?: string[];
  long_context?: LongContext;
  /** The operator has replaced at least one rate. */
  overridden?: true;
}

export type PriceList = Record<ProviderName, Record<string, ModelPrice>>;

/** Where a built-in price comes from. Public, unlike the prices of an operator. */
export interface PriceSource {
  provider: ProviderName;
  url: string;
  /** The day of the comparison, as YYYY-MM-DD. */
  confirmed: string;
  /** What the price covers and what it leaves out. */
  terms: string;
}

/** The built-in prices with the overrides applied. */
export interface Pricing {
  /** Names the built-in list. */
  edition: string;
  /** By edition. Keep the earlier ones, because stored amounts still name them. */
  sources: Record<string, PriceSource[]>;
  /** For every backend that is not listed below. */
  common: PriceList;
  /** Complete lists, so that nobody has to merge them again. */
  backends?: Record<string, PriceList>;
}

/**
 * The prices of one attempt, fixed in the transition that reserves it. They are
 * stored as evidence and never replaced, so a later price has no effect on it.
 */
export interface PriceBasis {
  edition: string;
  /** The name of the backend that the prices were selected for. */
  backend: string;
  provider: ProviderName;
  /** Every model of this provider, because a CLI can use more than the configured one. */
  models: Record<string, ModelPrice>;
}
