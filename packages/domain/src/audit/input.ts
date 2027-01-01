import type { AuditAction } from '@sacty/contracts/audit';
import { checkRecord, checkRevision, plain } from '../input/fields.js';
import { validId } from '../job/spec.js';
import { integer, shape, text } from '../policy/shape.js';

const common = { kind: text, delivery: integer, revision: integer };
const isReport = shape<Extract<AuditAction, { kind: 'report' }>>(
  { ...common, note: text },
  { task: text, ref: text },
);
const isAssessment = shape<Extract<AuditAction, { kind: 'assess' }>>(
  { ...common, choice: text, reason: text },
  {},
);
const isRetry = shape<Extract<AuditAction, { kind: 'retry' }>>(common, {});

export function isAuditAction(value: unknown): value is AuditAction {
  try {
    auditAction(value);
    return true;
  } catch {
    return false;
  }
}

export function auditAction(value: unknown): AuditAction {
  if (isReport(value) && value.kind === 'report') {
    checkRevision(value.revision);
    checkRevision(value.delivery);
    if (value.task !== undefined && !validId(value.task)) throw new Error('報告先を確認してください');
    if (value.ref !== undefined) checkRecord(value.ref);
    if (!plain(value.note, 1000) || !value.note.trim())
      throw new Error('再現条件と結果を1000文字以内で入力してください');
    return { ...value, kind: 'report', note: value.note.trim() };
  }
  if (
    isAssessment(value) &&
    value.kind === 'assess' &&
    (value.choice === 'keep' || value.choice === 'dismiss')
  ) {
    checkRevision(value.revision);
    checkRevision(value.delivery);
    if (!plain(value.reason, 600) || !value.reason.trim())
      throw new Error('理由を600文字以内で入力してください');
    return { ...value, kind: 'assess', choice: value.choice, reason: value.reason.trim() };
  }
  if (isRetry(value) && (value.kind === 'retry' || value.kind === 'rescan' || value.kind === 'cleanup')) {
    checkRevision(value.revision);
    checkRevision(value.delivery);
    return { ...value, kind: value.kind };
  }
  throw new Error('完了監査の操作と対象を確認してください');
}
