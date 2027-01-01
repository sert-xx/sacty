/**
 * Compares what one operation does on the base and on a candidate. The rules
 * say what to measure next and what the readings show, never whether a
 * difference was intended. That is left to a decision with a stated reason.
 */
export type { MeasuredTask } from './behavior/evidence.js';
export { currentRun, linkedRuns, resumable, startRun } from './behavior/evidence.js';
export type { BehaviorHistory } from './behavior/history.js';
export {
  behaviorHistory,
  comparisonText,
  reconsideration,
  repairBases,
  restorableRun,
  startingPoint,
  unresolvedOperation,
  watchedValues,
} from './behavior/history.js';
export type { Step } from './behavior/run.js';
export { behaviorStage, nextStep, withOperation, withoutOperation, withSample } from './behavior/run.js';
export { caption, comparisonReport, differences, sampleLabel } from './behavior/text.js';
export { canWatch } from './behavior/values.js';
