import type { Instructions, Request, Result } from '@sacty/contracts/job';
import { parseJson } from '@sacty/contracts/json';
import { counterexample, type Observation } from '@sacty/contracts/policy';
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

import { isRecord } from '../sources/query.js';
import { malformed, maxAnswer, noUsage } from './turn.js';

/** Accepts an answer only if it is complete and fits the request of this stage. */
export function decodeAnswer(request: Request, text: string): Result {
  if (Buffer.byteLength(text) > maxAnswer) return malformed();
  let answer: unknown;
  try {
    answer = parseJson(text);
  } catch {
    return malformed();
  }
  try {
    const result: unknown = { ...outcome(request, answer), usage: noUsage };
    validateResult(result, request.stage);
    return result;
  } catch (error) {
    return rejection(request, error);
  }
}

/** Checks everything that depends on the request. The caller checks the form of the result. */
function outcome({ context, files, input, stage }: Request, answer: unknown): object {
  switch (stage) {
    case 'choose':
      if (!isRecord(answer) || !input.options?.some(({ name }) => name === answer.name)) {
        throw new Error('候補にない作業環境です');
      }
      return { choice: answer };
    case 'respond':
      return { response: locate(input, deliverable(answer), files, undefined, context.knowledge, true) };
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

/** The message also tells the next attempt what to correct. It never quotes the answer. */
function rejection({ input, stage }: Request, error: unknown): Result {
  switch (stage) {
    case 'choose':
      return fail('invalid_output', '提示された作業環境を一つ選び、選択理由を短く書いてください');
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
