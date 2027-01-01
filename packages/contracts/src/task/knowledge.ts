import type { Bundle, ContextVersion, GitDocument, GitLayer } from '../config.js';
import type { Entry } from '../job.js';
import type { Citation } from '../policy.js';
import type { CatalogRecipient } from './http.js';

/** What became of one rule or skill that a layer contains. */
export const ItemUse = {
  adopted: 'adopted',
  /** A later layer defines the same name. */
  replaced: 'replaced',
  /** A later layer has removed it. */
  removed: 'removed',
  /** An earlier layer protects the name, so that its own item stays in use. */
  refused: 'refused',
  /** Another item of the same layer takes precedence. */
  shadowed: 'shadowed',
} as const;
export type ItemUse = (typeof ItemUse)[keyof typeof ItemUse];

export interface LayerItem {
  kind: 'rule' | 'skill';
  /** Absent for a rule, which has no name. */
  name?: string;
  source: string;
  use: ItemUse;
  /** The source or the layer that decided against the item. */
  by?: string;
  locked?: boolean;
}

/** Something that a person should know although it does not stop the work. */
export interface ContextWarning {
  source: string;
  /** A file-level warning that also needs to be shown before choosing this project. */
  code?: 'codex_commands_ignored';
  /** Contains neither a value of a setting nor a path on the host. */
  message: string;
}

/**
 * How guidance in the format sacty-v1 was composed. The preview and the task
 * show the same record. Guidance in any other format has none.
 */
export interface ContextRecord {
  format: 'sacty-v1';
  /** Changes whenever the same layers could lead to another result. */
  reader: number;
  /** Every rule and skill that was found, in the order of the layers. */
  items: LayerItem[];
  /** Describes the packed files by their path in the guide directory. Its digest identifies the pack. */
  files?: Record<string, Entry>;
  /** The packed files that are executable. A worker cannot run any other one. */
  scripts?: string[];
  warnings: ContextWarning[];
}

/** Composed guidance, bound to the versions it was read from. Not part of any response. */
export interface ContextSnapshot {
  /** Only when the text is edited. */
  documents?: GitDocument[];
  versions?: ContextVersion[];
  stages: Bundle;
  /** Identifies the stages only. They name the pack, so its files are covered as well. */
  digest: string;
  record?: ContextRecord;
  /**
   * Every repository URL and every directory of this host that was read. Compare
   * all of them with the access that the operator grants now.
   */
  origins?: string[];
  /**
   * At least one origin was only permitted because it can be read without a
   * login. If absent, the operator had granted all of them, and still has to.
   */
  anonymous?: true;
}

/** The guidance of a task or of the current settings. */
export interface ContextMaterial {
  digest: string;
  stages: Bundle;
  versions: ContextVersion[];
  record?: ContextRecord;
}

/** A layer without its path on the host, which must not leave the control process. */
export type PublicLayer = Omit<GitLayer, 'path'> & { path?: never };

/** The original text of one profile. Both lists have the same order. */
export interface ContextFiles {
  layers: PublicLayer[];
  documents: GitDocument[];
}

/** Without a preview, the change is only checked. */
export interface ContextEdit {
  profile: string;
  issue?: number;
  layer: string;
  /** The commit of the displayed text. */
  commit: string;
  file: string;
  text: string;
  preview?: string;
}

/** The state of a proposal on GitHub. Only a merged one has changed the rules. */
export type PullState = 'open' | 'merged' | 'closed';

export interface ContextChange {
  applies?: string[];
  /** The digest that has to be repeated to save the change. */
  preview: string;
  base: string;
  path: string;
  diff: string;
  policy: string;
  digest: string;
  /** Only after the change has been saved. */
  commit?: string;
  url?: string;
  /** Only of a pull request. A repeated confirmation finds it even if it was merged or closed. */
  pull?: PullState;
}

/** How the shared decisions differ from those fixed at intake. */
export interface DecisionChanges {
  added?: string[];
  changed?: string[];
  removed?: string[];
  versions?: ContextVersion[];
}

/** The record from which a task derives a lesson. */
export interface Study {
  ref: string;
  fingerprint: string;
}

export interface LearnRequest {
  revision: number;
  ref: string;
  note?: string;
  /** Like those of a new request. */
  recipients?: CatalogRecipient[];
}

/** Without a preview, the proposal is only checked. */
export interface KnowledgeRequest {
  revision: number;
  layer: string;
  name: string;
  /** Only to propose a decision made by a person, like the fields below. */
  ref?: string;
  when?: string;
  rule?: string;
  preview?: string;
}

/** The receipt of a proposed draft pull request. */
export interface KnowledgePR extends KnowledgeRequest {
  edition: string;
  base: string;
  commit: string;
  url: string;
}

export interface KnowledgePreview extends ContextChange {
  project?: string;
  origin_commit?: string;
  edition: string;
  source: string;
  ref: string;
  repository: string;
  branch: string;
  assignment: string;
  evidence: Citation[];
  assumptions?: string[];
  unknowns?: string[];
}
