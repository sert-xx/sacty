import { ServiceSetupError, type Backend, type WorkspaceBackend } from '@sacty/contracts/backend';
import { defaultMemoryMiB } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { maxRequest, Outage } from '@sacty/contracts/job';
import type { Manifest, Problem, Request, Result, Source, Spec, Status } from '@sacty/contracts/job';
import type { Attempt, Pinned, Task } from '@sacty/contracts/task';
import { validateManifest } from '@sacty/domain/job';
import { earlyObserver } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { evidence } from '../evidence.js';
import { checkSources } from '../outputs.js';
import { packOf, readPack } from '../pack.js';
import { exceedsTransfer } from '../ports.js';
import type { Dependencies } from '../service.js';
import { postpone, problem, type Transition } from '../transitions.js';
import {
  callBackend,
  confirmStatus,
  ExecutionFailure,
  faulted,
  foreignEnvironment,
  unusableReply,
} from './connection.js';
import { handOver } from './handover.js';
import { record, unstarted } from './ledger.js';
import { buildRequest } from './request.js';
import { reserveObservers } from './reserve.js';
import { countLoad, countRequest } from './traffic.js';
import { activeAttempt, type Outcome, type Turn } from './turn.js';

type AttemptDependencies = Pick<Dependencies, 'execution' | 'now' | 'settings' | 'store' | 'tasks'> &
  Parameters<typeof buildRequest>[0];

const overdue: Readonly<Problem> = {
  code: 'deadline',
  message: '制限時間を超えたため、結果を採用せずに実行環境を回収します。完了済みの成果は残ります。',
};

const withoutDetails =
  '実行先が使用量の内訳に対応していない可能性があるため、内訳を求めずに同じ試行を照合します';

/** Base64 leaves three quarters of a transfer to the files. Their paths take a little more. */
const loadMiB = Math.floor((maxRequest * 3) / 4 / 1024 ** 2);
const oversizedLoad = `コードとスキル一式は、合わせて約 ${loadMiB} MiB までが目安です。コードの送信範囲（source_paths）を絞るか、スキルの大きな補助ファイルを減らして、新しく依頼してください`;

/**
 * Moves the active attempt on by one step, or returns its result, which is not
 * adopted here. Each step can be repeated after an interruption at any point:
 * it follows only from the stored attempt and from what the backend reports.
 * Work that may have started is never started again.
 */
export async function advance(
  deps: AttemptDependencies,
  turn: Turn,
  signal?: AbortSignal,
): Promise<Outcome | { result: Result }> {
  try {
    return await contact(deps, turn, signal);
  } catch (error) {
    if (error instanceof ExecutionFailure) return faulted(deps, turn.task, error);
    throw error;
  }
}

async function contact(
  deps: AttemptDependencies,
  turn: Turn,
  signal: AbortSignal | undefined,
): Promise<Outcome | { result: Result }> {
  const { task, pinned } = turn;
  const { workspace } = task;
  const { confirmed, created, deadline, dispatched, faults, spec } = activeAttempt(task);
  if (deps.now() >= deadline) return problem(task, overdue);

  const backend = await callBackend(() => deps.execution.open(pinned.backend), signal);
  // An environment that has been loaded also exists for every later attempt.
  if (!created && workspace?.loaded !== true) {
    await callBackend((limit) => backend.ensure(spec, limit), signal);
    return proceed(contacted(task), 'prepared', '実行環境を準備しました');
  }

  const status = confirmStatus(await callBackend((limit) => backend.inspect(spec, limit), signal), spec);
  // The answer can take long, and nobody can tell when the work has ended.
  if (deps.now() >= deadline) return problem(task, overdue);

  switch (status.phase) {
    case 'missing':
    case 'lost':
      return problem(task, lost(status, pinned));
    case 'starting':
      return 'waiting';
    case 'running':
      if (!dispatched) throw foreignEnvironment();
      if (confirmed && faults === undefined) return reserveObservers(deps, turn, status.passed_checks ?? 0);
      return proceed(contacted(task, { confirmed: true }), 'running', '実行中の処理に接続しました');
    case 'finished':
      if (!dispatched) throw foreignEnvironment();
      if (status.result === undefined) throw unusableReply();
      return { result: status.result };
    case 'ready':
      if (confirmed) {
        const message = '実行先が初期状態に戻りました。重複実行を防ぐため停止しました。';
        return problem(task, { code: 'lost', message });
      }
      if (workspace?.loaded === false) return load(deps, turn, backend, status, signal);
      return submit(deps, turn, backend, signal);
  }
}

/**
 * Loads the base and the packed skills into the environment that the attempts of
 * the task share. The manifest identifies both from then on, so another
 * environment has to give the same one. Repeating it changes nothing, because no
 * attempt has started yet.
 */
