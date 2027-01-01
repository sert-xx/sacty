import type { AuditRecord, AuditScan, Delivery, Trace, Concern, Gap } from '@sacty/contracts/audit';
import type { Task } from '@sacty/contracts/task';
import { combinationView } from '../bundles/progress.js';
import { adoptedProblems, amendmentRevision, decisionRef, openProblems, problemRef } from '../policy.js';
import { checkRef, rejectedThrough } from '../task/feedback.js';
import { currentJudgment } from '../task/judgment.js';
import { orchestrated, verified } from '../task/version.js';
import { completeMergeFeed, edition, reviewable } from './delivery.js';

/** References only. Logs, diffs, comments and customer data stay in their own records. */
export function inspectDelivery(root: Task, delivery: Delivery, members: Task[], at: number): AuditScan {
  const scan: AuditScan = { at, findings: [], gaps: [], evidence: [] };
  const atRoot = { task: root.id, revision: delivery.revision, digest: delivery.digest };
  if (root.delivery?.revision !== delivery.revision || !reviewable(root)) {
    scan.gaps.push({ ...atRoot, code: 'superseded' });
    return scan;
  }
  scan.evidence.push(atRoot);
  if (delivery.version !== edition(root)) scan.findings.push({ ...atRoot, code: 'changed' });
  if (!root.bundle) {
    inspectItem(scan, root);
    return scan;
  }
  const bundle = root.bundle;
  if (members.length !== bundle.members.length) scan.gaps.push({ ...atRoot, code: 'missing_evidence' });
  const changed = members.filter((t) => t.member?.role === 'change');
  const applied = changed.filter((t) => t.pr_status === 'merged' || (t.state === 'approved' && !t.github));
  if (
    (root.state === 'canceled' && applied.length) ||
    (root.state !== 'canceled' && applied.length !== changed.length)
  ) {
    scan.findings.push({ ...atRoot, code: 'partial_delivery' });
  }
  for (const child of changed) {
    if (child.foreign_merge)
      scan.findings.push({ task: child.id, code: 'changed', digest: child.candidate?.digest });
  }
  if (root.state !== 'canceled') {
    let concern = false;
    let missing = false;
    for (const name of Object.keys(bundle.combinations)) {
      const { status, required } = combinationView(bundle, members, name);
      if (status === 'pass') continue;
      if (required || status === 'fail') concern = true;
      else missing = true;
    }
    if (concern) scan.findings.push({ ...atRoot, code: 'combination' });
    if (missing) scan.gaps.push({ ...atRoot, code: 'missing_evidence' });
  }
  for (const child of applied) inspectItem(scan, child);
  return scan;
}

type Saved = NonNullable<AuditRecord['anchor']>;
/** Limit the immutable event history to the delivery. Never use the newer draft as evidence. */
export function priorRecords(root: Task, delivery: Delivery, saved: Saved): Task {
  const through = (item: { revision: number }) => item.revision <= delivery.revision;
  const review = root.external_review;
  return {
    ...root,
    delivery,
    outputs: root.outputs?.slice(0, saved.outputs),
    external_review:
      saved.round && review ? { ...review, rounds: review.rounds.slice(0, saved.round) } : undefined,
    decisions: root.decisions?.slice(0, delivery.decisions ?? 0),
    verifications: root.verifications?.filter(through),
    sent_back: root.sent_back?.filter(through),
    feedback: root.feedback?.filter(through),
    amendments: root.amendments?.filter(through),
    pr_repairs: root.pr_repairs?.slice(0, saved.patch?.repairs ?? 0),
    release_basis: saved.patch?.basis,
    pr_head: saved.patch?.head,
    foreign_merge: saved.patch?.foreign,
    candidate: undefined,
    checks: undefined,
    pr_feed: undefined,
    published_url: undefined,
  };
}

export function inspectPrior(task: Task, delivery: Delivery, saved: Saved, at: number): AuditScan {
  const evidence = [{ task: task.id, revision: delivery.revision, digest: delivery.digest }];
  const scan: AuditScan = { at, evidence, findings: [], gaps: [] };
  if (
    (saved.patch && saved.patch.digest !== delivery.digest) ||
    (task.outputs?.length ?? 0) !== saved.outputs ||
    (saved.round && task.external_review?.rounds.length !== saved.round) ||
    (task.decisions?.length ?? 0) !== (delivery.decisions ?? 0)
  ) {
    scan.gaps.push({ ...evidence[0]!, code: 'missing_evidence' });
    return scan;
  }
  inspectItem(scan, task, saved.patch);
  return scan;
}

