import { digest } from '@sacty/contracts/digest';
import type {
  Baseline,
  Invocation,
  Location,
  Operation,
  OperationNotice,
  OperationResult,
  Reading,
} from '@sacty/contracts/operations';
import type { PageSlot } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import { allowedValue, choiceOf, fieldDestination, locate } from '@sacty/domain/operations';
import { ownedLedger } from '@sacty/domain/ownership';
import { confirmWithoutAgents } from '../permission.js';
import type { StoredTask } from '../tasks.js';
import type { EngineDependencies } from '../engine/turn.js';

type Outcome = Extract<OperationResult, { reading: Reading }>;
type Job = Task & { operation: Operation };
type Work = {
  deps: EngineDependencies;
  stored: StoredTask;
  next: Job;
  signal?: AbortSignal | undefined;
};
type Target = { slot: PageSlot; location: Location; page?: Baseline };
type HoldCode = Exclude<OperationNotice, 'no_value' | 'choose'>;
const messages: Record<HoldCode, string> = {
  edited_page:
    '専用ページ、配置先または下書きが変わりました。元の本文と配置に戻して下書きを解消してから再試行するか、新しい専用ページで依頼し直してください',
  changed: '確認後に対象が変わりました。最新の値と変更案を見て、書き込む値を指定してください',
  settling: 'まだ反映を確認できません。送信期限の10分後に再照合してください。再送はしません',
  page: '専用ページを通常のページ公開で反映し、現在の内容を照合してから再試行してください',
  occupied: 'この対象には未確認の送信があります。先の操作を照合してから再試行してください',
  mismatch: '登録先か操作の定義が変わりました。元の設定が必要です',
  denied: '認証情報またはサービス側の利用範囲を確認してください',
  rejected: '変更値か接続先の設定を確認してください',
  conflict: '別の変更を検出しました。前回の版は上書きしません',
  unknown: '反映を確認できません。再送せず、読み取りだけで確認します',
  not_sent: '操作を開始できませんでした。接続先と実行環境を確認してください',
  not_applied: '更新されなかったことを確認しました。再試行できます',
};
function save({ deps, stored, next }: Work, kind: string, detail: string, page?: PageSlot) {
  return deps.tasks.save(stored, next, { event: { kind: 'operation_' + kind, detail }, ...(page && { page }) });
}
function hold(work: Work, step: 'pending' | 'question' | 'retry', code: HoldCode, page?: PageSlot) {
  const detail = messages[code];
  const { next } = work;
  next.state = 'blocked';
  next.operation.step = step;
  next.operation.notice = detail;
  next.operation.noticeCode = code;
  next.problem = { code: 'operation_' + step, message: detail };
  return save(work, step, detail, page);
}
function done(
  work: Work,
  after: Reading,
  result: NonNullable<Operation['result']>,
  detail: string,
  page?: PageSlot,
) {
  const { next } = work;
  next.state = 'delivered';
  Object.assign(next.operation, { step: 'done', after, result });
  delete next.operation.notice;
  delete next.operation.noticeCode;
  delete next.problem;
  return save(work, result, detail, page);
}

