/**
 * The rules that compare recorded checks: with the registered commands, with
 * the base and with earlier versions. None of them turns a hint into a verdict.
 */
export type { TestChanges } from './verification/changes.js';
export { checkNotes, testChanges, verificationReport } from './verification/changes.js';
export { failedChecks, failureFingerprint } from './verification/checks.js';
export { failedTestLines, testEditRuns, testEdits } from './verification/edits.js';
export { observationSeal, workerEvidence } from './verification/evidence.js';
export { testIndices } from './verification/files.js';
export type { PlaceConflict } from './verification/places.js';
export { conflictingPlaces, listConflicts, placeNotes, versionNotes } from './verification/places.js';
export type { EarlierRun, RepairStart } from './verification/repairs.js';
export { clearedNotes, previousFailure, repeatedFix, unreachedNotes } from './verification/repairs.js';
export {
  describesChecks,
  failureDiagnostic,
  matchesRecord,
  orderKey,
  recordVerification,
  unreachedFailures,
} from './verification/runs.js';
export type { BaseDoubt } from './verification/shortage.js';
export {
  conflictsOnBase,
  doubtOnBase,
  missingPrograms,
  unaffectedFailures,
  versionDoubts,
} from './verification/shortage.js';
