import type { Brief, Stage } from '@sacty/contracts/policy';

import { flag, list, shape, text } from './shape.js';
import { codePoints, short } from './text.js';

const isTexts = list(text);
/** Checks the form alone. `validateBrief` checks the content. */
export const isBrief = shape<Brief>(
  { goal: text, criteria: isTexts, approach: isTexts, excludes: isTexts, question: text },
  { parallel: flag },
);

/** Selects the first stage. Only stated criteria can skip the proposal. */
export function first(mode: string, criteria: readonly string[]): Stage {
  switch (mode) {
    case 'plan':
      return 'plan';
    case '':
    case 'auto':
      return criteria.length === 0 ? 'plan' : 'implement';
    case 'quick':
      if (criteria.length === 0) throw new Error('直接実装には受け入れ条件が必要です');
      return 'implement';
    default:
      throw new Error('進め方が不正です');
  }
}

export function criteriaProblem(value: unknown): string | undefined {
  if (!isTexts(value) || value.length < 1 || value.length > 5) return '受け入れ条件は1〜5件です';
  const distinct = new Set(value.map((item) => item.trim()));
  if (distinct.size !== value.length || !value.every((item) => short(item, 140))) {
    return '受け入れ条件は重複のない140文字以内の文にしてください';
  }
  return undefined;
}

export function validateCriteria(value: unknown): asserts value is string[] {
  const problem = criteriaProblem(value);
  if (problem !== undefined) throw new Error(problem);
}

/** Every criterion in `required` must appear unchanged. */
export function validateBrief(value: unknown, required: readonly string[] = []): asserts value is Brief {
  if (!isBrief(value)) throw new Error('提案の目的・方針・対象外・質問を確認してください');
  const { goal, criteria, approach, excludes, question } = value;
  if (value.parallel === true && approach.length < 2) {
    throw new Error('分担する場合は独立した方針を2件以上に分けてください');
  }
  if (
    !short(goal, 160) ||
    approach.length < 1 ||
    approach.length > 3 ||
    excludes.length > 3 ||
    (question !== '' && !short(question, 140))
  ) {
    throw new Error('提案の目的・方針・対象外・質問を確認してください');
  }
  validateCriteria(criteria);
  if (!required.every((original) => criteria.includes(original))) {
    throw new Error('依頼者の受け入れ条件が欠けています');
  }
  const items = [...criteria, ...approach, ...excludes];
  if (!items.every((item) => short(item, 140))) throw new Error('提案の各項目は140文字以内です');
  if (codePoints([goal, question, ...items].join('')) > 800) throw new Error('提案が800文字を超えています');
}
