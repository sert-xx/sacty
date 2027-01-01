import type { Instructions } from '@sacty/contracts/job';
import { counterexample, type Stage } from '@sacty/contracts/policy';
import type { Version } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { criteria, earlyObserver, exploring, orchestrated, readyToJudge, verified } from '@sacty/domain/task';
import { workerEvidence } from '@sacty/domain/verification';

import { confirmRuns } from '../content.js';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import { openReview } from '../transitions.js';
import { authorInput } from './author-input.js';
import { consultationInput } from './consultation.js';
import { decisionInput } from './decision-input.js';
import { agreement, changedTests, checkEnvironment, confirmedReferences, statement } from './input.js';
import { placeNeeds } from './places.js';
import { nextRole, pullDecisionInput, pullInput } from './pull-input.js';
import { activeAttempt, type Turn } from './turn.js';

type InstructionDependencies = Pick<Dependencies, 'tasks' | 'settings'>;

/** Every stage that starts a model. A verification only runs commands. */
export type AgentStage = Exclude<Stage, 'verify'>;

/**
 * What the worker of a stage is told. Each one only receives what its own work
 * needs. `version` is the confirmed original of the current candidate.
 */
export async function workerInput(
  deps: InstructionDependencies,
  turn: Turn,
  stage: AgentStage,
  version: Version | undefined,
  signal?: AbortSignal,
): Promise<Instructions> {
  const input = await stageInput(deps, turn, stage, version, signal);
  const { problem, retries } = turn.task;
  // During an early observation, the retry belongs to the verification beside it.
  const separate = stage === 'observe' && openReview(turn.task) === undefined;
  if (retries === 0 || problem === undefined || separate) return input;
  const rejected = `前の応答を受理できませんでした。${problem.message}`;
  return { ...input, repair: input.repair === undefined ? rejected : `${input.repair}\n${rejected}` };
}

async function stageInput(
  deps: InstructionDependencies,
  turn: Turn,
  stage: AgentStage,
  version: Version | undefined,
  signal: AbortSignal | undefined,
): Promise<Instructions> {
  const { max_files: files, max_lines: lines, source_paths } = turn.pinned.project;
  // Zero stands for no limit, which a worker would read as one.
  const limits = { max_files: files || undefined, max_lines: lines || undefined };
  if (stage === 'respond') {
    const { input } = await consultationInput(deps, turn, signal);
    return { ...input, ...limits };
  }
  const references = await confirmedReferences(deps, turn, signal);
  if (stage === 'choose') return choiceInput(turn);
  // Whoever proposes, makes or judges a change has to know that there can be more than what was sent.
  return { ...(await changeInput(deps, turn, stage, version)), ...limits, source_paths, references };
}

function changeInput(
  deps: InstructionDependencies,
  turn: Turn,
  stage: Exclude<AgentStage, 'respond' | 'choose'>,
  version: Version | undefined,
): Instructions | Promise<Instructions> {
  switch (stage) {
    case 'plan':
      return planInput(turn);
    case 'implement':
    case 'replan':
      return authorInput(deps, turn, version);
    case 'review':
    case 'observe':
      return observerInput(deps, turn, version);
    case 'decide':
      return judgeInput(deps, turn, version);
  }
}

/**
 * The options were fixed at intake. Neither the source nor an earlier result can
 * influence the choice, but what a person has added or amended since then does.
 */
function choiceInput({ task, pinned }: Turn): Instructions {
  const { environment } = task;
  const { selection } = pinned;
  if (selection === undefined || environment === undefined) throw new ApplicationError('snapshot');
  const { survey } = environment;
  return {
    ...statement(task),
    criteria: criteria(task),
    options: selection.choices,
    languages: survey.languages,
    ...placeNeeds(survey, task.input.allowed_paths),
  };
}

/** Nobody has approved the previous proposal, so its criteria are not those of the person. */
function planInput({ task, pinned }: Turn): Instructions {
  const { brief, input } = task;
  return {
    ...statement(task),
    criteria: input.criteria ?? [],
    environment: checkEnvironment(task, pinned),
    previous_proposal: brief,
    can_split: !task.bundle && orchestrated(task),
  };
}

/** An observer judges on its own. It is told neither other opinions nor what a decision has adopted. */
async function observerInput(
  deps: InstructionDependencies,
  { task, pinned }: Turn,
  version: Version | undefined,
): Promise<Instructions> {
  const { candidate, observer_retries: failed = {} } = task;
  const { lens = '' } = activeAttempt(task);
  if (candidate === undefined || version === undefined || !(verified(task) || earlyObserver(task))) {
    throw new ApplicationError('snapshot');
  }
  const { comparison, overlap_observations: overlapping } = pinned.project;
  const input: Instructions = {
    ...agreement(task),
    lens,
    patch: version.patch,
    candidate_digest: candidate.digest,
    size_notice: candidate.size_notice,
  };
  const review = openReview(task);
  if (review !== undefined) {
    if (nextRole(task, review).lens !== lens) throw new ApplicationError('snapshot');
    return { ...input, evidence: workerEvidence(task), pull_review: pullInput(review) };
  }
  // An observation that can start before the checks have ended must never depend on them.
  if (orchestrated(task) && overlapping === true) input.code_only = true;
  else input.evidence = workerEvidence(task);
  if (lens === counterexample) {
    if (!exploring(task)) throw new ApplicationError('snapshot');
    await confirmRuns(deps, task, pinned);
    input.probe_guide = comparison?.input;
  }
  const failure = lookup(failed, lens);
  if (failure !== undefined) input.repair = `前回の観測を取得できませんでした。${failure}`;
  return input;
}

async function judgeInput(
  deps: InstructionDependencies,
  { task, pinned }: Turn,
  version: Version | undefined,
): Promise<Instructions> {
  if (version === undefined || !readyToJudge(task, pinned)) throw new ApplicationError('snapshot');
  await confirmRuns(deps, task, pinned);
  const review = openReview(task);
  if (review !== undefined && nextRole(task, review).lens !== undefined) throw new ApplicationError('snapshot');
  return {
    ...(review === undefined ? decisionInput(task) : pullDecisionInput(task, review)),
    // Not part of what a ruling may quote, because nobody has agreed on it.
    environment: checkEnvironment(task, pinned),
    patch: version.patch,
    evidence: workerEvidence(task),
    test_changes: changedTests(task),
  };
}
