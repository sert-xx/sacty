import type { Rule } from '@sacty/contracts/config';
import type { Instructions } from '@sacty/contracts/job';
import type { Judgment } from '@sacty/contracts/policy';
import { ControllerReport } from '@sacty/contracts/policy';

import { short, validateHandoff as validateCorrections } from '../policy.js';

const comparisonRef = `${ControllerReport.comparison}-1`;

/** The revision that replaced a condition containing the quote, or zero. */
function replacedAt(input: Instructions, quote: string): number {
  let revision = 0;
  for (const { before = '', revision: changed } of input.amendments ?? []) {
    if (before !== '' && (before.includes(quote) || quote.includes(before))) revision = changed;
  }
  return revision;
}

/**
 * Checks where a quote comes from, not whether a conclusion from it is true.
 * The original request can still contain a condition that was replaced later.
 */
function citable(input: Instructions, rules: readonly Rule[], quote: string): boolean {
  if (input.criteria.some((criterion) => criterion.includes(quote))) return true;
  const replaced = replacedAt(input, quote);
  const answered = Object.values(input.answers ?? {}).some(
    ({ answer, revision = 0 }) => (replaced === 0 || revision > replaced) && answer.includes(quote),
  );
  if (answered) return true;
  if (replaced !== 0) return false;
  const sources = [input.title, input.request, ...rules.map((rule) => rule.text)];
  return sources.some((source) => source.includes(quote));
}

/**
 * Each defect of the quote has its own message, so that it does not read as an
 * objection to the ruling. The retry cannot see the rejected answer. It is
 * therefore asked for a new ruling, and the quote is never repeated to it.
 */
function reconsiderProblem(input: Instructions, rules: readonly Rule[], quote: string): string | undefined {
  if (quote.trim() === '') return 'reconsider が空です。';
  if (!short(quote, 240)) return 'reconsider は改行や制御文字のない240文字以内です。';
  if (!citable(input, rules, quote)) {
    return 'reconsider の文字列が、有効な criteria、依頼の title・request、回答の answer、規約にそのままの形で見つかりません。README、コード、実測、以前の判断、訂正前の条件は引用元になりません。';
  }
  return undefined;
}

/** Checks a new ruling against the request. Rulings that are already stored are not affected. */
export function validateHandoff(input: Instructions, judgment: Judgment, rules: readonly Rule[] = []): void {
  const { repair_from: base, reconsider = '' } = judgment;
  if (base !== undefined && !(input.repair_bases ?? []).includes(base)) {
    throw new Error('この判断に指定できる修正起点を確認してください');
  }
  const retracting =
    input.repeated_sample === true &&
    judgment.responses.some(({ ref, use }) => ref === comparisonRef && use === 'dismiss');
  if (retracting) {
    const problem = reconsiderProblem(input, rules, reconsider);
    if (problem !== undefined) {
      throw new Error(
        `${problem}採否は引用の都合に合わせず、資料の根拠からもう一度判断してください。reconsider が必要なのは ${comparisonRef} を dismiss にする場合だけです。`,
      );
    }
  } else if (reconsider !== '') {
    throw new Error('再発した指摘の取り消し以外では reconsider は空文字にしてください');
  }
  validateCorrections(judgment, (quote) => citable(input, rules, quote));
}
