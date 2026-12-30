import type { Bundle, Config, ContextVersion, GitLayer } from '@sacty/contracts/config';
import type {
  ContextChange,
  ContextEdit,
  ContextFiles,
  ContextSnapshot,
  DecisionChanges,
} from '@sacty/contracts/task';

import type { Settings } from './settings.js';

export interface ContextSelection {
  /** Adds the decisions of this project. Without it, no decision is included. */
  project?: string;
  /** Requires a project. Layers on its own branch are read at this commit. */
  commit?: string;
}

/** Binds a proposed text to the evidence that a person has seen. */
export interface KnowledgeProposal {
  project: string;
  /** The text is a decision by a person. Otherwise it is a lesson from a task. */
  decision: boolean;
  /** A digest that changes with the evidence. It becomes part of the preview. */
  evidence: string;
  /** The versions fixed at intake. */
  versions: readonly ContextVersion[];
  /**
   * Called right before each write to Git. It rejects if the settings, the task
   * or the evidence have changed since the preview.
   */
  permit(): Promise<void>;
}

/** Compares only the text of the decisions of a project, not their commits. */
export type CompareDecisions = (before: Bundle, after: Bundle, project: string) => DecisionChanges;

/** The rules and documents that guide the agents. Git stays authoritative. */
export interface Contexts {
  /** The Git layers of a context, including the inherited ones. Nothing is fetched. */
  layers(config: Config, name: string): GitLayer[];
  /** Composes the named contexts from one state of each repository. */
  load(
    config: Config,
    names: readonly string[],
    selection: ContextSelection,
    signal?: AbortSignal,
  ): Promise<Record<string, ContextSnapshot>>;
  /** The original text for the editor. A writable layer may still be empty. */
  files(config: Config, name: string, signal?: AbortSignal): Promise<ContextFiles>;
  /** Writes only if the edit repeats the digest of its preview. */
  edit(settings: Settings, edit: ContextEdit, signal?: AbortSignal): Promise<ContextChange>;
  /** Like `edit`, but always as a draft pull request. */
  propose(
    settings: Settings,
    edit: ContextEdit,
    proposal: KnowledgeProposal,
    signal?: AbortSignal,
  ): Promise<ContextChange>;
}
