import type { Bundle, ContextVersion, GitDocument, GitLayer } from '../config.js';
import type { Citation } from '../policy.js';

/** Composed guidance, bound to the versions it was read from. */
export interface ContextSnapshot {
  /** Only when the text is edited. */
  documents?: GitDocument[];
  versions?: ContextVersion[];
  stages: Bundle;
  /** Identifies the stages only. */
  digest: string;
}

/** The guidance of a task or of the current settings. */
export interface ContextMaterial {
  digest: string;
  stages: Bundle;
  versions: ContextVersion[];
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
