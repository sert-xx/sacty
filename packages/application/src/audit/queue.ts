import type { AuditRecord, Advice } from '@sacty/contracts/audit';
import { isStoreError, type RegisterBook } from '@sacty/contracts/store';
import { auditKey, currentDelivery } from '@sacty/domain/audit/delivery';
import { isApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import { analysisTask, outcome, releaseChild } from './analysis.js';
import { scanDelivery } from './scan.js';

type Ports = Pick<Dependencies, 'tasks' | 'now' | 'settings'> & {
  store: Pick<Dependencies['store'], 'registers'>;
};
const pageSize = 8;

/** Inspect one receipt while busy. Only spend a model slot when regular work is idle. */
export function auditQueue(deps: Ports) {
  let after: string | undefined;
  let progress = false;
  let wasIdle = false;
  return async (signal: AbortSignal, idle = true): Promise<boolean> => {
    const book = deps.store.registers;
    if (!book?.pending) return false;
    if (idle && !wasIdle) {
      after = undefined;
      progress = false;
    }
    wasIdle = idle;
    const limit = idle ? pageSize : 1;
    let page;
    try {
      page = await book.pending(limit, after);
    } catch {
      signal.throwIfAborted();
      return false;
    }
    for (const { id, cursor } of page) {
      signal.throwIfAborted();
      after = cursor;
      try {
        const step = await advance(deps, book, id, signal, idle);
        if (step === 'start') {
          after = undefined;
          progress = false;
          return true;
        }
        if (step === 'saved') progress = true;
      } catch {
        // A conflicting writer, unreadable row, or transient failure retains the receipt.
        signal.throwIfAborted();
      }
    }
    if (page.length === limit) return idle;
    // A full page of unreadable receipts must not keep a single drain alive.
    const again = progress;
    progress = false;
    after = undefined;
    return idle && again;
  };
}

async function advance(deps: Ports, book: RegisterBook, id: string, signal: AbortSignal, idle: boolean) {
  const record = await book.read('audit', id);
  if (!record || auditKey(record.body.task, record.body.delivery.revision) !== id) return;
  const { revision } = record;
  const audit: AuditRecord = { ...record.body };
  if (audit.scan && !idle) return;
  const save = async (done: boolean) => {
    signal.throwIfAborted();
    await book.commit([{ kind: 'audit', id, revision, body: audit, notice: done ? 'finish' : undefined }]);
    return 'saved' as const;
  };
  try {
    const { task } = await deps.tasks.get(audit.task);
    if (!audit.scan) {
      audit.scan = await scanDelivery(deps, task, audit, signal);
      if (audit.advice || (!audit.scan.findings.length && !audit.reports?.length)) return save(true);
      audit.advice = { attempt: 1, state: 'waiting', at: deps.now() };
      return save(false);
    }
    if (!audit.advice) return;
    const { attempt } = audit.advice;
    if (audit.advice.state === 'waiting' && !currentDelivery(task, audit.delivery)) {
      audit.advice = { attempt, state: 'unavailable', at: deps.now() };
      return save(true);
    }
    const child = await analysisTask(deps, audit, task, signal);
    if (audit.advice.state === 'releasing' && (await releaseChild(deps, child, audit))) return 'start';
    const result = await outcome(deps, child, attempt);
    if (!result) {
      if (audit.advice.state === 'running' || audit.advice.state === 'releasing') return;
      audit.advice = { attempt, state: 'running', at: deps.now(), reportCount: child.audit_of?.reports };
      await save(false);
      return 'start';
    }
    audit.advice = { ...result, release: audit.advice.release };
  } catch (error) {
    signal.throwIfAborted();
    if (isStoreError(error) && !['not_found', 'damaged'].includes(error.code)) throw error;
    if (!audit.scan) {
      audit.scan = {
        at: deps.now(),
        findings: [],
        gaps: [{ task: audit.task, code: 'missing_evidence' }],
        evidence: [],
      };
    } else if (audit.advice?.state === 'releasing') {
      audit.advice = { ...audit.advice, state: 'cleanup' };
    } else {
      const state: Advice['state'] =
        isApplicationError(error) && error.code !== 'snapshot' ? 'unavailable' : 'failed';
      audit.advice = { at: deps.now(), state, attempt: audit.advice?.attempt ?? 1 };
    }
  }
  return save(true);
}
