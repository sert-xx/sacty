import type {
  Correction,
  CorrectionBasis,
  DecisionRecord,
  Judgment,
  Reports,
  Response,
} from '@sacty/contracts/policy';
import { ControllerReport } from '@sacty/contracts/policy';

import { readyForDecision } from './observation.js';
import type { Loose } from './shape.js';
import { list, lookup, shape, text } from './shape.js';
import { short } from './text.js';

const isTexts = list(text);
const isCorrection = shape<Correction>(
  { refs: isTexts, basis: text, source: text, example: text, expected: text },
  {},
);
const isJudgment = shape<Judgment>(
  {
    verdict: text,
    action: text,
    responses: list(shape<Response>({ ref: text, use: text, reason: text }, {})),
  },
  { repair_from: text, reconsider: text, watch: isTexts, corrections: list(isCorrection) },
);

const verdicts: ReadonlySet<string> = new Set(['pass', 'change', 'unsure', 'needs_check']);
const measurementRef = `${ControllerReport.comparison}-1`;

/** Reports a repair that adopted the measured operation. */
export function fixesMeasurement(judgment: Pick<Loose<Judgment>, 'verdict' | 'responses'>): boolean {
  return (
    judgment.verdict === 'change' &&
    judgment.responses.some(({ ref, use }) => ref === measurementRef && use === 'fix')
  );
}

/** These fields only have a meaning next to a measured operation. */
function validateMeasured(judgment: Loose<Judgment>, reports: Reports): void {
  const { repair_from: base, reconsider = '', watch = [] } = judgment;
  if (base === undefined && reconsider === '' && watch.length === 0) return;
  if (!Object.hasOwn(reports, ControllerReport.comparison)) {
    throw new Error('比較記録のない判断に修正の起点や再検討の引用は指定できません');
  }
  if (base === 'original' || base === 'previous') {
    if (judgment.verdict !== 'change') {
      throw new Error('実装を組み直せるのは修正を採用した場合だけです');
    }
  } else if (base !== undefined && base !== 'current') {
    throw new Error('提示された起点を選んでください');
  }
  if (reconsider !== '' && !short(reconsider, 240)) {
    throw new Error('再検討の根拠は240文字以内の原文です');
  }
  if (watch.length > 0 && !fixesMeasurement(judgment)) {
    throw new Error('watch は操作の比較を修正に採用するときだけ指定できます');
  }
}

function validateUse({ ref, use }: Loose<Response>, verdict: string): void {
  // A resolved problem stays on record without blocking any verdict.
  const earlier = lensOf(ref) === ControllerReport.earlier;
  if (use === 'dismiss' || (earlier && use === 'keep')) return;
  if (use === 'fix') {
    if (verdict === 'needs_check') {
      throw new Error(`${ref} に修正すべき差分がある場合は change にしてください`);
    }
    if (verdict === 'pass') throw new Error(`${ref} の修正を残して合格にはできません`);
    return;
  }
  if (use === 'ask') {
    if (verdict !== 'unsure' && verdict !== 'needs_check') {
      throw new Error(`${ref} に人の判断が必要な場合は unsure、検証の追加だけなら needs_check にしてください`);
    }
    return;
  }
  const choices = earlier ? 'fix、keep、dismiss、ask' : 'fix、dismiss、ask';
  throw new Error(`${ref} の採否を ${choices} から選んでください`);
}

/** Every signal of the reports needs exactly one answer. */
function validateResponses({ responses, verdict }: Loose<Judgment>, reports: Reports): void {
  const known = new Set(Object.values(reports).flatMap((report) => Object.keys(report.signals)));
  const unanswered = new Set(known);
  for (const response of responses) {
    // Name only identifiers of the controller. Never repeat other output of a
    // model in the next attempt or in a log.
    if (!known.has(response.ref)) {
      if (known.size === 0) throw new Error('今回の指摘はありません。responses は空配列にしてください');
      throw new Error(`今回の指摘にない ref があります。採否が必要な ref は ${sorted(known)} です`);
    }
    if (!unanswered.delete(response.ref)) {
      throw new Error(`${response.ref} の採否が重複しています。各 ref は1回だけ記載してください`);
    }
    if (!short(response.reason, 240)) {
      throw new Error(`${response.ref} の採否の理由を1〜240文字で記載してください`);
    }
    validateUse(response, verdict);
  }
  if (unanswered.size > 0) {
    throw new Error(`${sorted(unanswered)} の採否がありません。今回の全指摘を含めて返してください`);
  }
}

