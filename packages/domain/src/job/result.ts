import { namePattern } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Choice, Result, Unmet, Usage } from '@sacty/contracts/job';
import { maxPlaces } from '@sacty/contracts/job';
import { Stage } from '@sacty/contracts/policy';
import type { ModelUsage, UsageDetails } from '@sacty/contracts/usage';
import { maxReportedModels, reportedModel } from '@sacty/contracts/usage';
import type { Delta } from '@sacty/contracts/worktree';

import { short, validateSchedule } from '../policy.js';
import { checkDelta, checkFiles, maxPath } from './files.js';
import { validSample } from './sample.js';
import { validDigest } from './source.js';
import { isResult } from './wire.js';

/** The entries of one list that a person has to work through. */
const maxListed = 32;

export interface ResultOptions {
  /**
   * The caller hands a report of unmet work on, or stops the task for it. Without
   * this promise such a result is rejected, because its outcome could otherwise
   * be delivered as if the work had been done.
   */
  holdsUnmet?: boolean;
}

/** The message is shown to people. It must contain neither secrets nor raw process output. */
export function fail(code: string, message: string): Result {
  return { problem: { code, message }, usage: { input_tokens: 0, output_tokens: 0 } };
}

/** Larger numbers could not be stored exactly. */
function validCount(count: number): boolean {
  return Number.isSafeInteger(count) && count >= 0;
}

function validCost(cost: number): boolean {
  return cost >= 0 && cost <= Number.MAX_SAFE_INTEGER;
}

/** Only covers the totals. */
export function validUsage(usage: Usage): boolean {
  const tokens = [usage.input_tokens, usage.output_tokens];
  return tokens.every(validCount) && validCost(usage.reported_usd ?? 0);
}

/**
 * A runtime also uses it before it answers, because a defect of the usage must
 * not cost the work. Two entries for one model could be counted twice.
 */
export function validDetails({ models, reported_usd: cost, status }: UsageDetails): boolean {
  if (cost !== undefined && (status === 'unstarted' || !validCost(cost))) return false;
  if (status !== 'reported') return models === undefined;
  if (models === undefined) return false;
  const names = new Set(models.map(({ model }) => model));
  const listed = models.length > 0 && models.length <= maxReportedModels && names.size === models.length;
  return listed && models.every(validModel);
}

function validModel({ cache_write: written = 0, model, reasoning = 0, tokens }: ModelUsage): boolean {
  const counts = [...Object.values(tokens), written, reasoning].filter((count) => count !== undefined);
  return (model === undefined || reportedModel.test(model)) && counts.every(validCount);
}

/** Returns undefined if an input or the total is invalid. The recorded total then has to stay. */
export function addUsage(total: Usage, added: Usage): Usage | undefined {
  const cost = (total.reported_usd ?? 0) + (added.reported_usd ?? 0);
  const sum: Usage = {
    input_tokens: total.input_tokens + added.input_tokens,
    output_tokens: total.output_tokens + added.output_tokens,
    ...(cost > 0 && { reported_usd: cost }),
  };
  return validUsage(total) && validUsage(added) && validUsage(sum) ? sum : undefined;
}

export function biomeConfig(name: string): boolean {
  const base = name.slice(name.lastIndexOf('/') + 1);
  return base === 'biome.json' || base === 'biome.jsonc' || base === '.editorconfig';
}

/** The formatter is skipped then, because the change could redefine its rules. */
export function touchesBiomeConfig(delta: Delta): boolean {
  return Object.keys(delta).some(biomeConfig);
}

/**
 * Checks that the outcome belongs to the stage and does not mix success with
 * failure. The content of each outcome is judged later, against the request.
 */
export function validateResult(
  value: unknown,
  stage: Stage,
  { holdsUnmet = false }: ResultOptions = {},
): asserts value is Result {
  if (!Object.values(Stage).includes(stage)) throw new Error('不明な工程です');
  if (!isResult(value)) throw new Error('成果の形式が不正です');
  if (value.service_calls && stage !== 'respond')
    throw new Error('外部サービスの利用記録を受け取れない工程です');
  const { sample, problem, unmet, changes = {}, originals = {} } = value;
  if (unmet !== undefined) {
    if (!holdsUnmet) throw new Error('未実施の作業があるため、この成果は採用できません');
    checkUnmet(unmet, value, stage);
  }
  checkDelta(changes);
  const implementing = stage === 'implement' && problem === undefined;
  if (sample !== undefined && (stage !== 'verify' || problem !== undefined || !validSample(sample))) {
    throw new Error('実測の結果形式と工程が一致しません');
  }
  if (Object.keys(originals).length > 0) {
    if (!implementing) throw new Error('基準版の情報が不正です');
    checkFiles(originals);
  }
  checkSchedule(value, stage);
  checkQuestion(value, implementing);
  const { formatting } = value;
  if (
    formatting !== undefined &&
    (!implementing ||
      formatting.count < 1 ||
      formatting.count > Object.keys(changes).length ||
      !validDigest(formatting.before) ||
      formatting.before === formatting.after ||
      formatting.after !== digest(changes))
  ) {
    throw new Error('整形記録が差分と一致しません');
  }
  checkUsage(value, stage);
  if (problem !== undefined) checkProblem(value);
  else checkOutcome(value, stage);
}

/**
 * A verification never starts a CLI. A worker whose CLI was not started has used
 * nothing, but it has no outcome either. Otherwise paid work would look free.
 */