async function resolve({ deps, stored, signal }: Work, sending = false): Promise<Target | undefined> {
  const { task } = stored;
  const op = task.operation;
  if (!op || !deps.operate) return;
  const reading = !sending && op.step === 'pending';
  const { config } = reading
    ? await deps.settings(signal)
    : await confirmWithoutAgents(deps, task, await deps.tasks.pinned(task), signal);
  const location = locate(config, op.choice.connection, task);
  if (!location || (!reading && op.choice.binding !== choiceOf(op.choice.connection, location).binding)) return;
  const { registration: r, page } = location;
  const key = page ? deps.pages.destination(page) : fieldDestination(r.resource, r.field ?? '');
  if (reading && (op.attempt?.destination !== key || op.attempt.route !== r.route)) return;
  const project = task.input.project;
  const origin = task.definition?.url;
  const slot: PageSlot = (await deps.store.page(key)) ?? {
    key,
    revision: 0,
    body: { project, ...(origin && { origin }) },
  };
  const ledger = ownedLedger(slot.body, project, origin);
  if (!ledger) return;
  slot.body = ledger;
  if (page && slot.body.last && slot.body.document)
    return { slot, location, page: { previous: slot.body.last, original: slot.body.document } };
  return { slot, location };
}
function checked(op: Operation, ref: Target, action: Invocation['action'], now: number): Invocation {
  const base = {
    action,
    connection: op.choice.connection,
    destination: ref.slot.key,
    route: ref.location.registration.route,
    ...(ref.page && { page: ref.page }),
  };
  if (action === 'inspect')
    return { ...base, key: digest(['read', op.choice.binding, ref.slot.revision]), until: now + 180000 };
  if (!op.attempt || !op.before || op.intent !== 'replace' || !allowedValue(op.choice, op.requested))
    throw new Error('外部操作の記録が不正です');
  return { ...base, key: op.attempt.key, until: op.attempt.until, before: op.before, value: op.requested };
}
async function invoke(work: Work, ref: Target, action: Invocation['action']): Promise<OperationResult> {
  const { deps, next, signal } = work;
  try {
    if (!deps.operate) return { outcome: 'mismatch' };
    const call = checked(next.operation, ref, action, deps.now());
    signal?.throwIfAborted();
    return await deps.operate(ref.location, call, signal);
  } catch {
    return { outcome: 'unknown' };
  }
}

async function inspect(work: Work, ref: Target) {
  const { next } = work;
  const op = next.operation;
  const response = await invoke(work, ref, 'inspect');
  work.signal?.throwIfAborted();
  if (!('reading' in response))
    return hold(work, 'retry', ref.page && response.outcome === 'conflict' ? 'edited_page' : response.outcome);
  if (response.outcome !== 'current') return hold(work, 'retry', 'mismatch');
  const current = response.reading;
  let restored: PageSlot | undefined;
  if (ref.page && current.version !== ref.page.previous.version) {
    const { previous: original } = ref.page;
    if (
      !response.receipt ||
      digest(response.receipt) !== digest({ ...original, version: current.version }) ||
      current.value !== ref.page.original.intro ||
      !(Number(current.version) > Number(original.version))
    )
      return hold(work, 'retry', 'edited_page');
    restored = { ...ref.slot, body: { ...ref.slot.body, last: response.receipt } };
  }
  const previous = op.before;
  op.before = current;
  delete op.notice;
  delete op.noticeCode;
  if (op.intent === 'inspect') return done(work, current, 'read', '現在の値と版を読み取りました', restored);
  if (op.requested === current.value)
    return done(work, current, 'unchanged', '指定の値と一致しています。書き込みはありません', restored);
  if (
    op.intent === 'replace' &&
    (restored ||
      (previous && (op.stale || previous.version !== current.version || previous.value !== current.value)))
  ) {
    op.stale = true;
    return hold(work, 'question', 'changed', restored);
  }
  if (op.requested !== undefined) {
    op.proposed = op.requested;
    op.step = 'prepare';
  } else op.step = 'interpret';
  return save(work, 'inspected', '現在の値と版を読み取りました', restored);
}

function release(slot: PageSlot) {
  const body = { ...slot.body };
  delete body.pending;
  return { ...slot, body };
}
function confirmed(work: Work, ref: Target, answer: Outcome) {
  const op = work.next.operation;
  const { reading, receipt, outcome } = answer;
  const slot = release(ref.slot);
  if (outcome === 'current' || reading.value !== op.requested || reading.version === op.before?.version)
    return hold(work, 'pending', 'unknown');
  if (ref.page) {
    if (!receipt || outcome !== 'applied') return hold(work, 'pending', 'unknown');
    slot.body.last = receipt;
    slot.body.document = { ...ref.page.original, intro: reading.value };
  }
  return done(
    work,
    reading,
    outcome,
    outcome === 'matched' ? '現在値は依頼と一致します。更新者は確認できません' : '更新後の値と版を確認しました',
    slot,
  );
}

