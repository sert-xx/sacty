/** The history of the agents. All of it is shown to clients, so it holds amounts but never a rate. */
import type { Auth, ProviderName } from '../config.js';
import type { ObserverName, Stage } from '../policy.js';
import type { PriceSource } from '../pricing.js';
import { UsageStatus, type ModelUsage } from '../usage.js';

/** The agent that an attempt was reserved for. It names neither a connection nor a secret. */
export interface UsedAgent {
  provider: ProviderName;
  /** As configured. The usage tells which models have really run. */
  model?: string;
  auth: Auth['mode'];
}

/** Why an amount is only a lower limit, or why there is none. */
export const CostGap = {
  /** The attempt has no usable prices. */
  basis: 'basis',
  /** The prices do not cover this model, or nobody knows which one has used the tokens. */
  model: 'model',
  /** The CLI has not reported one of the counts. */
  count: 'count',
  /** The model has no rate for one of the counts. */
  rate: 'rate',
  /** Cache writes without a lifetime. They are counted at the cheaper rate if both are known. */
  cacheLifetime: 'cache_lifetime',
  /** Some requests may have cost more, because only their sum is known. */
  longContext: 'long_context',
} as const;
export type CostGap = (typeof CostGap)[keyof typeof CostGap];

export interface PricedUsage extends ModelUsage {
  /** The model whose price was used. Without a reported one, it is the configured model and an assumption. */
  priced_as?: string;
  /** The operator has replaced at least one rate of this model. */
  overridden?: true;
  /** In US dollars, not rounded. Absent if nothing could be priced. */
  usd?: number;
  /** Absent if the amount is complete. */
  gaps?: CostGap[];
}

export const RecordedStatus = {
  ...UsageStatus,
  /** The runtime or a service in between cannot return the details. The work itself is not affected. */
  undetailed: 'undetailed',
  /** The attempt was sent, but it ended without a result that could be received. */
  unobserved: 'unobserved',
} as const;
export type RecordedStatus = (typeof RecordedStatus)[keyof typeof RecordedStatus];

/** What one attempt has used and what that is worth. It is calculated once and never again. */
export interface UsageRecord {
  status: RecordedStatus;
  /** Present if and only if the status is reported. */
  models?: PricedUsage[];
  /**
   * The sum over the models at the prices of the API, in US dollars and not
   * rounded. It is not an invoice. Zero if the CLI was never started, and absent
   * if nothing could be priced.
   */
  usd?: number;
  /** The amount above is only a part of the whole one. */
  partial?: true;
  /** The estimate of the CLI. Never add it to the amount above or replace one with the other. */
  reported_usd?: number;
  /** Names the built-in prices behind the amount. */
  edition?: string;
}

/** One attempt of an agent that has ended. A verification has none, because it only runs commands. */
export interface AttemptRecord {
  /** A stage-specific choice is not a default for later stages. */
  assigned?: true;
  /** The ID of the attempt. A task never has two records with the same one. */
  id: string;
  /** The task revision that stored it. */
  revision: number;
  stage: Stage;
  lens?: ObserverName;
  part?: number;
  /** Copied from the attempt. Identifies the version together with its amendments. */
  digest: string;
  agent: UsedAgent;
  started: number;
  /**
   * Why the result was not accepted. Absent if it was. It is `unknown` if the
   * attempt was cut off by a person or together with another one. Beside an
   * unobserved usage, no code proves that the provider could not be used.
   */
  code?: string;
  usage: UsageRecord;
  /** The digest of the prices that were fixed for this attempt. */
  price_digest?: string;
}

/** The attempts of a task taken together. Derived for display and never stored. */
export interface CostSummary {
  /** The number of records. Attempts that are still running are not among them. */
  attempts: number;
  /** The sum of all known amounts. It is the whole amount only if both counts below are zero. */
  usd?: number;
  /** Attempts without any amount. */
  unknown: number;
  /** Attempts with a partial amount. */
  partial: number;
  /** Attempts that a subscription covers. Their amount was not charged like this. */
  subscription: number;
  /** The sum of the estimates of the CLIs, and the number of attempts that have one. */
  reported_usd?: number;
  reported: number;
  /** Every edition in use. Without sources, this release no longer knows them. */
  editions: { name: string; sources?: PriceSource[] }[];
}