async function load(
  deps: AttemptDependencies,
  { task, pinned }: Turn,
  backend: Backend,
  { instance }: Status,
  signal: AbortSignal | undefined,
): Promise<Transition> {
  if (!canShare(backend)) {
    throw new ExecutionFailure('configuration', 'この実行先は、タスクの実行環境の共有に対応していません');
  }
  const { base, manifest_digest: known, remote_source: remote, stage, workspace } = task;
  // The attempt was reserved before anyone could observe its environment. A
  // manager only loads into one whose identity it is told.
  const spec = { ...activeAttempt(task).spec, instance };
  const { runtime = '' } = spec;
  if (workspace === undefined || workspace.spec.runtime !== runtime) throw new ApplicationError('snapshot');
  await checkSources(deps, task, signal);
  const source = await sourceOf(deps, task, pinned);
  const manifest = await transfer(backend, spec, source, signal);
  const identity = digest(manifest);
  if (known !== undefined && known !== identity) throw new ApplicationError('snapshot');

  const next = contacted(task);
  next.workspace = { ...workspace, spec: { ...workspace.spec, instance }, loaded: true };
  for (const attempt of [activeAttempt(next), ...(next.peers ?? [])]) attempt.spec.instance = instance;
  next.manifest_digest = identity;
  if (stage === 'choose') {
    const detail = 'ソース転送を行わずに選択用のセッションを準備しました';
    return proceed(next, 'selection_workspace', detail);
  }

  countLoad(next.traffic, source, manifest);
  // The controller has no files of its own to compare with, so it keeps the first manifest.
  const first = remote === true && known === undefined;
  if (first) next.excluded = manifest.excluded ?? 0;
  const objects = first ? [evidence('manifest', manifest)] : [];
  const files = Object.keys(manifest.entries).length;
  const detail = `基準版 ${base.slice(0, 12)} の ${files} ファイルを実行環境 ${runtime.slice(0, 12)} に固定しました`;
  return { next, change: { event: { kind: 'workspace', detail }, objects } };
}

/**
 * Records the intent first and sends the request in the next step. A request
 * whose answer was lost is sent again with the same ID, which the environment
 * accepts only once.
 */
async function submit(
  deps: AttemptDependencies,
  turn: Turn,
  backend: Backend,
  signal: AbortSignal | undefined,
): Promise<Transition> {
  const { task } = turn;
  const { dispatched, spec } = activeAttempt(task);
  const built = await buildRequest(deps, turn, signal);
  if ('problem' in built) {
    // Without a credential, this attempt has never started. After a request, nobody can tell.
    const unusable = !dispatched && built.problem.code === 'auth';
    return unusable ? withoutLogin(turn, built.problem) : problem(task, built.problem);
  }
  const { request } = built;
  if (!dispatched) {
    const next = contacted(task, { dispatched: true });
    if (next.service_work && request.input.services?.some((s) => s.write)) next.service_work.attempt = spec.id;
    countRequest(next.traffic, request);
    return proceed(next, 'dispatch', '試行IDと入力の版を記録しました');
  }
  let reply: Status;
  try {
    reply = await callBackend((limit) => backend.submit(spec, request, limit), signal);
  } catch (error) {
    if (error instanceof ExecutionFailure) return undelivered(deps, task, request, error);
    throw error;
  }
  const { phase } = confirmStatus(reply, spec);
  if (phase !== 'running' && phase !== 'finished') throw unusableReply();
  return proceed(contacted(task, { confirmed: true }), 'started', 'ワーカーが入力を受け付けました');
}

/**
 * The credential of the reserved provider cannot be used, so the other one may
 * take over. A task without records keeps the code and the outcome it always had.
 */
function withoutLogin(turn: Turn, failure: Problem): Transition {
  const { task } = turn;
  if (activeAttempt(task).agent === undefined) {
    // The verification beside an early observer can go on.
    return earlyObserver(task) ? postpone(task, failure) : problem(task, failure);
  }
  return handOver(task, { ...failure, code: Outage.auth }, unstarted, turn, task.problem);
}

/**
 * Plans what follows a request that got no answer. An older manager or runtime
 * refuses the wish for details of the usage before any work starts, so the same
 * attempt asks without it. The next step still looks at the environment first,
 * and the attempt can only start once.
 */
