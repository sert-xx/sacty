import type { Instructions, Request, Result } from '@sacty/contracts/job';
import { parseJson } from '@sacty/contracts/json';
import { counterexample, type Observation, type Stage } from '@sacty/contracts/policy';
import type { Files } from '@sacty/contracts/worktree';
import { fail, locate, validateHandoff, validateResult } from '@sacty/domain/job';
import {
  amendmentTarget,
  canonicalObject,
  short,
  validateBrief,
  validateJudgment,
  validateObservation,
  validateOpinion,
  validateSchedule,
} from '@sacty/domain/policy';

import { reportsUnmet } from '../prompt/unmet.js';
import { isRecord } from '../sources/query.js';
import { malformed, maxAnswer, noUsage } from './turn.js';

/**
 * Accepts an answer only if it is complete and fits the request of this stage,
 * or if it reports required work that could not be done. `pack` holds the files
 * of the packed skills that the material names.
 */
export function decodeAnswer(
  request: Request,
  text: string,
  pack?: Files,
  calls?: Result['service_calls'],
): Result {
  if (Buffer.byteLength(text) > maxAnswer) return malformed();
  let answer: unknown;
  try {
    answer = parseJson(text);
  } catch {
    return malformed();
  }
  if (reportsUnmet(request) && isRecord(answer) && Object.hasOwn(answer, 'unmet')) {
    const { unmet, ...rest } = answer;
    if (!isEmptyList(unmet)) return report(request, unmet, rest, pack, calls);
    answer = rest;
  }
  try {
    return accepted(outcome(request, answer, pack, calls), request.stage);
  } catch (error) {
    return rejection(request, error);
  }
}

/** Whoever receives a report has to stop the task for it. It is never a success. */
function accepted(found: object, stage: Stage): Result {
  const result: unknown = { ...found, usage: noUsage };
  validateResult(result, stage, { holdsUnmet: true });
  return result;
}

/**
 * A report has to reach a person, so a defect of the unfinished outcome beside
 * it only leaves out that outcome. A question must not get lost in this way.
 */
function report(
  request: Request,
  unmet: unknown,
  rest: Record<string, unknown>,
  pack?: Files,
  calls?: Result['service_calls'],
): Result {
  const { stage } = request;
  let alone: Result;
  try {
    alone = accepted({ unmet }, stage);
  } catch {
    return fail(
      'invalid_output',
      '未実施の報告（unmet）には、feature、reason、remaining が必要です。done は確かめたことがなければ空文字、各項目は改行のない短い文にしてください。報告がなければ空配列です。',
    );
  }
  if (stage === 'implement' && [rest.question ?? '', rest.dependency ?? ''].some((text) => text !== '')) {
    return fail(
      'invalid_output',
      '未実施の報告（unmet）と question、dependency は同時に使えません。先に解決が必要なもの一つだけを報告してください。',
    );
  }
  // To pass the work would replace what is missing with an assumption.
  if (rest.verdict === 'pass') return alone;
  try {
    return accepted({ ...outcome(request, rest, pack, calls), unmet }, stage);
  } catch {
    return alone;
  }
}

function isEmptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

/** Checks everything that depends on the request. The caller checks the form of the result. */
function outcome(
  { context, files, input, stage }: Request,
  answer: unknown,
  pack?: Files,
  calls?: Result['service_calls'],
): object {
  switch (stage) {
    case 'choose':
      return { choice: selection(answer, input) };
    case 'respond':
      if (input.inspect_pull) return { analysis: answer };
      return {
        response: locate(input, deliverable(answer), files, undefined, context.knowledge, true, pack, calls),
      };
    case 'plan':
      validateBrief(answer, input.criteria);
      if (answer.parallel === true && input.can_split !== true) throw new Error('分担は提案できません');
      return { brief: answer };
    case 'replan':
      validateSchedule(answer);
      return { schedule: answer };
    case 'implement':
      return implementation(answer, input);
    case 'observe':
      if (input.lens === counterexample) return { observation: proposedOperation(answer) };
      validateObservation(answer);
      if (answer.probe_input !== undefined) throw new Error('この観点は操作を提案できません');
      return { observation: answer };
    case 'decide':
      validateJudgment(answer, input.reports, amendmentTarget(input.amendments, input.candidate_digest ?? ''));
      validateHandoff(input, answer, context.rules);
      return { judgment: answer };
    case 'review':
      validateOpinion(answer, input.criteria.length);
      return { opinion: answer };
    case 'verify':
      throw new Error('検証の工程にはAIの返答がありません');
  }
}

