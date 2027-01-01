import { digest } from '@sacty/contracts/digest';
import type {
  CandidateFinding,
  ExternalReview,
  PullSnapshot,
  ReviewAnalysis,
  ReviewAssignment,
  ReviewFile,
  ReviewFinding,
  ReviewRound,
} from '@sacty/contracts/reviews';
import { short } from '../policy.js';
import { assessChange } from './risk.js';

export function reviewKey(github: string, number: number): string {
  return 'review/' + digest([github.toLowerCase(), number]);
}
export function reviewPatch(files: readonly ReviewFile[]): string {
  return files.map((f) => '--- a/' + (f.previous ?? f.path) + '\n+++ b/' + f.path + '\n' + f.patch).join('\n');
}
export function revisionOf(snapshot: PullSnapshot, at: number): ReviewRound {
  const { github, number, url, head, base, branch, ref, fork, open, writable, ci, omissions } = snapshot;
  const header = { github, number, url, head, base, branch, ref, fork, open, writable, ci, omissions };
  return { ...header, snapshot: digest(snapshot), created: at, observations: [], findings: [] };
}
export function sameRevision(left: ReviewRound, right: PullSnapshot): boolean {
  return left.snapshot === digest(right) && !left.stale && right.open;
}

/** Only added lines on the right of this exact diff can become new comments. */
export function changedLines(files: readonly ReviewFile[]): Map<string, Map<number, string>> {
  const out = new Map<string, Map<number, string>>();
  for (const { path, patch } of files) {
    const lines = new Map<number, string>();
    out.set(path, lines);
    let n = 0;
    for (const line of patch.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk) {
        n = Number(hunk[1]);
        continue;
      }
      if (!n) continue;
      if (line.startsWith(' ')) n++;
      if (line.startsWith('+')) lines.set(n++, line.slice(1).trimEnd());
    }
  }
  return out;
}

function checked(item: CandidateFinding, lines: ReturnType<typeof changedLines>): boolean {
  return (
    item.line > 0 &&
    item.quote.trim().length > 0 &&
    lines.get(item.path)?.get(item.line)?.trim() === item.quote.trim()
  );
}
export function reviewPass(round: ReviewRound): ReviewAssignment['pass'] {
  if (!round.observations.length) return 'overview';
  if (round.observations.length === 1 && round.observations[0].perspectives.length) return 'specialist';
  return 'decision';
}

function fingerprint({ path, line, quote, fact }: CandidateFinding): string {
  return digest([path, line, quote.trim(), fact.trim().toLowerCase().replace(/\s+/g, ' ')]).slice(0, 16);
}
function current(review: ExternalReview): ReviewRound {
  const round = review.rounds.at(-1);
  if (!round || round.summary !== undefined) throw new Error('レビューが進行中ではありません');
  return round;
}
export function lastAssessment(review: ExternalReview): ReviewRound | undefined {
  return review.rounds.slice(0, -1).findLast((round) => !!round.summary);
}
/** A line number from a model is a hint. Keep the raw observation and anchor only a unique literal match in the same file. */
function anchored<T extends CandidateFinding>(item: T, lines: ReturnType<typeof changedLines>): T {
  if (checked(item, lines) || !item.quote.trim()) return item;
  const matches = [...(lines.get(item.path) ?? [])].filter(([, text]) => text.trim() === item.quote.trim());
  return matches.length === 1 ? { ...item, line: matches[0][0] } : item;
}
function candidates(review: ExternalReview, packet: PullSnapshot): ReviewFinding[] {
  const last = lastAssessment(review);
  const lines = changedLines(packet.files);
  const findings = new Map<string, ReviewFinding>();
  const identity = new Map<string, string>();
  for (const item of last?.findings ?? []) {
    if (
      !item.posted &&
      !item.omitted &&
      (item.state === 'duplicate' || item.state === 'outside' || item.state === 'unsupported')
    )
      continue;
    const moved = anchored(item, lines);
    findings.set(item.id, moved);
    identity.set(fingerprint(moved), item.id);
  }
  for (const { observations } of current(review).observations) {
    for (const raw of observations) {
      const item = anchored(raw, lines);
      const key = fingerprint(item);
      const id = identity.get(key) ?? key,
        old = findings.get(id);
      if (old) {
        if (checked(item, lines) && !checked(old, lines)) findings.set(id, { ...old, ...item });
        continue;
      }
      const valid = checked(item, lines);
      findings.set(id, {
        ...item,
        id,
        since: review.rounds.length,
        state: valid ? 'waiting' : 'unsupported',
        why: valid ? '判断待ち' : '該当行と引用を照合できません',
      });
    }
  }
  return [...findings.values()];
}