function undelivered(
  deps: Pick<Dependencies, 'now'>,
  task: Task,
  { usage_details: asked }: Request,
  failure: ExecutionFailure,
): Transition {
  const attempt = activeAttempt(task);
  const tooLarge = exceedsTransfer(failure.cause);
  if (
    !attempt.confirmed &&
    !attempt.faults &&
    task.service_work?.attempt === attempt.spec.id &&
    (failure.cause instanceof ServiceSetupError || tooLarge)
  ) {
    // The first submission was definitely refused. A timeout or a later refusal proves nothing.
    const unsent = contacted(task, { dispatched: false });
    delete unsent.service_work?.attempt;
    const failed = faulted(deps, unsent, failure);
    return { ...failed, next: record(failed.next, attempt, unstarted, failed.rejected) };
  }
  const failed = faulted(deps, task, failure);
  // It was too large to leave this side, so no version of the other side is the cause.
  if (tooLarge) {
    return { ...failed, next: record(failed.next, attempt, unstarted, failed.rejected) };
  }
  if (asked === true && failure.code === 'invalid') {
    const next = structuredClone(task);
    activeAttempt(next).totals_only = true;
    return proceed(next, 'usage_totals', withoutDetails);
  }
  // Some runtimes only report that they have not started. The first time, that can be anything.
  const repeated = failure.code === 'unavailable' && attempt.faults !== undefined;
  if (asked === true && repeated) activeAttempt(failed.next).totals_only = true;
  return failed;
}

/** What the environment has to contain. Only the settings fixed at intake select it. */
async function sourceOf(
  deps: Pick<Dependencies, 'store' | 'tasks'>,
  task: Task,
  { context, project }: Pinned,
): Promise<Source> {
  const { base, branch, github, remote_source: remote = false, source_digest, stage } = task;
  if (task.audit_of) {
    if (remote || github || task.notes_only !== true || stage !== 'respond')
      throw new ApplicationError('snapshot');
    return { commit: base, files: {} };
  }
  if (remote !== (project.source === 'github')) throw new ApplicationError('snapshot');
  // The choice can still lead to other rules, so it gets no skills either.
  if (stage === 'choose') return { commit: base, files: {} };
  const paths = project.source_paths;
  if (remote && (project.github !== github || project.branch !== branch)) {
    throw new ApplicationError('snapshot');
  }
  const named = packOf(context);
  const pack = named === undefined ? undefined : await readPack(deps, task, named);
  if (remote) return { commit: base, github, paths, files: null, pack };
  return { commit: base, paths, files: await deps.tasks.read(task, 'base', source_digest), pack };
}

/** Sends the source and confirms that all of it has arrived. */
async function transfer(
  backend: WorkspaceBackend,
  spec: Spec,
  source: Source,
  signal: AbortSignal | undefined,
): Promise<Manifest> {
  try {
    const manifest = await callBackend((limit) => backend.load(spec, source, limit), signal);
    confirmManifest(manifest, source);
    return manifest;
  } catch (error) {
    if (source.pack === undefined || !(error instanceof ExecutionFailure) || error.code !== 'invalid') {
      throw error;
    }
    // Nothing was sent, so the versions of the other side are not the cause.
    if (exceedsTransfer(error.cause)) {
      throw new ExecutionFailure('configuration', `${error.message}。${oversizedLoad}`, { cause: error });
    }
    // An older runtime or manager refuses a pack or drops it. The work must not start without it.
    const message = `${error.message}。スキルの補助ファイルを搬入できたか確認できません。Runtime と Manager を制御側と同じ版にそろえてください`;
    throw new ExecutionFailure('configuration', message, { cause: error });
  }
}

function confirmManifest(manifest: Manifest, source: Source): void {
  try {
    validateManifest(manifest, source);
  } catch (error) {
    throw unusableReply(error);
  }
}

function canShare(backend: Backend): backend is WorkspaceBackend {
  return backend.load !== undefined;
}

/** A successful contact proves that the environment exists, and ends a series of failures. */
function contacted(task: Task, changes: Partial<Attempt> = {}): Task {
  const next = structuredClone(task);
  const active = activeAttempt(next);
  Object.assign(active, { created: true }, changes);
  delete active.faults;
  delete active.not_before;
  return next;
}

function proceed(next: Task, kind: string, detail: string): Transition {
  return { next, change: { event: { kind, detail } } };
}

/** An observed lack of memory is shown as what it is. It does not prove the cause. */
function lost({ observed_reason: reason }: Status, { backend }: Pinned): Problem {
  const { kind, memory_mib: limit = defaultMemoryMiB } = backend;
  const sentences = [
    '実行環境が失われました。重複実行を避けるため停止しました。完了済みの工程は保持しています。',
  ];
  if (reason === 'oom') {
    sentences.push(
      'この実行環境でメモリ不足を観測しました。ほかの原因も考えられます。担当の同時実行数と管理者のメモリ設定を確認してください。',
    );
  }
  if (kind === 'docker' || kind === 'kubernetes') sentences.push(`メモリ上限は ${limit} MiB です。`);
  return { code: 'lost', message: sentences.join('') };
}
