import type { Brief, Lens } from '../policy.js';
import type { CatalogRecipient } from './http.js';

/** How a request proceeds. Only plan, quick and auto can lead to a change. */
export const TaskMode = {
  ask: 'ask',
  research: 'research',
  epic: 'epic',
  researchEpic: 'research-epic',
  page: 'page',
  inspect: 'inspect',
  plan: 'plan',
  quick: 'quick',
  auto: 'auto',
  /** Checks the environment on the unchanged base. */
  prepare: 'prepare',
} as const;
export type TaskMode = (typeof TaskMode)[keyof typeof TaskMode];

/**
 * An identity that the control process has established. It is never read from
 * the body of a request. The source and the id identify it, not the name.
 */
export interface Creator {
  id: string;
  name: string;
  source: string;
}

/** An issue read from GitHub. */
export interface Issue {
  title: string;
  body: string;
  url: string;
  /** Absent if GitHub no longer knows the author. */
  author?: Creator;
}

/** An accepted request, with every default resolved. */
export interface Input {
  environment?: string;
  /** Results of earlier tasks as "task@revision". */
  from?: string[];
  project: string;
  /** The repository to work on, by its name in the definition. Absent if the work needs no code. */
  target?: string;
  title: string;
  request: string;
  criteria?: string[];
  mode: TaskMode;
  /** The name of the project if it is a registered one, whose definition selects the guidance. */
  context: string;
  backend: string;
  lenses: Lens[];
  issue?: number;
  allowed_paths?: string[];
}

/** What only helps to accept a request. The accepted input does not keep it. */
export interface Selector {
  services?: import('../services.js').ServiceGrant[];
  /** Finds the target and the number of the issue. Excludes a number. */
  issue_url?: string;
  /**
   * Repeats the digest that was shown with the project: the one in the preview of a
   * registered project, or the one in the catalog for any other. The request is
   * refused if anything that it covers has changed since.
   */
  preview?: string;
  /**
   * Repeats the digest of what a person was shown about the backend and its images:
   * that of a `RunChoice`, or of the only image in it that the request can use. It
   * selects and permits nothing: the request is refused if this has changed since.
   */
  run?: string;
  /**
   * Repeats the recipients that a person was shown, unless a preview covers them.
   * It selects none of them: the request is refused if they differ now.
   */
  recipients?: CatalogRecipient[];
}

/** The body of a new request. An issue excludes a title and a request text. */
export type NewInput = Pick<Input, 'project'> & Partial<Omit<Input, 'project'>> & Selector;

export const ActionKind = {
  pause: 'pause',
  resume: 'resume',
  cancel: 'cancel',
  approve: 'approve',
  revise: 'revise',
  accept: 'accept',
  publish: 'publish',
  reconcile: 'reconcile',
  cleanup: 'cleanup',
  retry: 'retry',
  answer: 'answer',
  recheck: 'recheck',
  redirect: 'redirect',
  amend: 'amend',
  replan: 'replan',
} as const;
export type ActionKind = (typeof ActionKind)[keyof typeof ActionKind];

/** A decision by a person about the displayed revision of a task. */
export interface Action {
  kind: ActionKind;
  /** The displayed revision. Any other revision is a conflict. */
  revision: number;
  note?: string;
  /** Only for redirect. */
  mode?: TaskMode;
  /** Only for approve. The question cannot be edited. */
  brief?: Brief;
  /** Only for revise. A selection from the paths of the candidate, never empty. */
  revision_paths?: string[];
  /** Only for amend, like the fields below. */
  criterion?: string;
  /** The one-based criterion to replace. Zero or absent appends. */
  replace?: number;
  implement_if_needed?: boolean;
  implement_now?: boolean;
}
