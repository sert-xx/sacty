export type { Feed, Jira } from './ports/automation.js';
export type { ReviewGateway } from './ports/github.js';
import type { Store } from '@sacty/contracts/store';

import type { CompareDecisions, Contexts } from './ports/contexts.js';
import type { Definitions, ProposalRecords } from './ports/definitions.js';
import type { Execution, Images } from './ports/execution.js';
import type { GitHub } from './ports/github.js';
import type { Pages } from './ports/pages.js';
import type { Projects } from './ports/projects.js';
import type { ReadSettings, Secrets } from './ports/settings.js';
import type { CreateDiff, Sources, StatedVersions } from './ports/sources.js';

export type { CompareDecisions, Contexts, ContextSelection, KnowledgeProposal } from './ports/contexts.js';
export type {
  DefinitionReading,
  Definitions,
  EarlierProposal,
  FoundProposal,
  PreparedChange,
  ProposalRecord,
  ProposalRecords,
  RegisteredSource,
} from './ports/definitions.js';
export { exceedsTransfer, executionCode, type Execution, type Images } from './ports/execution.js';
export {
  publicationFailure,
  type GitHub,
  type PublicationFailure,
  type Release,
  type Ruling,
} from './ports/github.js';
export { unconfirmedWrite, type Pages } from './ports/pages.js';
export type {
  ProjectGuidance,
  ProjectReading,
  ProjectRefusal,
  ProjectRequest,
  Projects,
  ResolvedProject,
  TargetAccess,
} from './ports/projects.js';
export type { ReadSettings, Secrets, Settings } from './ports/settings.js';
export {
  truncatedListing,
  type CreateDiff,
  type Sources,
  type StatedVersions,
  type SurveyedProject,
} from './ports/sources.js';

/**
 * Everything outside the process that the application needs. An adapter rejects
 * with an error whose message is written for people and holds neither a secret
 * nor raw output. If callers have to tell failures apart, it has a `code`.
 */
export interface Ports {
  store: Store;
  settings: ReadSettings;
  secrets: Secrets;
  sources: Sources;
  /** Without it, a verification does not mention a changed version that does not fit. */
  statedVersions?: StatedVersions;
  diff: CreateDiff;
  contexts: Contexts;
  /** Without it, no request for a project that a URL registers can be accepted. */
  projects?: Projects;
  /** Without it, the definition of a registered project can neither be shown as text nor changed. */
  definitions?: Definitions;
  /** Without it, a change of a definition can be checked but not sent, because nobody could be named for it. */
  proposalRecords?: ProposalRecords;
  compareDecisions: CompareDecisions;
  images: Images;
  execution: Execution;
  github: GitHub;
  wiki?: import('./ports/wiki.js').Wiki;
  jira?: import('./ports/automation.js').Jira;
  pages: Pages;
  operate?: import('@sacty/contracts/operations').Operate;
  /** In milliseconds since the Unix epoch. */
  now: () => number;
}
