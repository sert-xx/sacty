import type { Brief, Citation, Epic, Page } from '@sacty/contracts/policy';
import type { Artifact, InspectionReport, InspectionStatus, Trial, TrialStatus } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';

const trialLabels: Readonly<Record<TrialStatus, string>> = {
  verified: '検証・レビュー済み',
  check_failed: '検証不成立・レビュー前',
  changes_requested: '検証後に要修正',
};
const inspectionLabels: Readonly<Record<InspectionStatus, string>> = {
  pass: '適合',
  difference: '違いあり',
  unknown: '検査不能',
};

export function trialLabel(status: TrialStatus): string {
  return trialLabels[status];
}

/**
 * The complete text of a new artifact. Later tasks cite its lines, so it is
 * stored with the artifact and never rendered again.
 */
export function archiveText(artifact: Omit<Artifact, 'source_text'>): string {
  const { ref, base, title, request, criteria, corrections = [], from, trial, inspection, content } = artifact;
  const { answer, proposal, page, epic, assumptions, unknowns, evidence, reason } = content;
  return [
    trial === undefined ? '' : trialText(trial, title),
    inspection === undefined ? '' : inspectionText(inspection, base),
    row('調査結果', answer),
    proposal === undefined ? '' : proposalText(proposal),
    page === undefined ? '' : pageText(page),
    epic === undefined ? '' : epicText(epic),
    rows('仮説', assumptions),
    rows('未確認', unknowns),
    ...evidence.map((citation) => citationText(citation, artifact)),
    row('選択理由', reason),
    row('成果の版', ref),
    row('基準版', base),
    trial === undefined ? row('元の依頼', title) : '',
    row('本文', request),
    rows('元の条件', criteria),
    ...corrections.map(
      ({ question, answer: reply, revision = 0 }) =>
        row(`質問 ${ref}/r${revision}`, question) + row(`人の補足 ${ref}/r${revision}`, reply),
    ),
    ...(from ?? []).map((source, i) => row(`参照 @${i + 1}`, source)),
  ].join('');
}

/** The outcome without the request, the commands and their output. */
export function inspectionText({ summary, items, limit }: InspectionReport, base: string): string {
  const outcomes = items.map(({ status, exit, title, scope, impact }) => {
    const label = inspectionLabels[status] + (exit === undefined ? '' : `（終了コード ${exit}）`);
    return row(label, title) + row('対象', scope) + (status === 'pass' ? '' : row('条件を外れた場合', impact));
  });
  return [row('点検', summary), row('対象版', base), ...outcomes, row('確認範囲', limit)].join('');
}

/** The draft for its readers. The archived text of a page starts with it. */
export function pageText({ title, intro, sections }: Page): string {
  const parts = sections.map(({ heading, paragraphs }) => row('見出し', heading) + rows('段落', paragraphs));
  return [row('下書き', title), row('概要', intro), ...parts].join('');
}

function trialText(trial: Trial, title: string): string {
  const { status, summary, digest, criteria, required, exits, notes, decision } = trial;
  return [
    row('試作結果', trialLabel(status)),
    row('元の依頼', title),
    row('実装担当の最終報告', summary),
    row('差分', digest),
    rows('試作時の条件', criteria),
    row('必須検証', `${required} 件中 ${exits.length} 件を実行。終了コード ${exits.join('、')}`),
    rows('検証時の注意', notes),
    row('判断', decision),
    row('扱い', '記録時点の候補です。マージや利用者への提供は確認していません。この差分は適用されません。'),
  ].join('');
}

function proposalText({ goal, criteria, approach, excludes, question }: Brief): string {
  return [
    row('提案時の目的', goal),
    row('扱い', '承認前の提案です。実装、検証、公開の権限を与えません。'),
    ...criteria.map((criterion, i) => row(`条件${i + 1}`, criterion)),
    rows('方針', approach),
    rows('対象外', excludes),
    row('質問', question),
  ].join('');
}

function epicText({ title, audience, problem, outcome, measure, acceptance, excludes }: Epic): string {
  return [
    row('エピック案', title),
    row('対象者', audience),
    row('課題', problem),
    row('目指す変化', outcome),
    row('測り方', measure),
    rows('受け入れ条件', acceptance),
    rows('対象外', excludes),
  ].join('');
}

function citationText(citation: Citation, { ref, cited = {} }: Pick<Artifact, 'ref' | 'cited'>): string {
  const { criterion = 0, source, fact, line, quote } = citation;
  // The position of a source is only known to this task. Name the artifact instead.
  const artifact = lookup(cited, source);
  const named = source === '@request' ? `依頼 ${ref}` : source;
  const origin = artifact === undefined ? named : `参照元 ${artifact}`;
  const label = criterion > 0 ? `条件${criterion}の根拠` : '根拠';
  return row(label, fact) + row(`  ${origin}${line === undefined ? '' : `:${line}`}`, quote);
}

function rows(label: string, texts: readonly string[] = []): string {
  return texts.map((text) => row(label, text)).join('');
}

/** Indents the lines after the first, so that no text can imitate another entry. */
function row(label: string, text: string): string {
  return text === '' ? '' : `${label}\u3000${text.replaceAll('\n', '\n    ')}\n`;
}