function checkUsage({ problem, usage }: Result, stage: Stage): void {
  const { details } = usage;
  const used = usage.input_tokens !== 0 || usage.output_tokens !== 0 || (usage.reported_usd ?? 0) !== 0;
  const verifying = stage === 'verify';
  const unstarted = details?.status === 'unstarted';
  const valid = validUsage(usage) && (details === undefined || (!verifying && validDetails(details)));
  if (!valid || (used && (verifying || unstarted)) || (unstarted && problem === undefined)) {
    throw new Error('使用量が不正です');
  }
}

/** A task stops for one reason at a time, so that a person never misses the other one. */
function checkUnmet(items: readonly Unmet[], result: Result, stage: Stage): void {
  const { problem, question = '', dependency = '' } = result;
  if (stage === 'choose' || stage === 'verify') throw new Error('この工程は未実施の作業を報告できません');
  if (problem !== undefined || question !== '' || dependency !== '') {
    throw new Error('未実施の作業は、異常終了、質問、依存関係の報告と分けてください');
  }
  // An empty list could be read as nothing left to do.
  const listed = items.length > 0 && items.length <= maxListed;
  const complete = ({ feature, reason, done, remaining }: Unmet): boolean =>
    short(feature, 120) && short(reason, 600) && (done === '' || short(done, 600)) && short(remaining, 600);
  if (!listed || !items.every(complete)) {
    throw new Error('未実施の作業には、使えない機能、必要な理由、残りの作業が必要です');
  }
}

function checkSchedule({ schedule, problem, unmet }: Result, stage: Stage): void {
  const expected = stage === 'replan' && problem === undefined;
  if (schedule === undefined ? expected && unmet === undefined : !expected) {
    throw new Error('計画変更の内容と担当が一致しません');
  }
  if (schedule !== undefined) validateSchedule(schedule);
}

function checkQuestion(result: Result, implementing: boolean): void {
  const { dependency = '', question = '', changes = {}, originals = {} } = result;
  if (dependency !== '' && (!implementing || !short(dependency, 240))) {
    throw new Error('依存関係の報告を確認してください');
  }
  const started = dependency !== '' || Object.keys(changes).length > 0 || Object.keys(originals).length > 0;
  if (question !== '' && (!implementing || started || !short(question, 240))) {
    throw new Error('未決の選択は実装前に、変更や依存関係を含めず質問してください');
  }
}

function checkProblem({ problem, summary = '', changes = {}, checks = [], ...result }: Result): void {
  const { choice, response, brief, opinion, observation, judgment } = result;
  const outcomes = [choice, response, brief, opinion, observation, judgment, result.analysis];
  if (
    outcomes.some((outcome) => outcome !== undefined) ||
    summary !== '' ||
    Object.keys(changes).length > 0 ||
    checks.length > 0
  ) {
    throw new Error('異常終了と正常な成果が混在しています');
  }
  if (problem === undefined || !namePattern.test(problem.code) || !short(problem.message, 400)) {
    throw new Error('異常終了の説明が不正です');
  }
}

/**
 * Either one name, or no name and what is missing. A list beside a name would
 * leave open whether the environment can be used, and so would a name without
 * the place that it is for. Whether the places were offered is up to the caller.
 */
function validChoice({ name, reason, missing, places }: Choice): boolean {
  if (!short(reason, 240) || (places !== undefined && !validPlaces(places))) return false;
  if (name !== '' && places?.length === 0) return false;
  if (name !== '') return namePattern.test(name) && missing === undefined;
  const items = missing ?? [];
  return items.length > 0 && items.length <= maxListed && items.every((item) => short(item, 240));
}

function validPlaces(places: readonly string[]): boolean {
  const distinct = new Set(places).size === places.length;
  return distinct && places.length <= maxPlaces && places.every((path) => short(path, maxPath));
}

function checkOutcome(result: Result, stage: Stage): void {
  const { choice, sample, unmet, checks = [], changes = {}, summary = '', question = '' } = result;
  if ((choice !== undefined) !== (stage === 'choose') || (choice !== undefined && !validChoice(choice))) {
    throw new Error('選択した環境か不足しているものと、短い理由が必要です');
  }
  if (result.analysis && (result.response || unmet)) throw new Error('PRレビューに別の応答を含められません');
  const outcomes: [Stage, unknown][] = [
    ['respond', result.analysis ?? result.response],
    ['plan', result.brief],
    ['review', result.opinion],
    ['observe', result.observation],
    ['decide', result.judgment],
  ];
  // Only unmet work excuses a missing outcome. Nothing excuses that of another stage.
  const misplaced = outcomes.some(([owner, outcome]) =>
    outcome === undefined ? owner === stage && unmet === undefined : owner !== stage,
  );
  if (
    misplaced ||
    (checks.length > 0 || sample !== undefined) !== (stage === 'verify') ||
    (checks.length > 0 && sample !== undefined) ||
    (stage !== 'implement' && Object.keys(changes).length > 0)
  ) {
    throw new Error('工程と成果の種類が一致しません');
  }
  if (stage !== 'implement') {
    if (summary !== '') throw new Error('変更点は実装工程でのみ受け取れます');
    return;
  }
  // A question comes before any edit, and unmet work can prevent one, so there
  // may be nothing to summarize.
  const optional = question !== '' || unmet !== undefined;
  if ((!optional || summary !== '') && !short(summary, 240)) {
    throw new Error('変更点を240文字以内で記載してください');
  }
}
