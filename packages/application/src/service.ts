import type { Auditing } from '@sacty/contracts/audit';
import type { ExternalOperations } from '@sacty/contracts/operations';
import type { Staffing } from '@sacty/contracts/staffing';
import type { BundleOperations } from '@sacty/contracts/bundles';
import type { Automation } from '@sacty/contracts/automation';
import type { ReviewOperations } from '@sacty/contracts/reviews';
import type { ProjectEdit, ProjectEditResult, ProjectSettings } from '@sacty/contracts/project-edit';
import type {
  Action,
  Artifact,
  Comparison,
  ContextChange,
  ContextEdit,
  ContextFiles,
  ContextMaterial,
  Creator,
  DamagedTask,
  DecisionChanges,
  Detail,
  Feedback,
  Journal,
  DevelopmentRequest,
  DevelopmentResult,
  KnowledgePreview,
  KnowledgeRequest,
  LearnRequest,
  Lookup,
  NewInput,
  OlderTasks,
  PagePreview,
  PageReleaseRequest,
  ProjectPreview,
  SharingMode,
  StandingGroup,
  Survey,
  Task,
  TaskPosition,
  TaskRow,
} from '@sacty/contracts/task';

import type { Ports, Settings } from './ports.js';
import type { Tasks } from './tasks.js';

/**
 * Everything that the command line and the HTTP API can do. Both only translate
 * their input and output. Every failure goes through `describeFailure`.
 *
 * A revision or a digest repeats what the person has seen. If it is no longer
 * current, the call is a conflict and changes nothing.
 *
 * `by` is whose operation a call is. Like the creator, it comes from the
 * authenticated connection and never from the input. The task keeps it with the
 * revision that the call stores. It neither permits nor refuses anything.
 */
export interface Service
  extends ReviewOperations, Automation, BundleOperations, Staffing, ExternalOperations, Auditing {
  /**
   * The creator comes from the authenticated connection, never from the input.
   * The same key from the same person returns the task that already exists.
   */
  create(input: NewInput, key: string, creator: Creator, signal?: AbortSignal): Promise<Task>;
  /** Starts a task that derives a lesson from one record of this task. */
  learn(id: string, request: LearnRequest, key: string, creator: Creator, signal?: AbortSignal): Promise<Task>;
  /**
   * What one repository needs and which environments fit. Nothing is stored or
   * run. Only a registered project has targets. If it has several, the call is
   * refused unless it names one. The environments are judged for the backend
   * that a request with the same choice would use, and the result names it.
   */
  survey(project: string, signal?: AbortSignal, target?: string, backend?: string): Promise<Survey>;

  /** Confirm a consultation's work target. Only approve can authorize the implementation. */
  develop(id: string, input: DevelopmentRequest, by: Creator, signal?: AbortSignal): Promise<DevelopmentResult>;

  act(id: string, action: Action, by: Creator, signal?: AbortSignal): Promise<Task>;

  get(id: string, signal?: AbortSignal): Promise<Task>;
  /** The most recently updated tasks first. A damaged one is named, and the others stay usable. */
  list(limit: number, signal?: AbortSignal): Promise<(Task | DamagedTask)[]>;
  /** Like `list`, but cheap enough for polling and without any content of a request. */
  rows(limit: number, signal?: AbortSignal): Promise<(TaskRow | DamagedTask)[]>;
  detail(id: string, signal?: AbortSignal): Promise<Detail>;
  comparisons(task: Task, signal?: AbortSignal): Promise<Comparison[]>;
  /** With `deliver`, only a change that is ready and confirmed against its evidence. */
  patch(id: string, deliver: boolean, signal?: AbortSignal): Promise<string>;
  /** Like `patch`, but only the displayed version. */
  patchAt(id: string, deliver: boolean, digest: string, signal?: AbortSignal): Promise<string>;
  recall(id: string, lookup: Lookup, signal?: AbortSignal): Promise<Journal>;
  annotate(id: string, feedback: Feedback, by: Creator, signal?: AbortSignal): Promise<Task>;
  /** An empty project accepts the artifact of any project. */
  artifact(project: string, ref: string, signal?: AbortSignal): Promise<Artifact>;
  sharing(ref: string, revision: number, mode: SharingMode, by: Creator, signal?: AbortSignal): Promise<Task>;

  /** The settings in force. For decisions of the caller, never as a response. */
  current(signal?: AbortSignal): Promise<Settings>;
  /**
   * What a registered project defines now. It reads Git and stores nothing. A
   * new request that repeats the preview is only accepted for the same content.
   */
  previewProject(project: string, signal?: AbortSignal): Promise<ProjectPreview>;
  /**
   * The guidance for a new task. An empty project leaves out all decisions. The
   * guidance of a registered project has the name of that project.
   */
  projectContext(project: string, context: string, signal?: AbortSignal): Promise<ContextMaterial>;
  /** The guidance that was fixed for this task. */
  snapshotContext(id: string, signal?: AbortSignal): Promise<ContextMaterial>;
  decisionChanges(id: string, signal?: AbortSignal): Promise<DecisionChanges>;
  /** Without a preview in the request, nothing is written. The proposal in Git never names the person. */
  proposeKnowledge(
    id: string,
    request: KnowledgeRequest,
    by: Creator,
    signal?: AbortSignal,
  ): Promise<KnowledgePreview>;
  /** The caller has to confirm the administrative permission first, as for `editContext`. */
  contextFiles(context: string, signal?: AbortSignal): Promise<ContextFiles>;
  editContext(edit: ContextEdit, signal?: AbortSignal): Promise<ContextChange>;
  /**
   * The definition of a registered project as text, with its history and the pull
   * requests for it. It needs the administrative permission, like the one below.
   */
  projectSettings(project: string, signal?: AbortSignal): Promise<ProjectSettings>;
  /**
   * Checks a change of that definition. With the preview of the check, it becomes
   * a draft pull request, and the same call again finds that one. No task belongs
   * to it, so a record of its own keeps the person.
   */
  editProject(
    project: string,
    edit: ProjectEdit,
    by: Creator,
    signal?: AbortSignal,
  ): Promise<ProjectEditResult>;

  previewPage(id: string, target: string, signal?: AbortSignal): Promise<PagePreview>;
  publishPage(
    id: string,
    revision: number,
    target: string,
    preview: string,
    by: Creator,
    signal?: AbortSignal,
  ): Promise<Task>;
  /** An empty page ID stands for the page known from the interrupted write. */
  reconcilePage(id: string, revision: number, pageId: string, by: Creator, signal?: AbortSignal): Promise<Task>;
  /** Ends the hold of a write that never arrived. Another write needs a new preview. */
  releasePage(id: string, release: PageReleaseRequest, by: Creator, signal?: AbortSignal): Promise<Task>;

  /** Performs at most one stored transition of a task. It never publishes. */
  step(id: string, signal?: AbortSignal): Promise<void>;
  /**
   * Runs the only scheduler of the store, until it is aborted or, on request,
   * idle. It also publishes each verified change of a task with `pr_first`, once
   * and only while the settings permit it. A damaged task does not stop the others, but it is not idle either:
   * once nothing else is left to do, the call rejects with its error.
   *
   * Beside that, it looks at the published pull requests of such tasks until they
   * are merged, if the connection to GitHub can read them. Until idle, it looks at
   * each of them once and waits neither for people nor for checks.
   */
  work(untilIdle: boolean, signal?: AbortSignal): Promise<void>;
}

