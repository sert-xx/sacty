import { newId } from '@sacty/contracts/digest';
import type { CombinationRun, CombinationResult } from '@sacty/contracts/bundles';
import type { Result, Spec } from '@sacty/contracts/job';
import { isStoreError } from '@sacty/contracts/store';
import type { Task, Pinned } from '@sacty/contracts/task';
import { binding } from '@sacty/domain/bundles/progress';
import { validateResult, validateSpec } from '@sacty/domain/job';
import { lookup } from '@sacty/domain/policy/shape';
import { failedChecks } from '@sacty/domain/verification';
import { callBackend, confirmStatus, ExecutionFailure } from '../engine/connection.js';
import type { Progress } from '../engine/step.js';
import type { EngineDependencies } from '../engine/turn.js';
import { ApplicationError } from '../errors.js';
import { confirmPermission } from '../permission.js';
import type { StoredTask } from '../tasks.js';
import { membersOf } from './read.js';
import { authorized } from './runners.js';
import { loadCombined, verificationRequest } from './workspace.js';

type Deps = Pick<EngineDependencies, 'tasks' | 'settings' | 'now' | 'execution'>;
const unknown = '組み合わせを検証できません。対象の版、検証環境、接続を確認して再試行してください';

export async function reserveTest(deps: Deps, stored: StoredTask, children: Task[], name: string) {
  const { task } = stored;
  const { bundle } = task;
  if (!bundle || bundle.pending || !bundle.approval) throw new ApplicationError('action');
  const version = binding(bundle, name, children);
  if (!version) throw new ApplicationError('conflict');
  const runner = lookup(bundle.runners ?? {}, name);
  const { timeout, backend } = await deps.tasks.pinned(task);
  const spec: Spec = {
    id: newId(),
    stage: 'verify',
    image: runner?.image ?? 'unavailable',
    ttl_seconds: timeout + 90,
    ...(backend.workspace === 'task' && { runtime: newId() }),
    ...(task.remote_source && { remote: true }),
  };
  const run: CombinationRun = { ...version, name, spec, deadline: 0 };
  const next: Task = { ...task, state: 'queued', bundle: { ...bundle, pending: run } };
  if (!runner) {
    const result = outcome(run, deps.now());
    return keep(deps, stored, result);
  }
  validateSpec(spec);
  return deps.tasks.save(stored, next, {
    event: { kind: 'combination_queued', detail: name + ' の対象と版を固定しました' },
  });
}

function outcome(run: CombinationRun, at: number, result?: Result, commands?: string[][]): CombinationResult {
  const { name, key, spec, versions } = run;
  const base = { name, key, image: spec.image, versions, at };
  if (result && commands) {
    validateResult(result, 'verify');
    if (!result.problem && result.checks) {
      const failed = failedChecks(commands, result.checks, false);
      return { ...base, checks: result.checks, status: failed.length ? 'fail' : 'pass' };
    }
  }
  return { ...base, status: 'unavailable', checks: [], message: unknown };
}

async function keep(deps: Deps, stored: StoredTask, result: CombinationResult) {
  const { task } = stored;
  if (!task.bundle) throw new ApplicationError('snapshot');
  // Keep the latest report per combination. Earlier runs remain identified in the journal.
  const bundle = {
    ...task.bundle,
    results: [...task.bundle.results.filter((r) => r.name !== result.name), result],
  };
  delete bundle.pending;
  if (bundle.retry === result.name) delete bundle.retry;
  const next: Task = { ...task, bundle, state: 'coordinating' };
  const message = { pass: '成功', fail: '失敗', unavailable: '未確認' };
  return deps.tasks.save(stored, next, {
    event: {
      kind: 'combination_' + result.status,
      detail: result.name + ' — ' + message[result.status] + ' (' + result.key + ')',
    },
  });
}

async function authorizedInputs(deps: Deps, root: Task, run: CombinationRun, signal?: AbortSignal) {
  const { bundle } = root;
  const members = (await membersOf(deps, root)).map((stored) => stored.task);
  const selected = members.filter((task) => run.versions.some((v) => v.target === task.input.target));
  const runner = lookup(bundle?.runners ?? {}, run.name);
  const test = lookup(bundle?.combinations ?? {}, run.name);
  if (
    !bundle ||
    !test ||
    !runner ||
    runner.image !== run.spec.image ||
    binding(bundle, run.name, members)?.key !== run.key
  )
    throw new ApplicationError('snapshot');
  const settings = await deps.settings(signal);
  const { registration } = authorized(settings.config, root.input.backend, test);
  if (registration !== runner.registration) throw new ApplicationError('scope');
  for (const child of selected)
    await confirmPermission({ settings: async () => settings }, child, await deps.tasks.pinned(child), signal);
  return { members, commands: test.checks };
}

