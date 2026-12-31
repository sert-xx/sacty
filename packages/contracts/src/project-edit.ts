import type { DefinitionVersion, definitionFiles, ProjectFault } from './project.js';
import type { Creator } from './task/input.js';

// How people look at the definition of a registered project and change it. Git
// stays authoritative: a change is a draft pull request to the registered
// repository, and none of these texts is ever stored outside of Git.

export type DefinitionFile = keyof typeof definitionFiles;

/** Complete texts. A file that does not exist is left out, unlike an empty one. */
export type DefinitionTexts = { [File in DefinitionFile]?: string };

/** Either texts or an earlier version. It never says who sends it or where it goes. */
export interface ProjectEdit {
  /**
   * The digest of the displayed version. It covers both files and nothing else, so
   * that nobody has to edit again after an unrelated commit of the same repository.
   */
  base: string;
  /** The files to replace as a whole. One that is left out stays as it is. */
  files?: DefinitionTexts;
  /** A commit from the displayed history. A file that it does not have is removed. */
  restore?: string;
  /** One line. It becomes visible in Git. */
  reason: string;
  /** Without it, the change is only checked. */
  preview?: string;
}

/** The kinds in the order in which people should read them. */
export const ImpactKind = {
  /** A limit, a mandatory check or a protection no longer applies. */
  loosened: 'loosened',
  /** Something that works now cannot be used any more. */
  lost: 'lost',
  gained: 'gained',
  changed: 'changed',
} as const;
export type ImpactKind = (typeof ImpactKind)[keyof typeof ImpactKind];

/** What a change means for new requests. Accepted ones keep their definition. */
export interface SettingsImpact {
  kind: ImpactKind;
  /** The name of the target. Absent if it concerns the whole project. */
  target?: string;
  /** Written like the message of a fault. */
  message: string;
  /** Who still has to decide or to do something before it takes effect. Absent if nobody has to. */
  needs?: 'operator' | 'editor';
}

export const ProposalState = {
  /** Waits for a person in Git. New requests still use the definition as it is. */
  open: 'open',
  /** Open, but the definition is no longer the one that it was made for. */
  outdated: 'outdated',
  /** Closed without a merge. */
  closed: 'closed',
  /** Merged, and new requests use exactly this definition. */
  applied: 'applied',
  /** Merged, but the definition is another one now. */
  differs: 'differs',
} as const;
export type ProposalState = (typeof ProposalState)[keyof typeof ProposalState];

/** A pull request that Sacty has made. Git is asked for its state every time. */
export interface SettingsProposal {
  url: string;
  state: ProposalState;
  /**
   * Of the definition as the pull request has it, like the digest of a version.
   * Only absent if it was altered and has no readable definition any more.
   */
  digest?: string;
  /** Part of the name of its branch. It leads to the person here, but says nothing about them in Git. */
  reference: string;
  /** Who has confirmed exactly this, the first one first. Absent if this installation does not know. */
  requested_by?: Creator[];
  /**
   * Set if it is not, or no longer, just what was confirmed. Somebody has updated
   * its branch, for example. The people here have asked for the original change
   * and have not confirmed what is there now. Without a record, there are none.
   */
  altered?: { requested_by?: Creator[] };
}

/** A commit of the default branch that has changed one of the files. */
export interface DefinitionCommit {
  commit: string;
  /** In milliseconds since the Unix epoch. */
  at: number;
  title: string;
}

/** The definition as it is in Git, even if no request can use it. */
export interface ProjectSettings extends DefinitionVersion {
  /** The default branch, which every new request reads. */
  branch: string;
  files: DefinitionTexts;
  /** Why the text of an existing file is left out above. It can still be replaced as a whole. */
  withheld?: Partial<Record<DefinitionFile, string>>;
  /** Why no request can use the definition. It can be repaired all the same. */
  definition_fault?: ProjectFault;
  /** Why no pull request can be made from here, and who can change that. The difference is still available. */
  unwritable?: string;
  /** The latest ones first. Only these can be restored. */
  history: DefinitionCommit[];
  /**
   * Only from the latest pull requests of the repository, so there can always be older
   * ones. With `unwritable`, nobody may have looked at all.
   */
  proposals: SettingsProposal[];
}

/** A checked change that has not been sent. */
export interface ProjectChange {
  /** The registered repository and the branch, which are the only possible destination. */
  url: string;
  branch: string;
  /** The version that it applies to. Any later commit needs another check. */
  commit: string;
  /** The definition with this change, like the digest of a version. */
  digest: string;
  /** Everything that becomes visible in Git besides the files. */
  title: string;
  body: string;
  /** Absent if it would show what looks like a credential. */
  diff?: string;
  /** Only without a difference: the reason, and the new texts to look at instead. A removed file is left out. */
  concealed?: { message: string; files: DefinitionTexts };
  impacts: SettingsImpact[];
  /** Why this change cannot be sent from here, and who can change that. */
  unwritable?: string;
  /** Has to be repeated to send exactly this change. Absent if it cannot be sent. */
  preview?: string;
}

/** A change is only checked, or it has become a pull request, possibly by an earlier call. */
export type ProjectEditResult =
  { change: ProjectChange; proposal?: never } | { proposal: SettingsProposal; change?: never };
