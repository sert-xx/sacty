import type { InstructionMode } from '@sacty/contracts/job';
import type { Citation, Deliverable, Epic, InternalMode, Page, Section } from '@sacty/contracts/policy';

import { criteriaProblem, isBrief, validateBrief } from './brief.js';
import { flag, integer, list, shape, text } from './shape.js';
import { short } from './text.js';

const isTexts = list(text);
const isPage = shape<Page>(
  { title: text, intro: text, sections: list(shape<Section>({ heading: text, paragraphs: isTexts }, {})) },
  {},
);
const isEpic = shape<Epic>(
  {
    title: text,
    audience: text,
    problem: text,
    outcome: text,
    measure: text,
    acceptance: isTexts,
    excludes: isTexts,
  },
  {},
);
const isCitation = shape<Citation>(
  { source: text, quote: text, fact: text },
  { criterion: integer, line: integer },
);
const isDeliverable = shape<Deliverable>(
  { reason: text, answer: text, evidence: list(isCitation), assumptions: isTexts, unknowns: isTexts },
  { use_inspection: text, inspect: flag, epic: isEpic, proposal: isBrief, page: isPage },
);

const questionModes: ReadonlySet<string> = new Set<InstructionMode>([
  'ask',
  'research',
  'epic',
  'research-epic',
  'page',
  'inspect',
]);
const internalModes: ReadonlySet<string> = new Set<InternalMode>(['plan', 'research', 'epic', 'research-epic']);

/** The fields that determine what was delivered. */
interface Contents {
  inspect?: boolean | undefined;
  answer: string;
  epic?: Epic | undefined;
  proposal?: { goal: string } | undefined;
  page?: Page | undefined;
}

/**
 * These modes never authorize a change. A development proposal needs the same
 * explicit approval as a plan made in the development workflow.
 */
export function questionMode(mode: string): boolean {
  return questionModes.has(mode);
}

export function validatePage(value: unknown): asserts value is Page {
  if (!isPage(value) || !short(value.title, 120) || !short(value.intro, 500)) {
    throw new Error('案内には題名と概要が必要です。追加の説明がなければ sections は空配列にしてください');
  }
  for (const { heading, paragraphs } of value.sections) {
    if (!short(heading, 120) || paragraphs.length === 0) throw new Error('各節に見出しと本文を入れてください');
    if (!paragraphs.every((paragraph) => short(paragraph, 800))) {
      throw new Error('段落は改行を含まない800文字以内の文章にしてください');
    }
  }
}

export function deliverableKind(delivered: Contents): Exclude<InstructionMode, 'ask' | 'measure'> {
  if (delivered.inspect === true) return 'inspect';
  if (delivered.page !== undefined) return 'page';
  if (delivered.proposal !== undefined) return 'plan';
  if (delivered.epic === undefined) return 'research';
  return delivered.answer === '' ? 'epic' : 'research-epic';
}

export function headline(delivered: Contents): string {
  if (delivered.inspect === true) return '登録済みの設定と依存関係の点検';
  return delivered.page?.title ?? delivered.proposal?.goal ?? delivered.epic?.title ?? delivered.answer;
}

function validateEpic(epic: Epic): void {
  if (
    !short(epic.title, 120) ||
    !short(epic.audience, 180) ||
    !short(epic.problem, 280) ||
    !short(epic.outcome, 240) ||
    !short(epic.measure, 240) ||
    criteriaProblem(epic.acceptance) !== undefined ||
    epic.excludes.length < 1 ||
    epic.excludes.length > 5
  ) {
    throw new Error(
      'エピックには対象者、課題、目指す変化、測り方、1〜5件の受け入れ条件と対象外を示してください',
    );
  }
  if (!epic.excludes.every((item) => short(item, 180))) {
    throw new Error('対象外を各180文字以内で示してください');
  }
}

/** `conditions` is the number of criteria in the deliverable itself. */
function validateEvidence(evidence: readonly Citation[], conditions: number): void {
  const seen = new Set<string>();
  for (const [i, { criterion = 0, source, quote, fact }] of evidence.entries()) {
    if (criterion < 0 || criterion > conditions) {
      throw new Error(`根拠${i + 1}の条件番号を確認してください。対応する条件がなければ0です`);
    }
    const key = JSON.stringify([criterion, source, quote]);
    // Source code is often indented with tabs.
    const visible = quote.replaceAll('\t', ' ');
    if (!short(source, 1024) || !short(fact, 300) || !short(visible, 320) || seen.has(key)) {
      throw new Error(`根拠${i + 1}には重複しない出典・原文の一部・確認した事実が必要です`);
    }
    seen.add(key);
  }
}

/** `notes` marks a project that holds documents, where development cannot be proposed. */
export function validateDeliverable(
  value: unknown,
  mode: string,
  criteria: readonly string[],
  notes: boolean,
  confirmedRead = false,
): asserts value is Deliverable {
  if (!isDeliverable(value)) {
    throw new Error(
      '返答の項目と形式を確認してください。evidence、assumptions、unknowns は配列で、該当なしは空配列です',
    );
  }
  const { use_inspection: internal, answer, evidence, assumptions, unknowns, epic, proposal, page } = value;
  if ((mode !== 'ask' && deliverableKind(value) !== mode) || (!questionMode(mode) && mode !== 'plan')) {
    throw new Error('指定された仕事と返した成果の種類が一致しません');
  }
  if (!short(value.reason, 180)) throw new Error('reason に選択理由を180文字以内の一文で書いてください');

  const hasResult = answer !== '' || epic !== undefined || proposal !== undefined || page !== undefined;
  const hasDetails = evidence.length + assumptions.length + unknowns.length > 0;
  if (internal !== undefined) {
    const allowed = mode === 'ask' && internalModes.has(internal) && !(notes && internal === 'plan');
    if (!allowed || value.inspect === true || hasResult || hasDetails) {
      throw new Error('非表示の点検資料を使うときは内部向けの仕事の種類だけを指定してください');
    }
    return;
  }
  if (value.inspect === true) {
    if (hasResult || hasDetails) {
      throw new Error('点検を選ぶときに独自の結果や開発提案を添えることはできません');
    }
    return;
  }
  if (![...assumptions, ...unknowns].every((item) => short(item, 260))) {
    throw new Error('仮説と未確認事項は各260文字以内の一文にしてください');
  }
  if (page !== undefined) {
    if (epic !== undefined || proposal !== undefined || answer !== '') {
      throw new Error('案内本文は page にだけ書き、他の成果は混ぜないでください');
    }
    validatePage(page);
  }
  if (proposal !== undefined) {
    if (notes || answer !== '' || epic !== undefined || assumptions.length + unknowns.length > 0) {
      throw new Error('開発提案と他の成果を混ぜず、資料だけのプロジェクトでは回答か企画を返してください');
    }
    validateBrief(proposal, criteria);
    validateEvidence(evidence, proposal.criteria.length);
    return;
  }
  if (page === undefined && (epic === undefined || answer !== '') && !short(answer, 600)) {
    throw new Error('調査の結論を600文字以内にまとめてください');
  }
  if (epic !== undefined) validateEpic(epic);
  // A verified API read can support a plain answer, never a proposal, page or epic.
  const serviceAnswer = confirmedRead && !!answer && !epic;
  if (!serviceAnswer && evidence.length === 0 && unknowns.length === 0) {
    throw new Error('根拠を示すか、確認できなかったことを明記してください');
  }
  validateEvidence(evidence, epic?.acceptance.length ?? 0);
}
