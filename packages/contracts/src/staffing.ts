import type { ProviderName } from './config.js';
import type { Stage } from './policy.js';
import type { Creator, Task, UsedAgent } from './task.js';

export type AgentStage = Exclude<Stage, 'verify'>;
export interface Reassignment {
  revision: number;
  stage: AgentStage;
  provider: ProviderName | 'auto';
  when: 'next' | 'restart';
}

/** This is a preference inside the grant fixed at intake, never a new grant. */
export interface StagePreference {
  provider: ProviderName;
  revision: number;
}
export type Preferences = Partial<Record<AgentStage, StagePreference>>;

export interface AgentOption extends UsedAgent {
  /** Name of the destination without paths, credentials or query parameters. */
  destination?: string;
  /** Current base estimate in USD per million tokens. Actual prices are fixed when reserved. */
  rates?: { input?: number; output?: number };
}

export interface StageOptions {
  stage: AgentStage;
  choices: AgentOption[];
  preferred?: ProviderName;
  current?: ProviderName;
  /** Unfinished attempts that must be discarded together. */
  restart: number;
}

export interface Staffing {
  reassign(id: string, move: Reassignment, by: Creator, signal?: AbortSignal): Promise<Task>;
}
