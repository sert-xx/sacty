import type { Backend as BackendConfig } from './config.js';
import { maxRequest, type Manifest, type Request, type Source, type Spec, type Status } from './job.js';

/** Manages the lifecycle of executions. It makes no workflow decisions. */
export interface Backend {
  ensure(spec: Spec, signal?: AbortSignal): Promise<void>;
  inspect(spec: Spec, signal?: AbortSignal): Promise<Status>;
  submit(spec: Spec, request: Request, signal?: AbortSignal): Promise<Status>;
  /** Retires the entire environment, never just one of its attempts. */
  remove(spec: Spec, signal?: AbortSignal): Promise<void>;
  /** Absent if the backend uses a separate environment for each attempt. */
  load?(spec: Spec, source: Source, signal?: AbortSignal): Promise<Manifest>;
}

/** Hosts more than one isolated attempt in each environment. */
export interface WorkspaceBackend extends Backend {
  load(spec: Spec, source: Source, signal?: AbortSignal): Promise<Manifest>;
}

export type Factory = (config: BackendConfig) => Promise<Backend>;

/** The draft that a revised version continues, as it was last published. */
export interface PreviousPublication {
  /** Existing PR handover only. The previous head is also the patch base. */
  append?: { ref: string; comparison: string };
  /** The branch must still hold exactly this commit. The revision becomes its child. */
  head: string;
  /** The number of the pull request in the repository of the publication. */
  number: number;
}

/** A confirmed change to be published as a draft pull request. */
export interface Publication {
  id: string;
  github: string;
  branch: string;
  /** The commit the patch applies to. */
  base: string;
  /** Zero if there is no related issue. */
  issue: number;
  title: string;
  message: string;
  /** The whole change since the base, also if it revises an earlier version. */
  patch: string;
  /** Only used for a new draft. A revision leaves the text of its pull request alone. */
  body: string;
  /**
   * Absent for a new draft. If given, only this pull request is updated. Neither a
   * branch nor another pull request is ever created in its place.
   */
  previous?: PreviousPublication;
}

/** Sensitive. Only for the standard input of the isolated publishing process. */
export interface PublicationInput extends Publication {
  bootstrap: string;
}

/**
 * Returns the head commit of the published branch. It rejects with a
 * PublicationError only for a proven outcome. After any other error, a draft may
 * exist or can still appear, or the revision may be in the previous one. Repeat
 * the same publication to find out.
 */
export type Publisher = (publication: Publication, signal?: AbortSignal) => Promise<string>;

/**
 * What a publisher can prove about its own failure. None of them tells whether an
 * earlier publication has left a draft.
 *
 * - `unwritten`: it has ended before it wrote anything that other people can see.
 * - `refused`: GitHub has refused the branch or the draft, which then did not exist.
 *   With a previous publication, the branch still held only that one.
 * - `collision`: the branch of the task holds another change. It was left alone.
 */
export const PublicationRejection = {
  unwritten: 'unwritten',
  refused: 'refused',
  collision: 'collision',
} as const;
export type PublicationRejection = (typeof PublicationRejection)[keyof typeof PublicationRejection];

const rejections: Record<PublicationRejection, string> = {
  unwritten: '公開を始められませんでした',
  refused: 'GitHub がブランチへの書き込みまたは PR の作成を拒否しました',
  collision: '同じ名前のブランチに別の内容があります',
};

/** Only the code leaves a process. The message never quotes a command or an answer. */
export class PublicationError extends Error {
  readonly code: PublicationRejection;

  constructor(code: PublicationRejection, message: string = rejections[code]) {
    super(message);
    this.name = 'PublicationError';
    this.code = code;
  }
}

export const ManagerOperation = {
  ensure: 'ensure',
  inspect: 'inspect',
  load: 'load',
  submit: 'submit',
  remove: 'remove',
  publish: 'publish',
  operate: 'operate',
} as const;
export type ManagerOperation = (typeof ManagerOperation)[keyof typeof ManagerOperation];

/** The limit of an encoded manager request in bytes. */
export const maxManagerRequest = maxRequest + 4096;

/** Publish takes a publication. Every other operation takes a spec. */
export interface ManagerRequest {
  invocation?: import('./operations.js').Invocation;
  spec?: Spec;
  /** Only for load. */
  source?: Source;
  /** Only for submit. */
  request?: Request;
  publication?: Publication;
}

export const ManagerErrorCode = {
  invalid: 'invalid',
  access: 'access',
  missing: 'missing',
  conflict: 'conflict',
  configuration: 'configuration',
  image: 'image',
  source: 'source',
  unavailable: 'unavailable',
} as const;
export type ManagerErrorCode = (typeof ManagerErrorCode)[keyof typeof ManagerErrorCode];

export interface ManagerReply {
  /** Credential Proxy receipt. The caller checks it against the exact intent. */
  proof?: Record<string, string>;
  /** Only for load. */
  manifest?: Manifest;
  /** Only for inspect and submit. */
  status?: Status;
  /** Only for publish. */
  head?: string;
  /** A rejection only for publish. */
  error?: ManagerErrorCode | PublicationRejection;
}

/** The execution host rejected service setup before submitting work to the agent. */
export class ServiceSetupError extends Error {
  readonly code = 'configuration';
  constructor() {
    super('エージェントは未起動です。実行先の外部サービスの登録、URL と認証の参照を確認してください');
  }
}

/** The known reasons why a remote execution service rejects a valid request. */
export const RejectionCode = {
  image: 'image',
  permission: 'permission',
  configuration: 'configuration',
  not_dispatched: 'not_dispatched',
} as const;
export type RejectionCode = (typeof RejectionCode)[keyof typeof RejectionCode];

export interface Rejection {
  code: RejectionCode;
}