async function change(
  deps: Deps,
  stored: StoredTask,
  run: CombinationRun,
  phase: string,
  state: Task['state'] = 'running',
): Promise<Progress> {
  const task = stored.task;
  if (!task.bundle) throw new ApplicationError('snapshot');
  const next: Task = { ...task, state, bundle: { ...task.bundle, pending: run } };
  await deps.tasks.save(stored, next, {
    event: { kind: 'combination_progress', detail: run.name + ' — ' + phase },
  });
  return 'stored';
}

/** Like normal verification, reserve the attempt, bind the instance and persist dispatch before submitting. */
export async function checkStep(deps: Deps, stored: StoredTask, signal?: AbortSignal): Promise<Progress> {
  const { task } = stored;
  const run = task.bundle?.pending;
  if (!run || task.state === 'blocked') return 'idle';
  const { spec } = run;
  if ((run.not_before ?? 0) > deps.now()) return 'waiting';
  try {
    const pinned: Pinned = await deps.tasks.pinned(task);
    const backend = await callBackend(
      () => deps.execution.open({ ...pinned.backend, image: spec.image }),
      signal,
    );
    if (run.result) {
      await callBackend((limit) => backend.remove(spec, limit), signal);
      await keep(deps, stored, run.result);
      return 'stored';
    }
    if (task.bundle?.stopping)
      return await change(
        deps,
        stored,
        { ...run, result: outcome(run, deps.now()) },
        '検証を停止します',
        'cleaning',
      );
    if (!run.deadline)
      return await change(
        deps,
        stored,
        { ...run, deadline: deps.now() + pinned.timeout * 1000 },
        '検証を開始します',
      );
    if (deps.now() >= run.deadline) throw new ApplicationError('not_ready');
    if (!run.created) {
      await authorizedInputs(deps, task, run, signal);
      await callBackend((limit) => backend.ensure(spec, limit), signal);
      return await change(deps, stored, { ...run, created: true }, '検証環境を作成しました');
    }
    const status = confirmStatus(await callBackend((limit) => backend.inspect(spec, limit), signal), spec);
    if (deps.now() >= run.deadline) throw new ApplicationError('not_ready');
    if (status.phase === 'starting' || (status.phase === 'running' && run.dispatched)) return 'waiting';
    const { members, commands } = await authorizedInputs(deps, task, run, signal);
    if (status.phase === 'finished' && run.dispatched && status.result) {
      const result = outcome(run, deps.now(), status.result, commands);
      return await change(deps, stored, { ...run, result }, '結果を保存しました', 'cleaning');
    }
    if (status.phase !== 'ready') throw new ApplicationError('external');
    if (run.accepted) throw new ApplicationError('external');
    if (spec.runtime && !run.loaded) {
      const bound = { ...run, spec: { ...spec, instance: status.instance } };
      const loaded = await loadCombined(deps, backend, bound, members, signal);
      return await change(deps, stored, { ...bound, loaded }, '各対象のファイル一覧を照合しました');
    }
    if (!run.dispatched)
      return await change(deps, stored, { ...run, dispatched: true }, 'コマンドを確定しました');
    const request = await verificationRequest(deps, run, members, commands, pinned.timeout, signal);
    const statusAfter = confirmStatus(
      await callBackend((limit) => backend.submit(spec, request, limit), signal),
      spec,
    );
    if (statusAfter.phase === 'finished' && statusAfter.result) {
      const result = outcome(run, deps.now(), statusAfter.result, commands);
      return await change(deps, stored, { ...run, result }, '結果を保存しました', 'cleaning');
    }
    if (statusAfter.phase !== 'running') throw new ApplicationError('external');
    return await change(deps, stored, { ...run, accepted: true }, '実行を確認しました');
  } catch (error) {
    signal?.throwIfAborted();
    if (isStoreError(error, 'conflict') || isStoreError(error, 'database') || isStoreError(error, 'lease'))
      throw error;
    if (error instanceof ExecutionFailure && error.code === 'unavailable' && (run.faults ?? 0) < 2)
      return change(
        deps,
        stored,
        { ...run, faults: (run.faults ?? 0) + 1, not_before: deps.now() + 1000 * (1 + (run.faults ?? 0)) },
        '同じ実行を再照合します',
        task.state,
      );
    if (run.result) return change(deps, stored, run, '環境の回収に失敗しました。再試行してください', 'blocked');
    return change(deps, stored, { ...run, result: outcome(run, deps.now()) }, unknown, 'cleaning');
  }
}