/**
 * Checks a ruling against the reports of the same version. A new defect or an
 * open question is allowed even if every observer reported nothing, so a pass
 * is never inferred from silence.
 */
export function validateJudgment(
  value: unknown,
  reports: Reports | undefined,
  digest: string,
): asserts value is Judgment {
  if (reports === undefined || !readyForDecision(reports, digest)) {
    throw new Error('同じ版への観測がすべて必要です');
  }
  if (!isJudgment(value)) {
    throw new Error('総合判断には結論、理由を含む次の行動、指摘ごとの採否が必要です');
  }
  validateMeasured(value, reports);
  if (!verdicts.has(value.verdict) || !short(value.action, 480)) {
    throw new Error('総合判断には結論、理由を含む次の行動、指摘ごとの採否が必要です');
  }
  validateResponses(value, reports);
  if (value.verdict !== 'change' && (value.corrections ?? []).length > 0) {
    throw new Error('change 以外では corrections を空配列にしてください');
  }
}

/**
 * Runs only when a new decision is received. Stored judgments without
 * corrections remain readable, but cannot authorize a new repair. `citable`
 * tells whether a quote appears in the current agreement with the person.
 */
export function validateHandoff(judgment: Judgment, citable: (quote: string) => boolean): void {
  if (judgment.verdict !== 'change') return;
  const corrections = judgment.corrections ?? [];
  if (corrections.length === 0) {
    throw new Error('change には corrections が必要です。独自の発見は refs を空配列にして記載してください');
  }
  const fixes = new Set(judgment.responses.filter(({ use }) => use === 'fix').map(({ ref }) => ref));
  for (const correction of corrections) {
    validateCorrection(correction, citable);
    for (const ref of correction.refs) {
      if (!fixes.delete(ref)) {
        throw new Error('corrections の refs には今回 fix とした指摘だけを全体で各1回記載してください');
      }
    }
  }
  if (fixes.size > 0) throw new Error(`corrections の refs に ${sorted(fixes)} がありません`);
}

function validateCorrection(value: unknown, citable: (quote: string) => boolean): void {
  if (
    !isCorrection(value) ||
    !short(value.source, 240) ||
    !short(value.example, 240) ||
    !short(value.expected, 240)
  ) {
    throw new Error('各修正に refs 配列と根拠、具体例、必要な結果を各1〜240文字で記載してください');
  }
  // The source of a regression describes the prior result. A literal match
  // cannot establish what the former behavior meant.
  if (value.basis === 'regression') return;
  if (value.basis !== 'explicit' && value.basis !== 'necessary') {
    throw new Error('修正根拠は explicit、necessary、regression から選んでください');
  }
  if (!citable(value.source)) {
    throw new Error(
      'source は現在の条件、依頼、回答、規約から連続した原文をそのまま引用してください。以前の判断や置換済みの条件は使えません',
    );
  }
}

/**
 * The instructions of a repair, and also the audit view of what was authorized.
 * Never add the narrative, the original suggestions or the reasons for dismissals.
 */
export function repairText({ judgment, reports }: Pick<DecisionRecord, 'judgment' | 'reports'>): string {
  const corrections = judgment.corrections ?? [];
  return corrections
    .map((correction, i) => {
      const origin = correction.refs.length > 0 ? correction.refs.join('、') : '統括の発見';
      const places = correction.refs.map((ref) => place(reports, ref)).join('');
      return `修正 ${i + 1}（${origin}）${places}\n${correctionText(correction)}`;
    })
    .join('\n');
}

const basisLabels: Readonly<Record<CorrectionBasis, string>> = {
  explicit: '明示された条件',
  necessary: '目的に必要な条件',
  regression: '変更前の動作',
};

/** Keeps the adopted wording when the same problem is handed over again. */
export function correctionText({ basis, source, example, expected }: Omit<Correction, 'refs'>): string {
  const lines = [
    [basisLabels[basis], source],
    ['問題例', example],
    ['必要な結果', expected],
  ];
  return lines.map((line) => line.join('\u3000')).join('\n');
}

function place(reports: Reports, ref: string): string {
  const lens = lensOf(ref);
  // An earlier problem names a decision there, not a place in the source.
  if (lens === ControllerReport.earlier) return '';
  const signal = lookup(lookup(reports, lens)?.signals ?? {}, ref);
  return signal === undefined || signal.file === '' ? '' : ` ${signal.file}:${signal.line}`;
}

function lensOf(ref: string): string {
  const end = ref.indexOf('-');
  return end < 0 ? ref : ref.slice(0, end);
}

function sorted(refs: ReadonlySet<string>): string {
  return [...refs].sort().join('、');
}
