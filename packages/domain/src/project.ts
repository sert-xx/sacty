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
export {
  conflictingNeeds,
  decideEnvironment,
  type EnvironmentDecision,
  matchTools,
  type Need,
  type Requirements,
  type ToolMatch,
} from './project/decision.js';
export { dependencyEdits, unprepared, unpreparedProblem } from './project/dependencies.js';
export {
  applyEnvironment,
  formatter,
  holdsPack,
  matchesPreparation,
  type ResolvedEnvironment,
  resolveEnvironment,
  sameEnvironment,
} from './project/environment.js';
export {
  agentStands,
  allowed,
  currentGrant,
  fixedAssignment,
  type Grant,
  permittedProviders,
  releaseWithdrawal,
  selectedChecks,
  usedProviders,
  validComparison,
  withdrawal,
} from './project/grant.js';
export {
  demoImage,
  incompatibility,
  isImmutable,
  labelImage,
  runningSettings,
  usesBaseImage,
} from './project/image.js';
export {
  coversInspections,
  inspectionCommands,
  inspectionEvidence,
  inspectionReport,
  unfinishedInspection,
  unregisteredInspection,
  validateInspections,
} from './project/inspection.js';
export { networkNote } from './project/network.js';
export { pick, readable, sameTarget, type Target, within } from './project/scope.js';
export { chooseEnvironment, type EnvironmentMatch, matchEnvironment } from './project/selection.js';
export { definitionEdits, registeredOnGitHub } from './project/separation.js';
export {
  currentProject,
  type CurrentSettings,
  fixedTarget,
  type GitRules,
  registeredUrl,
  type RepositoryPermission,
  settingsProject,
  sourceWithdrawal,
  type Withdrawal,
} from './project/source.js';
