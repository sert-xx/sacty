import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { isStoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { Creator, NewInput, Task } from '@sacty/contracts/task';
import { parseIssueUrl, validateLearnRequest, validateNewInput } from '@sacty/domain/input';
import { short } from '@sacty/domain/policy';
import { registeredUrl } from '@sacty/domain/project';
import { recipientsOf } from '@sacty/domain/recipients';

import { ApplicationError, callPort, checkInput } from './errors.js';
import { captureServices } from './operations/links.js';
import { evidence } from './evidence.js';
import { findEnvironments, findProject } from './intake/environments.js';
import { issueRepository, openRequest, type Opened } from './intake/open.js';
import { prepareTask, type Submission } from './intake/prepare.js';
import { deriveLesson } from './intake/study.js';
import type { Settings } from './ports.js';
import { confirmDirect, isRegistered } from './projects.js';
import type { Dependencies, Intake } from './service.js';
import { issueKey, manualKey, type StoredTask } from './tasks.js';

/** What tells a repetition from another request. It never names the person. */
type Identity = Pick<StoredTask, 'key' | 'input_hash'>;

type IntakeDependencies = Pick<
  Dependencies,
  'tasks' | 'settings' | 'sources' | 'contexts' | 'github' | 'projects' | 'jira' | 'wiki'
> & { store: Pick<Dependencies['store'], 'objectOwner'> };

/**
 * Accepts requests. A task is stored in one step together with everything that
 * was fixed for it, so that a failure on the way leaves nothing behind. Nothing
 * is run here.
 */
export function createIntake(deps: IntakeDependencies): Intake {
  const { store, tasks } = deps;
  const readSettings = (signal?: AbortSignal): Promise<Settings> =>
    callPort(() => deps.settings(signal), signal);

  /** Finds the task of an earlier attempt, whose answer may have been lost. */
  async function findRepeated({ key, input_hash }: Identity): Promise<Task | undefined> {
    const stored = await tasks.find(key);
    if (stored === undefined) return undefined;
    if (stored.input_hash !== input_hash) {
      throw new ApplicationError('conflict', '同じ依頼キーで異なる依頼が登録されています');
    }
    return stored.task;
  }

  async function findReceipt({ name }: StoredObject): Promise<Task | undefined> {
    try {
      return (await tasks.get(await store.objectOwner(name))).task;
    } catch (error) {
      if (isStoreError(error, 'not_found')) return undefined;
      throw error;
    }
  }

  /** Reads the project from Git if a URL registers it, so look for a repeated request before. */
  function open(
    { config }: Settings,
    { recipients, ...input }: NewInput,
    signal: AbortSignal | undefined,
  ): Promise<Opened> {
    confirmAgents(config);
    confirmRecipients(config, recipients);
    return openRequest(deps, config, input, signal);
  }

  async function submit(
    identity: Identity,
    settings: Settings,
    submission: Submission,
    signal: AbortSignal | undefined,
    receipts: readonly StoredObject[] = [],
  ): Promise<Task> {
    const { task, change } = await prepareTask(deps, settings, submission, signal);
    if (submission.input.services) {
      task.service_work = await captureServices(
        deps,
        settings.config,
        task.input,
        submission.input.services,
        signal,
      );
    }
    signal?.throwIfAborted();
    const objects = [...(change.objects ?? []), ...receipts];
    // If the same request was stored in the meantime, this returns its task.
    return (await tasks.create(identity, task, { ...change, objects })).task;
  }

  /**
   * Finds the last task of an issue, and the identity that the next one would
   * have. Only a canceled task can have a successor, because its environment is
   * gone and no action starts it again.
   */
  async function findIssue(
    repository: string,
    issue: number,
  ): Promise<{ identity: Identity; last: Task | undefined }> {
    let identity = issueIdentity(repository, issue);
    let last: Task | undefined;
    for (;;) {
      const task = await findRepeated(identity);
      if (task === undefined) return { identity, last };
      last = task;
      if (task.state !== 'canceled') return { identity, last };
      identity = issueIdentity(repository, issue, task.id);
    }
  }

  /**
   * An issue is one request, whatever the options are that it is handed in with.
   * What `sameIssue` compares is refused instead of being ignored.
   */
  async function createFromIssue(
    input: NewInput,
    request: string,
    creator: Creator,
    signal: AbortSignal | undefined,
  ): Promise<Task> {
    const settings = await readSettings(signal);
    const { issue, issue_url, preview, project } = input;
    const registered = isRegistered(settings.config, project);
    const receipts: StoredObject[] = [];
    // A repetition must not fail because of what has changed since it was confirmed.
    if (registered || preview !== undefined) {
      // The same key is the same request, whatever the name and the number refer to by now.
      const hash = contentHash(input);
      const receipt = evidence(`request/${digest([request, hash])}`, hash);
      const known = await findReceipt(receipt);
      if (known !== undefined) return sameIssue(known, input);
      receipts.push(receipt);
    }

    // Only Git tells which repository the number of a registered project belongs to.
    if (issue_url !== undefined) {
      const { github, number } = checkInput(() =>
        parseIssueUrl(issue_url, settings.config.git_access?.github_hosts),
      );
      const known = currentTask((await findIssue(github, number)).last, input, settings);
      if (known !== undefined) return known;
    } else if (!registered && issue !== undefined) {
      const direct = findProject(settings.config, project);
      // In another repository than the one that was shown, the number means another issue.
      confirmDirect(settings.config, input, direct);
      const repository = issueRepository(direct);
      const known = currentTask((await findIssue(repository, issue)).last, input, settings);
      if (known !== undefined) return known;
    }

    const opened = await open(settings, input, signal);
    const { issue: number } = opened.input;
    if (number === undefined) throw new TypeError('Issue の番号が決まっていません');
    const { identity, last } = await findIssue(issueRepository(opened.place.project), number);
    const known = currentTask(last, input, settings);
    if (known !== undefined) return known;
    return sameIssue(await submit(identity, settings, { ...opened, creator }, signal, receipts), input);
  }

  return {
    async create(value, key, creator, signal) {
      const input = checkInput(() => validateNewInput(value));
      checkKey(key);
      const request = manualKey(creator, key);
      if (input.issue !== undefined || input.issue_url !== undefined) {
        return createFromIssue(input, request, creator, signal);
      }
      const identity = { key: request, input_hash: contentHash(input) };
      const known = await findRepeated(identity);
      if (known !== undefined) return known;

      const settings = await readSettings(signal);
      const opened = await open(settings, input, signal);
      return submit(identity, settings, { ...opened, creator }, signal);
    },

    async learn(id, value, key, creator, signal) {
      const request = checkInput(() => validateLearnRequest(value));
      checkKey(key);
      const identity = { key: manualKey(creator, key), input_hash: contentHash({ learn: id, ...request }) };
      const known = await findRepeated(identity);
      if (known !== undefined) return known;

      const settings = await readSettings(signal);
      const { task } = await tasks.get(id);
      if (task.revision !== request.revision) throw new ApplicationError('conflict');
      const { input, study } = await deriveLesson(deps, task, request, signal);
      const opened = await open(settings, input, signal);
      return submit(identity, settings, { ...opened, creator, study }, signal);
    },

    async survey(project, signal, target, backend) {
      const { config } = await readSettings(signal);
      // The check of an environment is about code, so a registered project needs exactly one target.
      const request: NewInput = { project, target, backend, mode: 'prepare' };
      const { input, place } = await openRequest(deps, config, request, signal);
      if (place.project.source === 'notes') throw new ApplicationError('scope');
      const { survey } = await findEnvironments(deps, config, place, input, signal);
      return survey;
    },
  };
}

export function checkKey(key: string): void {
  if (key.trim() !== key || !short(key, 160)) {
    throw new ApplicationError('invalid', '依頼キーは、前後に空白のない160文字以内の1行にしてください');
  }
}

/**
 * Who could receive the work and which images were shown is no part of the
 * request. An accepted task keeps the connections and the images of its intake, so
 * a repetition may find it after they changed.
 */
function contentHash(request: object): string {
  return digest({ ...request, recipients: undefined, run: undefined });
}

/** Whoever was shown the recipients has agreed to these only, and in this order. */
function confirmRecipients(config: Config, shown: NewInput['recipients']): void {
  if (shown === undefined || digest(shown) === digest(recipientsOf(config))) return;
  throw new ApplicationError(
    'conflict',
    'AI の送信先が、確認した後に更新されました。内容を確認し直してから依頼してください',
  );
}

/** The agents of a task are fixed with it, so without any login there is nothing to accept. */
function confirmAgents({ agents }: Config): void {
  if (Object.keys(agents).length > 0) return;
  throw new ApplicationError(
    'scope',
    'AI の接続がないため依頼を受け付けられません。運用者が運用設定の providers に認証の参照を追加し、起動し直してください',
  );
}

function issueIdentity(repository: string, issue: number, canceled?: string): Identity {
  const key = issueKey(repository, issue, canceled);
  return { key, input_hash: digest(key) };
}

/**
 * The task that a request for an issue leads to. Undefined if there is none, or
 * if it was canceled and the name of the project stands for another Git by now.
 * A pull request can exist once a publication was started, even if the task was
 * canceled later. Such an issue is never worked on twice without a person.
 */
function currentTask(last: Task | undefined, input: NewInput, settings: Settings): Task | undefined {
  if (last === undefined) return undefined;
  if (last.input.project !== input.project || !isReplaced(last, settings)) return sameIssue(last, input);
  if (last.state === 'canceled' && last.action_at === undefined) return undefined;
  const subject = `この Issue には、登録を今の Git に変える前の依頼 ${last.id} があります`;
  throw new ApplicationError('conflict', `${subject}。${adviceOn(last)}`);
}

/** How a person can go on with an issue whose last task came from another Git. */
function adviceOn({ action_at: published, state }: Task): string {
  if (state === 'publishing') {
    return '公開の結果が未確認のため、新しい依頼は作れません。管理者が登録を元に戻して再起動してから、公開の結果を照合してください';
  }
  if (state === 'delivered' || state === 'published' || published !== undefined) {
    return '完了したか、PR の作成を始めた依頼です。成果と GitHub の PR を確認し、続きが必要なら、Issue を指定せずに内容を書いて依頼してください';
  }
  return '今の Git でやり直すなら、その依頼を取り消し、取り消しが終わってからもう一度依頼してください。続けるなら、管理者が登録を元に戻して再起動してください';
}

/** Whether the name of its project is now registered with another Git than the one the task came from. */
function isReplaced({ definition, input }: Task, { config, git }: Settings): boolean {
  const url = registeredUrl(config, input.project);
  if (url === undefined) return false;
  if (definition === undefined) return true;
  // Without the rules, nobody can tell two URLs apart, and no new request is accepted either.
  return git !== undefined && !git.sameRepository(url, definition.url);
}

/**
 * Two projects can share a repository, but not the data of a task. Another
 * target, other sources or another environment would look like a successful
 * change of the existing task.
 */
function sameIssue(task: Task, request: NewInput): Task {
  const { input } = task;
  const { environment, from, project, target } = request;
  if (
    input.project !== project ||
    (target !== undefined && target !== input.target) ||
    (from !== undefined && digest(from) !== digest(input.from ?? []))
  ) {
    throw new ApplicationError(
      'conflict',
      'この Issue は、プロジェクト、対象、参照する成果のいずれかが異なる依頼として登録されています',
    );
  }
  if (environment !== undefined && !runsIn(task, request)) {
    const advice = isCanceled(task)
      ? 'その依頼は取り消されているため、続けられません'
      : 'その依頼を続けるなら、作業環境の指定を外してください';
    throw new ApplicationError(
      'conflict',
      `この Issue には、作業環境 ${environment} での実行に決まっていない依頼 ${task.id} が既にあり、指定した作業環境と実行先は反映されません。${advice}。指定した作業環境で進めるなら、Issue を指定せずに内容を書いて依頼してください`,
    );
  }
  return task;
}

/** Nothing starts such a task again, not even while its last attempt is still being removed. */
function isCanceled({ after, state }: Task): boolean {
  return state === 'canceled' || after === 'canceled';
}

/** Until an agent has chosen, the name in the task is only the first candidate. */
function runsIn({ input, stage }: Task, { backend, environment }: NewInput): boolean {
  // One name can stand for another image on another backend.
  const elsewhere = backend !== undefined && backend !== input.backend;
  return stage !== 'choose' && !elsewhere && input.environment === environment;
}
