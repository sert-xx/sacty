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
function candidates(review: ExternalReview, lines: ReturnType<typeof changedLines>) {
  const previous = new Map(lastAssessment(review)?.findings.map((item) => [item.id, item]));
  const observed = new Set<string>();
  const findings = new Map<string, ReviewFinding>();
  const identity = new Map<string, string>();
  for (const item of previous.values()) {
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
      const valid = checked(item, lines);
      if (valid) observed.add(id);
      if (old) {
        if (valid && !checked(old, lines)) findings.set(id, { ...old, ...item });
        continue;
      }
      findings.set(id, {
        ...item,
        id,
        since: review.rounds.length,
        state: valid ? 'waiting' : 'unsupported',
        why: valid ? '判断待ち' : '該当行と引用を照合できません',
      });
    }
  }
  return { items: [...findings.values()], observed, previous };
}

function decisionContext(review: ExternalReview, packet: PullSnapshot) {
  const lines = changedLines(packet.files);
  const { items, observed, previous } = candidates(review, lines);
  return items.map((item) => ({
    ...item,
    observed: observed.has(item.id),
    current_line: checked(previous.get(item.id) ?? item, lines),
  }));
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
          candidates: decisionContext(review, packet),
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

/** Only the decision can connect a previous issue with an observation in this round. */
function decideEvidence(
  { items, previous, observed }: ReturnType<typeof candidates>,
  decisions: ReviewAnalysis['decisions'],
  lines: ReturnType<typeof changedLines>,
) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const byFinding = Map.groupBy(decisions, (d) => d.id);
  const claims = Map.groupBy(decisions, (d) => d.evidence_id);
  const unique = (id: string) => {
    const group = byFinding.get(id);
    return group?.length === 1 ? group[0] : undefined;
  };
  const carried = new Map<string, CandidateFinding>();
  const disputed = new Set<string>();
  for (const decision of decisions) {
    if (!decision.evidence_id) continue;
    const old = previous.get(decision.id);
    const source = byId.get(decision.evidence_id);
    if (!old || !source || old.path !== source.path) continue;
    const ruling = unique(source.id);
    // A conflicting ruling is not permission to post another comment, even after a human skip.
    if (ruling?.state === 'open' && !source.posted && !source.omitted) disputed.add(source.id);
    if (
      decision.state !== 'open' ||
      !unique(old.id) ||
      old.omitted ||
      (old.state !== 'open' && old.state !== 'waiting') ||
      checked(old, lines) ||
      ruling?.state !== 'duplicate' ||
      ruling.evidence_id ||
      claims.get(source.id)?.length !== 1 ||
      !observed.has(source.id) ||
      source.state !== 'waiting' ||
      source.omitted ||
      source.posted
    )
      continue;
    const { path, line, quote, fact, impact } = source;
    carried.set(old.id, { path, line, quote, fact, impact });
  }
  const contested = (id: string) => byFinding.get(id)?.some((d) => d.state === 'open' || !!d.evidence_id);
  return { carried, disputed, unique, contested };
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
  const group = candidates(review, lines);
  const { carried, disputed, unique, contested } = decideEvidence(group, analysis.decisions, lines);
  round.findings = group.items.map((item) => {
    if (item.omitted || (item.state === 'unsupported' && !item.posted)) return item;
    if (item.state === 'fixed' && unchanged) {
      return contested(item.id)
        ? { ...item, state: 'waiting', why: '前回の解消判定と今回の判断が一致しません' }
        : item;
    }
    const d = unique(item.id);
    const evidence = carried.get(item.id) ?? item;
    if (
      d?.state === 'fixed' &&
      (packet.unreadable?.includes(item.path) ||
        (packet.incomplete_list &&
          !packet.files.some((file) => file.path === item.path || file.previous === item.path)))
    ) {
      return { ...item, state: 'waiting', why: '対象ファイルの変更を確認できないため解消待ちです' };
    }
    if (
      disputed.has(item.id) ||
      (!!d?.evidence_id && !carried.has(item.id)) ||
      !d ||
      (d.state === 'fixed' && ((unchanged && item.state !== 'fixed') || item.since === review.rounds.length)) ||
      (d.state === 'open' && !checked(evidence, lines))
    ) {
      return { ...item, state: 'waiting', why: '根拠または判断を一意に確認できません' };
    }
    return { ...item, ...evidence, state: d.state, why: d.why };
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
