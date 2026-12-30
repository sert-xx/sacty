import type { Store } from '@sacty/contracts/store';

import type { CompareDecisions, Contexts } from './ports/contexts.js';
import type { Execution, Images } from './ports/execution.js';
import type { GitHub } from './ports/github.js';
import type { Pages } from './ports/pages.js';
import type { ReadSettings, Secrets } from './ports/settings.js';
import type { CreateDiff, Sources } from './ports/sources.js';

export type { CompareDecisions, Contexts, ContextSelection, KnowledgeProposal } from './ports/contexts.js';
export { executionCode, type Execution, type Images } from './ports/execution.js';
export {
  publicationFailure,
  type GitHub,
  type PublicationFailure,
  type Release,
  type Ruling,
} from './ports/github.js';
export { unconfirmedWrite, type Pages } from './ports/pages.js';
export type { ReadSettings, Secrets, Settings } from './ports/settings.js';
export type { CreateDiff, Sources, SurveyedProject } from './ports/sources.js';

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
  diff: CreateDiff;
  contexts: Contexts;
  compareDecisions: CompareDecisions;
  images: Images;
  execution: Execution;
  github: GitHub;
  pages: Pages;
  /** In milliseconds since the Unix epoch. */
  now: () => number;
}