function inspectItem(scan: AuditScan, task: Task, saved?: Saved['patch']): void {
  const {
    release_basis: basis,
    pr_feed: feed,
    verifications: runs = [],
    decisions = [],
    sent_back: returns = [],
  } = task;
  const candidate = saved ?? task.candidate;
  const here: Trace = { task: task.id, digest: candidate?.digest };
  const note = (code: Concern, where: Partial<Trace> = {}) => scan.findings.push({ ...here, ...where, code });
  const gap = (code: Gap) => scan.gaps.push({ ...here, code });
  if (task.external_review) {
    const last = task.external_review.rounds.at(-1);
    if (!last?.summary) gap('missing_evidence');
    if (last?.omissions.length) gap('partial_feed');
    if (last?.publication?.receipt && last?.publication.receipt.head !== last.head) note('changed');
    return;
  }
  if (task.operation) {
    if (task.operation.step !== 'done' || !task.operation.result) gap('missing_evidence');
    if (task.operation.result === 'applied' && task.operation.requested !== task.operation.after?.value)
      note('changed');
    return;
  }
  if (!candidate) {
    if (!task.outputs?.length && !task.inspecting && !runs.length) gap('missing_evidence');
    return;
  }
  if (basis) {
    if (basis.digest !== candidate.digest || (basis.head && basis.head !== task.pr_head))
      note('changed', { revision: basis.revision });
  } else gap('missing_evidence');
  if (task.foreign_merge) note('changed');
  if (task.published_url || saved?.publication) {
    const merged = saved?.publication?.merged ?? task.pr_status === 'merged';
    if (!merged && !task.foreign_merge) gap('no_merge_record');
    if (saved?.publication?.incomplete ?? !completeMergeFeed(task)) gap('partial_feed');
    const head = saved?.publication?.mergedHead ?? (feed?.status === 'merged' ? feed.head : undefined);
    if (head && head !== task.pr_head) note('changed');
  }
  const last = runs.at(-1);
  const test = last && {
    ref: checkRef(last.revision, last.failed ?? 1),
    revision: last.revision,
    digest: last.digest,
  };
  const matched =
    (saved?.passed ?? verified(task)) &&
    (!last ||
      (last.digest === candidate.digest && last.candidate_id === candidate.id && last.failed === undefined));
  if (test) {
    const fromPrior = matched && !!last?.record_digest && test.revision <= (task.delivery?.previous ?? 0);
    scan.evidence.push({ ...here, ...test, ...(fromPrior && { prior_check: true as const }) });
  }
  if (!matched) {
    note('unchecked', test);
  } else if (!last?.record_digest) gap('missing_evidence');
  if (!orchestrated(task) || !decisions.length) gap('untracked');
  else {
    const final = decisions.at(-1)!;
    const where = { ref: decisionRef(decisions.length), revision: final.revision, digest: final.digest };
    scan.evidence.push({ ...here, ...where });
    if (
      final.candidate_id !== candidate.id ||
      final.digest !== candidate.digest ||
      final.judgment.verdict !== 'pass'
    )
      note('unanswered', where);
    else if (!saved && !currentJudgment(task)) gap('missing_evidence');
    const adopted = adoptedProblems(decisions, rejectedThrough(task), task.pr_repairs);
    const open = openProblems(adopted, amendmentRevision(task.amendments));
    // A kept fix remains on the list for future work. It is resolved for this particular edition.
    const outstanding = open.find((p) => {
      if (!task.carry_corrections && p.pull === undefined) return false;
      const kept = final.judgment.responses.some((reply) => {
        const cited = final.reports.earlier?.signals?.[reply.ref];
        return reply.use === 'keep' && cited?.file === problemRef(p) && cited.line === p.number;
      });
      return !kept || p.judged_revision !== amendmentRevision(task.amendments);
    });
    if (outstanding)
      note('unanswered', {
        ref: outstanding.pull === undefined ? decisionRef(outstanding.decision) : where.ref,
        digest: outstanding.digest,
      });
    if (open.some((p) => !task.carry_corrections && p.pull === undefined)) gap('untracked');
  }
  // Rework count alone says nothing about whether the same issue returned.
  const returned = new Set<string>();
  for (const sent of returns) {
    if (sent.revision <= (task.delivery?.previous ?? 0)) continue;
    if (returned.has(sent.digest)) {
      note('repeated_return', { revision: sent.revision, digest: sent.digest });
      break;
    }
    returned.add(sent.digest);
  }
  const failures = new Set<string>();
  for (const run of runs) {
    if (run.revision <= (task.delivery?.previous ?? 0)) continue;
    if (run.failed === undefined || !run.diagnostic) continue;
    if (failures.has(run.diagnostic)) {
      note('repeated_failure', {
        ref: checkRef(run.revision, run.failed),
        revision: run.revision,
        digest: run.digest,
      });
      break;
    }
    failures.add(run.diagnostic);
  }
}
