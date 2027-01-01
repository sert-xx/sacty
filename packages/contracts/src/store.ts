import type { Creator, DamagedTask, PageLedger, Task, TaskPosition } from './task.js';

/**
 * A task as the journal keeps it. The fields outside the body are authoritative:
 * apply them over the fields of the same name in the body after reading.
 *
 * Times are in milliseconds since the Unix epoch.
 */
export interface TaskRecord {
  id: string;
  /** Identifies the request. Saving a new record with a known key returns the existing one. */
  key: string;
  /** Digest of the original request. It tells a repetition from a different request with the same key. */
  input_hash: string;
  state: Task['state'];
  /** Zero for a record that has not been saved yet. */
  revision: number;
  body: Task;
  created: number;
  updated: number;
}

/** What a caller provides. The store determines the times. */
export type TaskDraft = Omit<TaskRecord, 'created' | 'updated'> & {
  /** A durable hand-off written with the matching event. No background work runs in save. */
  deferred?: RegisterWrite;
};

export interface Event {
  /** The revision of the task that this event produced. */
  revision: number;
  at: number;
  kind: string;
  detail: string;
}

export type EventDraft = Pick<Event, 'kind' | 'detail'>;

/** Immutable evidence of a task. Its name is unique within the task. */
export interface Object {
  name: string;
  data: Uint8Array;
}

/** The state of one page destination, which every task shares. */
export interface PageSlot {
  /** The SHA-256 digest of the destination in hexadecimal. */
  key: string;
  /** Zero to claim a destination that has no slot yet. */
  revision: number;
  body: PageLedger;
}

export interface Revision {
  id: string;
  revision: number;
}

/** The tasks that a scheduler has to look at, read in one snapshot. */
export interface Workset {
  /** Every task with an attempt that may still exist, even above the current limit. */
  active: string[];
  /** The tasks that have waited longest. */
  queued: string[];
  /** The number of attempts that the active tasks occupy. */
  used: number;
}

const messages = {
  conflict: '状態が更新されました。再読み込みしてください',
  key: '同じ識別子で異なる依頼が登録されています',
  not_found: 'タスクまたは成果が見つかりません',
  object_exists: '同じ名前の成果が既に保存されています。保存済みの成果は変更できません',
  too_large: '保存できる成果のサイズを超えています',
  damaged: '保存済みのタスクまたは成果を復元できません',
  lease: '保存先の実行権を取得または更新できません',
  database: '保存先との通信または初期化に失敗しました。接続先、認証、権限、転送可能なサイズを確認してください',
  address:
    '保存先の接続文字列を解釈できません。接続先、利用者、DB 名と、対応している項目だけを指定してください',
  directory: '状態の保存先には権限 0700 の専用ディレクトリを使用してください',
  // An empty place says nothing about the tasks that somebody is looking for.
  absent:
    '指定した保存先に Sacty の履歴がありません。新しい履歴は作っていません。-state、-config、-driver、-dsn-ref と SACTY_V2_ で始まる環境変数が、serve を動かしたときと同じか確認してください',
  // Existing data was left alone, not lost.
  storage:
    '保存先に、この版が作成したと確認できないデータがあります。内容は変更していません。新しく始める場合は、ほかと共有しない空のディレクトリまたは DB を指定してください。使用中の保存先の場合は、版の違い、リンク、破損を確認してください',
} as const;

export type StoreErrorCode = keyof typeof messages;

/** Safe to show to users: it never contains a connection string, a driver message or stored data. */
export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, message: string = messages[code]) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

/**
 * The content of one task cannot be restored. Never act on what is left of it.
 * It says nothing about the other tasks, unlike every other failure of a store.
 */
export class DamagedTaskError extends StoreError {
  /** Stands for the task in a list. */
  readonly task: DamagedTask;

  constructor({ id, state, revision, created, updated }: Omit<DamagedTask, 'damaged'>) {
    const damaged = `タスク ${id} の保存内容が壊れています。このタスクだけを止め、内容は変更していません。進行プロセスを止め、整合したバックアップを復元してから起動し直してください。復元できない場合は、手入力の新しい依頼でやり直してください`;
    super('damaged', damaged);
    this.task = { id, state, revision, created, updated, damaged };
  }
}

export function isStoreError(error: unknown, code?: StoreErrorCode): error is StoreError {
  return error instanceof StoreError && (code === undefined || error.code === code);
}

/**
 * The journal of all tasks. A new state, its event, its objects and its page
 * slot become visible together, or none of them do.
 */