/**
 * Only a listed environment is ever used. An empty name says that none can be
 * chosen, and the form of the result then requires what is missing. The same form
 * refuses a name whose place is still open.
 */
function selection(answer: unknown, { options = [], places: offered }: Instructions): object {
  if (!isRecord(answer)) throw new Error('作業環境の選択の形式が不正です');
  const { missing = [], places = [], ...choice } = answer;
  if (choice.name !== '' && !options.some(({ name }) => name === choice.name)) {
    throw new Error('候補にない作業環境です');
  }
  const known = (path: unknown): boolean => offered?.some((place) => place.path === path) ?? false;
  if (!Array.isArray(places) || !places.every(known)) throw new Error('提示されていない場所です');
  return {
    ...choice,
    ...(isEmptyList(missing) ? {} : { missing }),
    ...(offered === undefined ? {} : { places }),
  };
}

/**
 * The reply format requires every field, and an unused one is null, empty or
 * false. An explicit kind of work has no field at all for the other results.
 */
function deliverable(answer: unknown): object {
  if (!isRecord(answer)) throw new Error('相談の返答形式を確認してください');
  const { answer: text = '', epic, inspect, page, proposal, use_inspection, ...rest } = answer;
  const unused: readonly unknown[] = [undefined, null, '', false];
  const chosen = Object.entries({ epic, inspect, page, proposal, use_inspection });
  return {
    ...rest,
    answer: text,
    ...Object.fromEntries(chosen.filter(([, field]) => !unused.includes(field))),
  };
}

function implementation(answer: unknown, input: Instructions): object {
  if (!isRecord(answer)) throw new Error('実装の返答形式が不正です');
  const { dependency = '', question = '', summary = '', ...rest } = answer;
  const escalating = input.can_report_dependency === true;
  if (
    Object.keys(rest).length > 0 ||
    (dependency !== '' && !escalating) ||
    // Only the first author can ask. A part of the work was already agreed on.
    (question !== '' && (!escalating || (input.part ?? 0) !== 0))
  ) {
    throw new Error('この担当には許可されていない返答です');
  }
  const texts = Object.entries({ dependency, question, summary });
  return Object.fromEntries(texts.filter(([, text]) => text !== ''));
}

/** The operation is measured later. This observer reports neither a signal nor a verdict. */
function proposedOperation(answer: unknown): Observation {
  if (!isRecord(answer)) throw new Error('操作の提案の形式が不正です');
  const { probe_input: input, summary, ...rest } = answer;
  if (typeof input !== 'string' || typeof summary !== 'string' || !short(summary, 240)) {
    throw new Error('操作と短い理由が必要です');
  }
  if (Object.keys(rest).length > 0) throw new Error('操作の提案に不明な項目があります');
  if (input === '') return { summary, signals: [] };
  const operation = canonicalObject(input);
  if (operation === undefined) throw new Error('操作は一つのJSONオブジェクトです');
  return { summary, signals: [], probe_input: operation };
}

const placeRule =
  '。返答の places には、提示された path から対象の場所を書いてください。場所を決められない場合は [] とし、name も空文字にしてください';

/** The message also tells the next attempt what to correct. It never quotes the answer. */
function rejection({ input, stage }: Request, error: unknown): Result {
  switch (stage) {
    case 'choose':
      return fail(
        'invalid_output',
        `提示された作業環境を一つ選び、選択理由を短く書いてください。合う候補がないか、根拠が足りず絞れない場合だけ、name を空文字にして不足を missing に書いてください${input.places === undefined ? '' : placeRule}`,
      );
    case 'respond':
    case 'decide':
      // The rules of these stages explain each defect in fixed words.
      return error instanceof Error ? fail('invalid_output', error.message) : malformed();
    case 'plan':
      return fail('invalid_output', '要件と設計を800文字以内で、元の条件を残して記述する必要があります。');
    case 'replan':
      return fail('invalid_output', '残作業の短い理由と実施順を確認してください。');
    case 'observe':
      return fail(
        'invalid_output',
        input.lens === counterexample
          ? '実測したい操作と短い理由を記載してください。probe_input はJSONオブジェクトを一つ表す文字列か空文字にしてください。'
          : 'この観点だけを報告してください。要約と指摘の配列を確認してください。',
      );
    case 'review':
      return fail(
        'invalid_output',
        'この観点の結論、要約または根拠が不足しています。ほかの観点の判定は保持します。',
      );
    default:
      return malformed();
  }
}
