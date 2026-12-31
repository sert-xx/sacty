/**
 * What the stored state of a task means now: which actions are possible and
 * which evidence still applies to the current version. Every rule only reads
 * the task. The rules for commands and measurements are in `verification` and
 * `behavior`. The former uses `feedback`, `text` and `version` from here, so
 * these three must never import it.
 */
export { actions, isRefused, mergedMeanwhile, overtaken, publishesItself } from './task/actions.js';
export { attribute } from './task/acts.js';
export { canEscalate, earlyObserver, pendingParts, validAssignment, validParts } from './task/attempts.js';
export { currentBehavior, currentHistory, exploring } from './task/behavior.js';
export {
  answersEarlier,
  decisionNotes,
  earlierPosition,
  earlierReport,
  openProblems,
  retracted,
  standingRepair,
} from './task/earlier.js';
export { lastExchange } from './task/exchange.js';
export { checkRef, feedbackActions, overruled, withdrawn } from './task/feedback.js';
export {
  checked,
  currentJudgment,
  decision,
  decisionReports,
  judgmentBasis,
  readyToJudge,
} from './task/judgment.js';
export {
  awaited,
  halted,
  lacksCheck,
  latest,
  repairedTrial,
  sameTrials,
  sentBack,
  stopped,
} from './task/revision.js';
export { shorten } from './task/text.js';
export { unmetProblem, unmetQuestion } from './task/unmet.js';
export {
  criteria,
  criteriaAt,
  currentDigest,
  orchestrated,
  originalCriteria,
  target,
  verified,
} from './task/version.js';
export { withdrawals } from './task/withdrawals.js';