/** Operational records, outside the task journal and under distinct key domains. */
export interface Registers {
  audit: import('./audit.js').AuditRecord;
  index: { ids: string[] };
  drift: { change?: import('./automation.js').TextChange };
  rule: import('./automation.js').Rule;
  choice: import('./automation.js').PendingChoice;
}
export type RegisterWrite = {
  [K in keyof Registers]: { kind: K; id: string; revision: number; body: Registers[K] } & (K extends 'audit'
    ? { notice?: 'enqueue' | 'finish' }
    : unknown);
}[keyof Registers];
export interface RegisterBook {
  /** Only unfinished delivery records. The opaque cursor can be dropped on restart. */
  pending?(limit: number, after?: string): Promise<{ cursor: string; id: string }[]>;
  read<K extends keyof Registers>(
    kind: K,
    id: string,
  ): Promise<{ revision: number; body: Registers[K] } | undefined>;
  /** All revisions must match. A missing record has revision zero. */
  commit(writes: RegisterWrite[]): Promise<void>;
}
export interface NewRecord {
  draft: TaskDraft;
  event: EventDraft;
  objects?: readonly Object[];
}
export interface Store {
  /** Create the parent and its fixed sources in a single transaction, or return the original parent. */
  createFamily?(root: NewRecord, members: readonly NewRecord[]): Promise<TaskRecord>;
  readonly registers?: RegisterBook;
  /** Several hosts may use this store. Then a standby may wait for the lease of another host. */
  readonly shared: boolean;

  /** Rejects with `not_found` if there is no such task, and with a DamagedTaskError if its body is damaged. */
  get(id: string): Promise<TaskRecord>;
  /** Like `get`. Rejects with `not_found` if the request has not been registered. */
  byKey(key: string): Promise<TaskRecord>;
  /** The most recently updated tasks first. A damaged one does not hide the others. */
  list(limit: number): Promise<(TaskRecord | DamagedTask)[]>;
  /** Like `list`, without the bodies. Finds the tasks that any process has changed. */
  revisions(limit: number, includeMembers?: boolean): Promise<Revision[]>;
  /**
   * The places in the order of `list` that follow the given one, or the first ones. No
   * task has to be at the given place any more. A save moves its task to the front, so
   * whoever goes on from the last place finds every other task exactly once.
   */
  positions(limit: number, after?: TaskPosition): Promise<TaskPosition[]>;
  /**
   * `limit` applies to the queued tasks only. The tasks in `except` are left
   * out as if they did not exist, so they take neither a place nor an attempt.
   */
  workset(limit: number, except?: readonly string[]): Promise<Workset>;
  /**
   * The tasks whose ID follows the given one, in the order of their IDs. Begin
   * with '' and go on after the last ID until nothing is left. Unlike `list`,
   * this reaches every task, and never holds more than `limit` of them. With
   * `state`, the others are left out by the database and cost nothing here.
   */
  scan(after: string, limit: number, state?: Task['state']): Promise<(TaskRecord | DamagedTask)[]>;

  /**
   * Creates a task from revision zero, or replaces exactly the given revision.
   * Rejects with `conflict` if the task or the page slot has changed since it
   * was read, with `key` if a different request uses the same key, and with
   * `object_exists` instead of replacing an object.
   */
  save(draft: TaskDraft, event: EventDraft, objects?: readonly Object[], page?: PageSlot): Promise<TaskRecord>;

  /** The events of a task in the order of its revisions. */
  events(id: string): Promise<Event[]>;
  /** Rejects with `not_found` if the task has no object with this name. */
  object(id: string, name: string): Promise<Uint8Array>;
  /** The first task with an object of this name. Rejects with `not_found` if there is none. */
  objectOwner(name: string): Promise<string>;
  objectOwners(name: string): Promise<string[]>;
  /** Undefined until a task has claimed the destination. */
  page(key: string): Promise<PageSlot | undefined>;

  /**
   * Runs `work` as the only scheduler of this store, or rejects with `lease`.
   * Everything that `work` starts belongs to the lease: if it is lost, the
   * signal given to `work` aborts and its later saves are refused. Other
   * callers can save at any time and are protected by the revisions.
   */
  withLease<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T>;

  close(): Promise<void>;
}

/** Who has confirmed which change. It names the definitions by their digest and holds no text of them. */
export interface ProposalRecord {
  /** As in the name of the branch. */
  reference: string;
  /** The registered name at that time, and its URL. */
  project: string;
  url: string;
  base: string;
  digest: string;
  reason: string;
  /** As the control process has established it. */
  by: Creator;
  /** In milliseconds since the Unix epoch. */
  at: number;
}

/** The link from a pull request to the people, which only Sacty has. */
export interface ProposalRecords {
  /**
   * Called before the first write to Git, so a record alone does not prove that
   * there is a pull request. For one reference and one person, identified by the
   * source and the id, the earliest record stays and later ones are ignored.
   */
  keep(record: ProposalRecord): Promise<void>;
  /** The earliest ones first. An unknown reference is left out. */
  find(references: readonly string[]): Promise<ProposalRecord[]>;
}

/** Also keeps what belongs to no task, and tells whether any task has changed. */
export interface OpenedStore extends Store {
  readonly registers: RegisterBook;
  readonly proposalRecords: ProposalRecords;
  /** How often tasks have been saved so far. The same number twice means that none has changed in between. */
  saves(): Promise<number>;
}

export type StoreOptions = (
  | { driver: 'sqlite'; directory: string }
  /** `dsn` is the resolved connection string, not a reference to it. */
  | { driver: 'postgres' | 'mysql'; dsn: string }
) & {
  /** Only opens what is there. Rejects with `absent`, and creates nothing, if there is no journal. */
  existing?: boolean;
};