/** After any uncertain outcome even a negative read is provisional until the sender has expired. */
async function reconcile(work: Work, ref: Target) {
  const op = work.next.operation;
  if (!op.attempt || op.attempt.key !== ref.slot.body.pending) return hold(work, 'pending', 'mismatch');
  const answer = await invoke(work, ref, 'reconcile');
  if ('reading' in answer) return confirmed(work, ref, answer);
  if (answer.outcome === 'not_applied') {
    if (work.deps.now() < op.attempt.until + 600000) return hold(work, 'pending', 'settling');
    delete op.attempt;
    return hold(work, 'retry', 'not_applied', release(ref.slot));
  }
  return hold(work, 'pending', answer.outcome);
}

async function prepare(work: Work, ref: Target) {
  const { next, deps, signal } = work;
  const op = next.operation;
  if (!op.before || op.attempt || op.intent !== 'replace' || !allowedValue(op.choice, op.requested))
    return hold(work, 'retry', 'mismatch');
  if (ref.page && ref.page.previous.version !== op.before.version) {
    op.step = 'inspect';
    op.stale = true;
    return save(work, 'recheck', '確認中に専用ページが更新されました。最新の版を読み直します');
  }
  if (op.before.value === op.requested) {
    op.step = 'inspect';
    return save(work, 'recheck', '同じ値を指定したため、最新の状態を確認します');
  }
  const key = digest([next.id, next.revision, op.choice.binding, ref.slot.revision, op.before, op.requested]);
  op.attempt = {
    key,
    until: deps.now() + 180000,
    destination: ref.slot.key,
    route: ref.location.registration.route,
  };
  op.step = 'pending';
  signal?.throwIfAborted();
  // The single authority to write is this successful CAS. A process recovering the
  // queued record, even before the first sender has run, may only reconcile.
  const stored = await save(work, 'sending', '対象、変更前の版、変更値を保存しました', {
    ...ref.slot,
    body: { ...ref.slot.body, pending: key },
  });
  const current: Work = { ...work, stored, next: structuredClone(stored.task) as Job };
  const target = await resolve(current, true).catch(() => undefined);
  if (!target || target.slot.body.pending !== key) return hold(current, 'pending', 'mismatch');
  const answer = await invoke(current, target, 'replace');
  if ('reading' in answer) return confirmed(current, target, answer);
  if (answer.outcome === 'unknown' || answer.outcome === 'not_applied') return reconcile(current, target);
  const released = release(target.slot);
  const pending = current.next.operation;
  delete pending.attempt;
  if (answer.outcome === 'conflict') {
    pending.stale = true;
    pending.step = 'inspect';
    return save(current, 'conflict', messages.conflict, released);
  }
  return hold(current, 'retry', answer.outcome, released);
}

export async function stepOperation(
  deps: EngineDependencies,
  stored: StoredTask,
  signal?: AbortSignal,
): Promise<'stored'> {
  const next = structuredClone(stored.task) as Job;
  const work: Work = { deps, stored, next, signal };
  const op = next.operation;
  const target = await resolve(work).catch(() => undefined);
  signal?.throwIfAborted();
  const waiting = op.step === 'pending' ? 'pending' : 'retry';
  if (!target) await hold(work, waiting, 'mismatch');
  else if (target.location.page && !target.page) await hold(work, waiting, 'page');
  else if (op.step === 'pending') await reconcile(work, target);
  else if (target.slot.body.pending) await hold(work, 'retry', 'occupied');
  else if (op.step === 'inspect') await inspect(work, target);
  else if (op.step === 'prepare') await prepare(work, target);
  else await hold(work, 'retry', 'mismatch');
  return 'stored';
}
