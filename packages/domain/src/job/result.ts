import { namePattern } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Result, Usage } from '@sacty/contracts/job';
import { Stage } from '@sacty/contracts/policy';
import type { Delta } from '@sacty/contracts/worktree';

import { short, validateSchedule } from '../policy.js';
import { checkDelta, checkFiles } from './files.js';
import { validSample } from './sample.js';
import { validDigest } from './source.js';
import { isResult } from './wire.js';

/** The message is shown to people. It must contain neither secrets nor raw process output. */
export function fail(code: string, message: string): Result {
  return { problem: { code, message }, usage: { input_tokens: 0, output_tokens: 0 } };
}

/** Larger numbers could not be stored exactly. */
export function validUsage(usage: Usage): boolean {
  const tokens = [usage.input_tokens, usage.output_tokens];
  const cost = usage.reported_usd ?? 0;
  return (
    tokens.every((count) => Number.isSafeInteger(count) && count >= 0) &&
    cost >= 0 &&
    cost <= Number.MAX_SAFE_INTEGER
  );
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
export function validateResult(value: unknown, stage: Stage): asserts value is Result {
  if (!Object.values(Stage).includes(stage)) throw new Error('不明な工程です');
  if (!isResult(value)) throw new Error('成果の形式が不正です');
  const { sample, problem, changes = {}, originals = {} } = value;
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
  const { usage } = value;
  const used = usage.input_tokens !== 0 || usage.output_tokens !== 0 || (usage.reported_usd ?? 0) !== 0;
  if (!validUsage(usage) || (stage === 'verify' && used)) throw new Error('使用量が不正です');
  if (problem !== undefined) checkProblem(value);
  else checkOutcome(value, stage);
}

function checkSchedule({ schedule, problem }: Result, stage: Stage): void {
  if ((schedule !== undefined) !== (stage === 'replan' && problem === undefined)) {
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
  const outcomes = [choice, response, brief, opinion, observation, judgment];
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

function checkOutcome(result: Result, stage: Stage): void {
  const { choice, sample, checks = [], changes = {}, summary = '', question = '' } = result;
  if (
    (choice !== undefined) !== (stage === 'choose') ||
    (choice !== undefined && (!namePattern.test(choice.name) || !short(choice.reason, 240)))
  ) {
    throw new Error('選択した環境と短い理由が必要です');
  }
  if (
    (result.response !== undefined) !== (stage === 'respond') ||
    (result.brief !== undefined) !== (stage === 'plan') ||
    (result.opinion !== undefined) !== (stage === 'review') ||
    (result.observation !== undefined) !== (stage === 'observe') ||
    (result.judgment !== undefined) !== (stage === 'decide') ||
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
  // A question comes before any edit, so there may be nothing to summarize.
  if ((question === '' || summary !== '') && !short(summary, 240)) {
    throw new Error('変更点を240文字以内で記載してください');
  }
}