/** Adds what only the console uses. The command line for a remote service has no counterpart of it. */
export interface ConsoleService extends Service {
  /**
   * One part of the tasks that follow a place in the order of `rows`, or of all tasks.
   * With a group, only its tasks and the damaged ones. Each call reads a limited number
   * of tasks, so it is meant for a person who asks for more, and never for polling.
   */
  olderRows(
    after: TaskPosition | undefined,
    group: StandingGroup | undefined,
    signal?: AbortSignal,
  ): Promise<OlderTasks>;
}

// The parts of the service. One module implements each of them.
export type Intake = Pick<Service, 'create' | 'learn' | 'survey'>;
export type DevelopmentFlow = Pick<Service, 'develop'>;
export type Decisions = Pick<Service, 'act'>;
export type Records = Pick<
  ConsoleService,
  | 'get'
  | 'list'
  | 'rows'
  | 'olderRows'
  | 'detail'
  | 'comparisons'
  | 'patch'
  | 'patchAt'
  | 'recall'
  | 'annotate'
  | 'artifact'
  | 'sharing'
>;
export type Guidance = Pick<
  Service,
  | 'current'
  | 'previewProject'
  | 'projectContext'
  | 'snapshotContext'
  | 'decisionChanges'
  | 'proposeKnowledge'
  | 'contextFiles'
  | 'editContext'
>;
export type ProjectEditing = Pick<Service, 'projectSettings' | 'editProject'>;
export type PagePublishing = Pick<Service, 'previewPage' | 'publishPage' | 'reconcilePage' | 'releasePage'>;
export type Engine = Pick<Service, 'step' | 'work'>;

/** What the parts are created from. Each of them asks only for the members that it uses. */
export interface Dependencies extends Ports {
  tasks: Tasks;
}
