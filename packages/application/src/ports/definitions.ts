import type { Config } from '@sacty/contracts/config';
import type { DefinitionVersion, ProjectFault, ProposalPermission } from '@sacty/contracts/project';
import type {
  DefinitionCommit,
  DefinitionTexts,
  ProjectEdit,
  SettingsImpact,
  SettingsProposal,
} from '@sacty/contracts/project-edit';

import type { ProjectRefusal } from './projects.js';

/** A registration that is in force and whose repository the operator permits to read. */
export interface RegisteredSource {
  config: Config;
  name: string;
  /** The registered URL. Nothing else can be read as the definition or receive a change of it. */
  url: string;
}

/** Without the people, whom Git does not know. */
export interface FoundProposal extends Omit<SettingsProposal, 'altered' | 'requested_by'> {
  /**
   * Set if it has something else than the one commit of a proposal. `extended`
   * still has such a commit below what others have added. With `replaced`, only
   * the name of the branch is left, which proves nothing without a record.
   */
  altered?: 'extended' | 'replaced';
}

/** What is there for a reference, beside what the edit that it was looked up with leads to. */
export interface EarlierProposal extends FoundProposal {
  /**
   * The digest of the definition with this edit, whatever the pull request has now.
   * Undefined if the version that the edit was made for cannot be found any more.
   */
  wanted?: string;
}

/** Holds the texts as they are. The application decides what a person may see of them. */
export interface DefinitionReading extends DefinitionVersion {
  /** The default branch, without `refs/heads/`. */
  branch: string;
  files: DefinitionTexts;
  /** The version, the texts and the history are still there, so that people can repair it. */
  definition_fault?: ProjectFault;
  permission: ProposalPermission;
  /** Only commits of the default branch that changed one of the files, the latest ones first. */
  history: DefinitionCommit[];
  /**
   * Only pull requests on a branch that a call of `propose` can have made, also
   * if others have altered them since. Empty without a permission to propose.
   */
  proposals: FoundProposal[];
  fault?: never;
}

/** One change against the version that is in force. */
export interface PreparedChange {
  base: DefinitionVersion;
  branch: string;
  /** Both complete, also with a file that the change leaves alone. */
  before: DefinitionTexts;
  after: DefinitionTexts;
  /** Of the texts after the change, like the digest of a version. */
  digest: string;
  diff: string;
  /**
   * Together with the files, everything that `propose` writes. They have the
   * reason, but nothing about the person. The same edit of the same version always
   * leads to the same texts, or nobody could confirm them.
   */
  title: string;
  body: string;
  impacts: SettingsImpact[];
  permission: ProposalPermission;
  /** Why the result must not be proposed, although it can be shown. For example, it would stop the project. */
  refusal?: string;
  fault?: never;
}

/**
 * The definitions in the repositories of registered projects. Every call reads
 * Git anew. An error with the code `conflict` asks the person to check the change
 * again. After any other one the outcome can be unknown, and its message tells
 * what to look at. The same call is always safe to repeat.
 */
export interface Definitions {
  read(source: RegisteredSource, signal?: AbortSignal): Promise<DefinitionReading | ProjectRefusal>;
  /**
   * Works out a change and writes nothing. It compares nothing with the base of
   * the edit. A commit to restore has to be in the history, since a server also
   * has those of forks. The refusal is about a text that is no definition at all.
   */
  prepare(
    source: RegisteredSource,
    edit: ProjectEdit,
    signal?: AbortSignal,
  ): Promise<PreparedChange | ProjectRefusal>;
  /**
   * Finds what an earlier call of `propose` has made, in any state and also if
   * the definition has changed since. If it has other content than that of the
   * edit, it is returned as altered and never as the change of this edit. Only a
   * record can tell whether others have altered it or the edit is another one. It
   * rejects if the pull request has another destination. Undefined only if it is
   * certain that there is none.
   */
  find(
    source: RegisteredSource,
    edit: ProjectEdit,
    reference: string,
    signal?: AbortSignal,
  ): Promise<EarlierProposal | undefined>;
  /**
   * Makes one commit on top of the base and a draft pull request, on a branch
   * whose name has the reference. It continues what an interrupted call has left
   * there and never makes a second one, also if the reply gets lost. The permission
   * has to stand here as well, and decides where the change goes. It never merges.
   */
  propose(
    source: RegisteredSource,
    change: PreparedChange,
    reference: string,
    /** Rejects if the settings of the source are no longer in force. Ask before every visible step. */
    permit: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<FoundProposal>;
}

export type { ProposalRecord, ProposalRecords } from '@sacty/contracts/store';
