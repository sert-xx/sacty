import type { AuditRecord, AuditView, Auditing } from '@sacty/contracts/audit';
import { StoreError } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import { auditAction } from '@sacty/domain/audit/input';
import { auditKey, currentDelivery } from '@sacty/domain/audit/delivery';
import { checkRevision } from '@sacty/domain/input/fields';
import { ApplicationError, checkInput } from '../errors.js';
import { original } from '../history.js';
import { identified } from '../person.js';
import type { Dependencies } from '../service.js';

type Readers = Pick<Dependencies, 'tasks' | 'now'> & { store: Pick<Dependencies['store'], 'registers'> };

function view(task: Task, { anchor: _internal, ...body }: AuditRecord, revision: number): AuditView {
  const current = currentDelivery(task, body.delivery);
  return { ...body, revision, current };
}

async function load(deps: Readers, id: string, delivery?: number) {
  const { task } = await deps.tasks.get(id);
  const number = delivery ?? task.delivery?.revision;
  if (number === undefined || !deps.store.registers) return;
  checkInput(() => checkRevision(number));
  const key = auditKey(id, number);
  const entry = await deps.store.registers.read('audit', key);
  if (!entry) throw new StoreError(task.delivery?.revision === number ? 'damaged' : 'not_found');
  if (entry.body.task !== id || entry.body.delivery.revision !== number) throw new StoreError('damaged');
  return { task, key, ...entry };
}

export function auditing(deps: Readers): Auditing {
  return {
    async audit(id, number, signal) {
      const entry = await load(deps, id, number);
      signal?.throwIfAborted();
      return entry && view(entry.task, entry.body, entry.revision);
    },
    async assess(id, input, creator, signal) {
      const action = checkInput(() => auditAction(input));
      const loaded = await load(deps, id, action.delivery);
      if (!loaded || !deps.store.registers) throw new ApplicationError('action');
      const { task, key, revision } = loaded;
      const body = { ...loaded.body };
      if (revision !== action.revision) throw new ApplicationError('conflict');
      const by = identified(creator);
      const at = deps.now();
      let enqueue = false;
      if (action.kind === 'report') {
        const target = action.task ?? id;
        if (target !== id && !task.bundle?.members.some((m) => m.id === target))
          throw new ApplicationError('invalid');
        const owner = target === id ? task : (await deps.tasks.get(target)).task;
        if (target !== id && owner.member?.parent !== id) throw new ApplicationError('snapshot');
        const record = action.ref ? await original(deps, owner, action.ref, signal) : undefined;
        const number = record?.kind === 'decision' ? Number(record.ref.slice('decision-'.length)) : undefined;
        const sourceRevision =
          number === undefined ? record?.revision : owner.decisions?.[number - 1]?.revision;
        if (
          target === id &&
          ((sourceRevision !== undefined && sourceRevision > action.delivery) ||
            (number !== undefined && number > (body.delivery.decisions ?? 0)))
        )
          throw new ApplicationError('invalid');
        const report = {
          by,
          at,
          note: action.note,
          task: target,
          ref: record?.ref,
          revision: sourceRevision,
          digest: record?.digest,
        };
        body.reports = [...(body.reports ?? []), report];
        if (body.scan && !body.advice && view(task, body, revision).current) {
          body.advice = { attempt: 1, at, state: 'waiting' };
          enqueue = true;
        }
      } else if (action.kind === 'assess') {
        if (!body.scan || (!body.reports?.length && !body.scan.findings.length))
          throw new ApplicationError('action');
        const assessment = {
          by,
          at,
          choice: action.choice,
          reason: action.reason,
          reports: body.reports?.length ?? 0,
        };
        body.assessments = [...(body.assessments ?? []), assessment];
      } else if (action.kind === 'rescan') {
        if (
          !view(task, body, revision).current ||
          !body.scan?.gaps.some((g) => g.code === 'missing_evidence') ||
          ['waiting', 'running', 'releasing'].includes(body.advice?.state ?? '')
        )
          throw new ApplicationError('action');
        delete body.scan;
        enqueue = true;
      } else if (action.kind === 'cleanup') {
        if (body.advice?.state !== 'cleanup') throw new ApplicationError('action');
        body.advice = { ...body.advice, state: 'releasing', release: { by, revision: revision + 1 } };
        enqueue = true;
      } else {
        const advice = body.advice;
        if (
          !advice ||
          !(
            ['failed', 'unavailable'].includes(advice.state) ||
            (advice.state === 'received' && (advice.reportCount ?? 0) < (body.reports?.length ?? 0))
          ) ||
          !view(task, body, revision).current
        )
          throw new ApplicationError('action');
        body.prior = [...(body.prior ?? []), advice];
        body.advice = { attempt: advice.attempt + 1, at, state: 'waiting' };
        enqueue = true;
      }
      signal?.throwIfAborted();
      await deps.store.registers.commit([
        { kind: 'audit', id: key, revision, body, notice: enqueue ? 'enqueue' : undefined },
      ]);
      return view(task, body, revision + 1);
    },
  };
}
