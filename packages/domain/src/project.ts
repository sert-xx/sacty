/**
 * What a project and its environment permit, and which checks a version needs.
 * Every rule only compares the given values. It reads no file and no setting.
 */
export {
  baselineKey,
  canReuseBaseline,
  createBaseline,
  preflight,
  provesBaseline,
} from './project/baseline.js';
export { candidateChecks, changeChecks, type CheckPlan, coversPlan, extendChecks } from './project/checks.js';
export { dependencyEdits, unprepared, unpreparedProblem } from './project/dependencies.js';
export { applyEnvironment, formatter, matchesPreparation } from './project/environment.js';
export { agentStands, allowed, currentGrant, type Grant, validComparison } from './project/grant.js';
export { demoImage, incompatibility, isImmutable } from './project/image.js';
export {
  coversInspections,
  inspectionCommands,
  inspectionEvidence,
  inspectionReport,
  unfinishedInspection,
  unregisteredInspection,
  validateInspections,
} from './project/inspection.js';
export { pick, readable, sameTarget, type Target, within } from './project/scope.js';
export { chooseEnvironment, type EnvironmentMatch, matchEnvironment } from './project/selection.js';
