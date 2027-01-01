import type { DefinitionVersion } from '../project.js';
import type { CatalogRecipient } from './http.js';
import type { Task } from './task.js';

/** Omit preview to see the conditions. Confirming them never authorizes implementation. */
export interface DevelopmentRequest {
  revision: number;
  target?: string;
  environment?: string;
  backend?: string;
  preview?: string;
}

export type DevelopmentKind = 'plan' | 'inspect';
export type ChangedCondition =
  | 'target'
  | 'base'
  | 'context'
  | 'scope'
  | 'environment'
  | 'checks'
  | 'publication'
  | 'recipients'
  | 'settings';

/** Only values for display, never the checkout directory, private commands or secret references. */
export interface DevelopmentConditions {
  kind: DevelopmentKind;
  target: string;
  repository: string;
  branch: string;
  base: string;
  context_commit: string;
  source_paths?: string[];
  allowed_paths?: string[];
  backend: string;
  environment: string;
  image: string;
  checks: string[];
  conditional: number;
  comparison: boolean;
  draft?: string;
  recipients: CatalogRecipient[];
  /** Advice read at confirmation time. No command text or credential values. */
  notices?: string[];
  /** A plan can still be discussed, but the pinned rules preclude implementation. */
  implementation_stop?: string;
}

/** Identifies the older evidence of an answer even after the task changes its working base. */
export interface AnswerOrigin {
  refs: string[];
  base: string;
  definition: DefinitionVersion;
  target?: string;
  pin_digest: string;
  pin_revision?: number;
}

export interface Development {
  revision: number;
  /** Reuse identical, digest-checked source snapshots. Zero denotes the intake evidence. */
  base_revision: number;
  proof: string;
  conditions: DevelopmentConditions;
  origins: AnswerOrigin[];
  changed: ChangedCondition[];
}

export interface DevelopmentPreview {
  kind: 'preview';
  revision: number;
  preview: string;
  conditions: DevelopmentConditions;
  /** Present only when rechecking a previously confirmed working agreement. */
  previous?: DevelopmentConditions;
  changed: ChangedCondition[];
  /** The previous proposal is no longer applicable. A new reading is required before approval. */
  reread: boolean;
}

export type DevelopmentResult = DevelopmentPreview | { kind: 'prepared'; task: Task };
