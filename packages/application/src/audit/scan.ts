import type { AuditRecord, AuditScan, Trace } from '@sacty/contracts/audit';
import { digest } from '@sacty/contracts/digest';
import type { Task } from '@sacty/contracts/task';
import { currentDelivery } from '@sacty/domain/audit/delivery';
import { inspectDelivery, inspectPrior, priorRecords } from '@sacty/domain/audit/inspect';
import { isStoreError } from '@sacty/contracts/store';
import { isApplicationError } from '../errors.js';
import { reviewPacket } from '../reviews/round.js';
import { readArtifact } from '../outputs.js';
import { recordedChecks } from '../history.js';
import type { Dependencies } from '../service.js';

type Readers = Pick<Dependencies, 'tasks' | 'now'>;

export async function scanDelivery(
  deps: Readers,
  root: Task,
  { delivery, anchor }: AuditRecord,
  signal: AbortSignal,
): Promise<AuditScan> {
  // A foreign merge records what we observed while a local repair can still be in flight.
  // Later checks or returns can concern the very same digest and must not change that observation.
  const past = currentDelivery(root, delivery) && !root.foreign_merge ? undefined : anchor;
  if (past) root = priorRecords(root, delivery, past);
  const members: Task[] = [];
  for (const item of root.bundle?.members ?? []) {
    signal.throwIfAborted();
    try {
      const { task } = await deps.tasks.get(item.id);
      if (
        task.member?.parent === root.id &&
        item.role === task.member.role &&
        item.target === task.input.target
      )
        members.push(task);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  const scan = past
    ? inspectPrior(root, delivery, past, deps.now())
    : inspectDelivery(root, delivery, members, deps.now());
  if (scan.gaps.some((g) => g.code === 'superseded')) return scan;
  const tasks = [root, ...members];
  for (const task of tasks) {
    signal.throwIfAborted();
    try {
      if (task.external_review) await reviewPacket(deps.tasks, task);
      for (const output of task.outputs ?? []) {
        signal.throwIfAborted();
        await readArtifact(deps, task, output);
      }
      if (task.operation) await deps.tasks.pinned(task);
    } catch (error) {
      if (!missing(error)) throw error;
      markGap(scan, { task: task.id });
    }
    const candidate = task === root && past ? past.patch : task.candidate;
    if (!candidate || !scan.evidence.some((e) => e.task === task.id)) continue;
    try {
      await deps.tasks.confirm(task, 'version/' + candidate.id, candidate.digest);
    } catch (error) {
      if (!missing(error)) throw error;
      markGap(scan, { task: task.id, digest: candidate.digest });
    }
  }
  const seen = new Set<string>();
  for (const trace of [...scan.evidence, ...scan.findings]) {
    const task = tasks.find((t) => t.id === trace.task);
    if (!task || !trace.ref) continue;
    const key = task.id + ':' + trace.ref;
    if (seen.has(key)) continue;
    signal.throwIfAborted();
    seen.add(key);
    try {
      if (trace.ref.startsWith('decision-')) {
        const record = task.decisions?.[Number(trace.ref.split('-')[1]) - 1];
        if (!record) {
          markGap(scan, trace);
          continue;
        }
        await deps.tasks.confirm(task, 'decision/' + record.id, digest(record));
      } else {
        const run = task.verifications?.find((v) => v.revision === trace.revision);
        if (!run) {
          markGap(scan, trace);
          continue;
        }
        const checks = await recordedChecks(deps, task, run);
        if (
          run === task.verifications?.at(-1) &&
          digest(checks) !== (past?.patch?.checks ?? digest(task.checks ?? []))
        )
          markGap(scan, trace);
      }
    } catch (error) {
      if (!missing(error)) throw error;
      markGap(scan, trace);
    }
  }
  return scan;
}

function missing(error: unknown): boolean {
  return (
    isApplicationError(error, 'snapshot') || isStoreError(error, 'damaged') || isStoreError(error, 'not_found')
  );
}
function markGap(scan: AuditScan, trace: Trace) {
  scan.gaps.push({ ...trace, code: 'missing_evidence' });
}
