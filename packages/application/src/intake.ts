import { digest } from '@sacty/contracts/digest';
import type { NewInput, Task } from '@sacty/contracts/task';
import { validateLearnRequest, validateNewInput } from '@sacty/domain/input';
import { short } from '@sacty/domain/policy';

import { ApplicationError, callPort, checkInput } from './errors.js';
import { findEnvironments, findProject, selectPlace } from './intake/environments.js';
import { issueRepository, prepareTask, type Submission } from './intake/prepare.js';
import { deriveLesson } from './intake/study.js';
import type { Settings } from './ports.js';
import type { Dependencies, Intake } from './service.js';
import { issueKey, manualKey, type StoredTask } from './tasks.js';

/** What tells a repetition from another request. It never names the person. */
type Identity = Pick<StoredTask, 'key' | 'input_hash'>;

/**
 * Accepts requests. A task is stored in one step together with everything that
 * was fixed for it, so that a failure on the way leaves nothing behind. Nothing
 * is run here.
 */
export function createIntake(
  deps: Pick<Dependencies, 'tasks' | 'settings' | 'sources' | 'contexts' | 'github'>,
): Intake {
  const { tasks } = deps;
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

  async function submit(
    identity: Identity,
    settings: Settings,
    submission: Submission,
    signal: AbortSignal | undefined,
  ): Promise<Task> {
    const { task, change } = await prepareTask(deps, settings, submission, signal);
    signal?.throwIfAborted();
    // If the same request was stored in the meantime, this returns its task.
    return (await tasks.create(identity, task, change)).task;
  }

  return {
    async create(value, key, creator, signal) {
      const input = checkInput(() => validateNewInput(value));
      checkKey(key);
      const settings = await readSettings(signal);
      if (input.issue === undefined) {
        const identity = { key: manualKey(creator, key), input_hash: digest(input) };
        return (await findRepeated(identity)) ?? submit(identity, settings, { input, creator }, signal);
      }

      const repository = issueRepository(findProject(settings.config, input.project));
      const issue = issueKey(repository, input.issue);
      // An issue is one request, whatever the options are that it is handed in with.
      const identity = { key: issue, input_hash: digest(issue) };
      const known = await findRepeated(identity);
      return sameIssue(known ?? (await submit(identity, settings, { input, creator }, signal)), input);
    },

    async learn(id, value, key, creator, signal) {
      const request = checkInput(() => validateLearnRequest(value));
      checkKey(key);
      const identity = { key: manualKey(creator, key), input_hash: digest({ learn: id, ...request }) };
      const known = await findRepeated(identity);
      if (known !== undefined) return known;

      const settings = await readSettings(signal);
      const { task } = await tasks.get(id);
      if (task.revision !== request.revision) throw new ApplicationError('conflict');
      const lesson = await deriveLesson(deps, task, request, signal);
      return submit(identity, settings, { ...lesson, creator }, signal);
    },

    async survey(project, signal) {
      const { config } = await readSettings(signal);
      const place = selectPlace(config, { project });
      if (place.project.source === 'notes') throw new ApplicationError('scope');
      const { survey } = await findEnvironments(deps, config, place, { project }, signal);
      return survey;
    },
  };
}

function checkKey(key: string): void {
  if (key.trim() !== key || !short(key, 160)) {
    throw new ApplicationError('invalid', '依頼キーは、前後に空白のない160文字以内の1行にしてください');
  }
}

/**
 * Two projects can share a repository, but not the data of a task. Other
 * sources would look like a successful change of the existing task.
 */
function sameIssue(task: Task, { project, from }: NewInput): Task {
  const { input } = task;
  if (input.project !== project || (from !== undefined && digest(from) !== digest(input.from ?? []))) {
    throw new ApplicationError(
      'conflict',
      'この Issue は、プロジェクトか参照する成果が異なる依頼として登録されています',
    );
  }
  return task;
}
