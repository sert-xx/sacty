import type { Auth } from '@sacty/contracts/config';
import { version as contract } from '@sacty/contracts/job';
import type { Credential, Instructions, Problem, Request } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type { Task, Version } from '@sacty/contracts/task';
import { nextStep } from '@sacty/domain/behavior';
import { supportsDiscovery, validateCredential, validateRequest } from '@sacty/domain/job';
import { changeChecks, fixedAssignment, formatter, preflight } from '@sacty/domain/project';
import { guidanceOf, noGuidance } from '@sacty/domain/switching';
import { answersEarlier, orchestrated } from '@sacty/domain/task';

import { confirmDecisions, confirmRuns, readBase, workingDelta, workingFiles } from '../content.js';
import {
  ApplicationError,
  type ApplicationErrorCode,
  callPort,
  checkInput,
  isApplicationError,
} from '../errors.js';
import { fixedContext } from '../fixed-context.js';
import { packUnsupported } from '../pack.js';
import type { Dependencies } from '../service.js';
import { currentVersion } from '../versions.js';
import { confirmedReferences, currentProject } from './input.js';
import { type AgentStage, workerInput } from './instructions.js';
import { canOverlap } from './reserve.js';
import { activeAttempt, type Turn } from './turn.js';

type RequestDependencies = Pick<Dependencies, 'tasks' | 'settings' | 'secrets' | 'now'>;

/** What the stage determines. The authentication only names a secret, and it is never sent. */
type Work = Omit<
  Request,
  'version' | 'id' | 'stage' | 'timeout_seconds' | 'files' | 'workspace' | 'credential'
> & { auth?: Auth };

const expired: Readonly<Problem> = {
  code: 'deadline',
  message: '制限時間の残りがないため、作業を始めずに実行環境を回収します。完了済みの成果は残ります。',
};
const unauthenticated: Readonly<Problem> = {
  code: 'auth',
  message: '認証情報を取得できません。参照名とログイン状態を確認してください。',
};

/** Everything else says nothing about the input. */
const rejections: Partial<Record<ApplicationErrorCode, string>> = {
  snapshot: 'snapshot',
  sharing: 'reference',
  // Only an inspection that no longer applies is rejected like this here.
  scope: 'inspection_basis',
  invalid: 'request',
};

/**
 * Builds the request of the active attempt from the stored state and from what
 * is permitted now. A repeated call gives the same one, except for the time
 * left and the credential. The step has already confirmed that the attempt
 * belongs to the version, the criteria and the stage of the task.
 *
 * The request holds a secret. A problem never does.
 */
export async function buildRequest(
  deps: RequestDependencies,
  turn: Turn,
  signal?: AbortSignal,
): Promise<{ request: Request } | { problem: Problem }> {
  const { task, pinned } = turn;
  const { deadline, spec } = activeAttempt(task);
  const { id, stage } = spec;
  try {
    const version = task.candidate && (await currentVersion(deps, task));
    const { auth, ...work } =
      stage === 'verify'
        ? await commandWork(deps, turn, signal)
        : await agentWork(deps, turn, stage, version, signal);
    const source = await sourceOf(deps, task, stage);

    const remaining = Math.floor((deadline - deps.now()) / 1000);
    if (remaining < 1) return { problem: expired };
    const timeout = Math.min(remaining, pinned.timeout);
    const request: Request = { version: contract, id, stage, timeout_seconds: timeout, ...source, ...work };
    if (auth !== undefined) {
      const credential = await resolveCredential(deps, work.agent.provider, auth, signal);
      if (credential === undefined) return { problem: unauthenticated };
      request.credential = credential;
    }
    checkInput(() => validateRequest(request));
    signal?.throwIfAborted();
    return { request };
  } catch (error) {
    if (!isApplicationError(error)) throw error;
    const code = rejections[error.code];
    if (code === undefined) throw error;
    return { problem: { code, message: `${error.message}。` } };
  }
}

