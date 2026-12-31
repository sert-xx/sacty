/**
 * The results of tasks and their use by later ones. Reading an artifact never
 * permits its use: only `resolveReferences` and `checkSources` confirm that no
 * person has stopped it and that the current settings still allow it.
 */
export {
  artifactKind,
  findOutput,
  type FoundOutput,
  isInternal,
  loadArtifact,
  type Purpose,
  readArtifact,
  recordedTrial,
} from './outputs/artifact.js';
export { addInspection, addResponse, addTrial, bindEvidence, citedReferences } from './outputs/create.js';
export {
  checkSources,
  confirmTransfer,
  requireInspections,
  resolveReferences,
  type Source,
  type Sources,
  visibleAnswers,
  visibleReferences,
} from './outputs/sources.js';
export { createStudy, findStudy, type StudySource } from './outputs/study.js';
export { trialLabel } from './outputs/text.js';