export function reviewInput(review: ExternalReview, packet: PullSnapshot): ReviewAssignment {
  const round = current(review);
  const metadata = { ...packet, files: undefined };
  const pass = reviewPass(round);
  const perspectives = round.observations[0]?.perspectives;
  const previous = lastAssessment(review);
  const context = JSON.stringify({
    ...metadata,
    perspectives,
    previous: previous && { head: previous.head, base: previous.base, findings: previous.findings },
    ...(pass === 'decision'
      ? {
          candidates: candidates(review, packet),
          reports: round.observations.map(({ summary, risk }) => ({ summary, risk })),
        }
      : {}),
  });
  return { pass, context };
}

export function validateAnalysis(result: ReviewAnalysis): void {
  const { summary, decisions, observations, perspectives, risk } = result;
  const concise = (s: string) => short(s, 720);
  if (
    ![summary, risk.impact, risk.evidence, risk.check, ...risk.gaps].every(concise) ||
    !perspectives.every((p) => concise(p.reason)) ||
    !observations.every(
      (o) => [o.fact, o.impact].every(concise) && o.quote.length <= 2000 && o.path.length <= 1024,
    ) ||
    !decisions.every((d) => d.id.length <= 80 && concise(d.why))
  )
    throw new Error('各説明を空にせず、根拠と影響を短い文で記述してください');
}

/** A missing or ambiguous ruling remains visible. Never turn an observation failure into a clean review. */
export function applyAnalysis(review: ExternalReview, packet: PullSnapshot, analysis: ReviewAnalysis): boolean {
  validateAnalysis(analysis);
  const round = current(review);
  if (round.snapshot !== digest(packet)) throw new Error('レビューの比較対象が変わりました');
  const pass = reviewPass(round);
  if (pass !== 'decision') {
    round.observations.push(analysis);
    return false;
  }
  if (analysis.observations.length) throw new Error('統合時は観測済みの候補を判断してください');
  const lines = changedLines(packet.files);
  const previous = lastAssessment(review);
  const unchanged = previous?.head === round.head && previous.base === round.base;
  const gaps = [...round.omissions, ...round.observations.flatMap((r) => r.risk.gaps)];
  if (round.ci !== 'success') gaps.push('CI の成功を確認できません');
  round.findings = candidates(review, packet).map((item) => {
    if (item.omitted || (item.state === 'unsupported' && !item.posted)) return item;
    if (item.state === 'fixed' && unchanged) return item;
    const decisions = analysis.decisions.filter((d) => d.id === item.id);
    const d = decisions[0];
    if (
      d?.state === 'fixed' &&
      (packet.unreadable?.includes(item.path) ||
        (packet.incomplete_list &&
          !packet.files.some((file) => file.path === item.path || file.previous === item.path)))
    ) {
      return { ...item, state: 'waiting', why: '対象ファイルの変更を確認できないため解消待ちです' };
    }
    if (
      decisions.length !== 1 ||
      !d ||
      (d.state === 'fixed' && ((unchanged && item.state !== 'fixed') || item.since === review.rounds.length)) ||
      (d.state === 'open' && !checked(item, lines))
    ) {
      return { ...item, state: 'waiting', why: '根拠または判断を一意に確認できません' };
    }
    return { ...item, ...d };
  });
  if (round.findings.some((f) => f.state === 'waiting' || f.state === 'unsupported'))
    gaps.push('照合できない指摘があります');
  if (!round.observations.length) throw new Error('観測がありません');
  round.summary = analysis.summary;
  const opinion = round.observations.find((r) => r.risk.level === 'high')?.risk ?? analysis.risk;
  round.risk = assessChange(
    packet.files.map((f) => f.path),
    reviewPatch(packet.files),
    gaps,
    opinion,
  );
  return true;
}