/** The registered commands of a measurement, an inspection or a verification, without any text of the task. */
async function commandWork(
  deps: RequestDependencies,
  turn: Turn,
  signal: AbortSignal | undefined,
): Promise<Work> {
  const { task, pinned } = turn;
  await confirmedReferences(deps, turn, signal);
  const { candidate, inspecting, measuring } = task;
  const { collect_failures: collecting, comparison } = pinned.project;
  const input: Instructions = { title: '', request: '', criteria: [] };
  const work: Work = { agent: { provider: '' }, context: noGuidance, input };
  if (measuring !== undefined) {
    if (comparison === undefined || measuring.input === undefined) throw new ApplicationError('snapshot');
    await confirmRuns(deps, task, pinned);
    const checks = [comparison.command];
    return { ...work, input: { ...input, mode: 'measure' }, probe_input: measuring.input, checks };
  }

  const { checks } = checkInput(() => changeChecks(task, pinned));
  if (inspecting === true) {
    if (candidate !== undefined || checks.length === 0) throw new ApplicationError('snapshot');
    return { ...work, input: { ...input, mode: 'inspect' }, checks };
  }
  if (candidate === undefined && !preflight(task)) throw new ApplicationError('snapshot');
  return {
    ...work,
    checks,
    progress: canOverlap(task, pinned),
    collect_failures: collecting === true && candidate !== undefined && checks.length > 1,
  };
}

async function agentWork(
  deps: RequestDependencies,
  turn: Turn,
  stage: AgentStage,
  version: Version | undefined,
  signal: AbortSignal | undefined,
): Promise<Work> {
  const { task, pinned } = turn;
  const { agent: reserved, totals_only: totals } = activeAttempt(task);
  const { material } = await fixedContext(deps.tasks, task);
  // The reservation has decided the provider. Without a record, it is the one that the stage starts with.
  const role = fixedAssignment(pinned, stage, reserved?.provider);
  const carried = pinned.project.carry_corrections === true && orchestrated(task);
  if (role === undefined || carried !== (task.carry_corrections === true)) {
    throw new ApplicationError('snapshot');
  }
  const context = guidanceOf(material.stages, stage);
  // Only a shared environment holds the files that these skills consist of.
  if (context.pack !== undefined && task.workspace === undefined) {
    throw new ApplicationError('invalid', packUnsupported);
  }
  await confirmDecisions(deps, task);

  const implementing = stage === 'implement';
  // An optional aid. Without it, the worker still has its normal tools.
  const discovery = [pinned.project, currentProject(turn)].every((project) => project.discovery === true);
  return {
    ...role,
    context,
    input: await workerInput(deps, turn, stage, version, signal),
    discovery: discovery && task.notes_only !== true && supportsDiscovery(stage),
    format: implementing && task.environment ? formatter(pinned, version?.delta ?? {}) : undefined,
    // The repair of a published version hands its problems on without the setting as well.
    carry_corrections: answersEarlier(task) && (implementing || stage === 'decide'),
    // Only a record has a place for them, and the other side may have refused them.
    ...(reserved !== undefined && totals !== true && { usage_details: true }),
  };
}

/** The files to work on, or only their difference to the base that the shared environment holds. */
async function sourceOf(
  deps: RequestDependencies,
  task: Task,
  stage: Stage,
): Promise<Pick<Request, 'files' | 'workspace'>> {
  const { manifest_digest: digest, measuring, remote_source: remote, workspace } = task;
  const choosing = stage === 'choose';
  const original = measuring !== undefined && nextStep(measuring) === 'measure_before';
  if (workspace !== undefined) {
    const { loaded, spec } = workspace;
    if (!loaded || digest === undefined || spec.runtime !== activeAttempt(task).spec.runtime) {
      throw new ApplicationError('snapshot');
    }
    const delta = choosing || original ? undefined : await workingDelta(deps, task);
    return { files: {}, workspace: { digest, delta } };
  }
  if (choosing) return { files: {} };
  // Only a shared environment can fetch the files itself.
  if (remote === true) throw new ApplicationError('snapshot');
  const base = await readBase(deps, task);
  return { files: original ? base : await workingFiles(deps, task, base) };
}

/** Undefined if the value cannot be read or used. No failure of an adapter is shown, not even in part. */
async function resolveCredential(
  { secrets }: Pick<Dependencies, 'secrets'>,
  provider: Request['agent']['provider'],
  { secret = '', auth_file: file = '', ...connection }: Auth,
  signal: AbortSignal | undefined,
): Promise<Credential | undefined> {
  // The controller never consults its own login, keychain or 1Password for this route.
  if (connection.mode === 'runtime') return { mode: 'runtime', value: '' };
  const login = provider === 'codex' && connection.mode === 'subscription';
  try {
    const value = await callPort(() => (login ? secrets.subscription(file) : secrets.resolve(secret)), signal);
    const credential: Credential = { ...connection, value };
    checkInput(() => validateCredential(credential, provider));
    return credential;
  } catch (error) {
    if (isApplicationError(error)) return undefined;
    throw error;
  }
}
