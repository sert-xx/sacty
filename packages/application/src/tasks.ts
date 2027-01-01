import { digest, sha256 } from '@sacty/contracts/digest';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import {
  DamagedTaskError,
  isStoreError,
  type EventDraft,
  type Object as StoredObject,
  type PageSlot,
  type Store,
  type TaskRecord,
  type TaskDraft,
  StoreError,
} from '@sacty/contracts/store';
import type { Creator, DamagedTask, Pinned, Task } from '@sacty/contracts/task';
import { amendmentRevision, applyAmendments } from '@sacty/domain/policy';
import { anchor, auditKey, deliveryOf, edition, reviewable } from '@sacty/domain/audit/delivery';
import { canBind } from '@sacty/domain/task/development';

import { ApplicationError } from './errors.js';
import { pinName, type Evidence, type EvidenceName } from './evidence.js';
import { identified } from './person.js';

/**
 * A task as it was read. The task is frozen. Change a `structuredClone` of it
 * and save both, so that the original still tells what the change was based on.
 */
export interface StoredTask {
  readonly task: Task;
  readonly key: string;
  readonly input_hash: string;
}

/** A task before its first save. The store determines the revision and the times. */
export type NewTask = Omit<Task, 'revision' | 'created' | 'updated' | 'created_by' | 'acts'> & {
  created_by: Creator;
};

/** Everything that becomes visible together with the new state of a task. */
export interface Change {
  event: EventDraft;
  /**
   * Whose operation this is, from the authenticated connection. Absent for what
   * the scheduler does on its own. The creator of a new task is in the task.
   */
  by?: Creator;
  objects?: readonly StoredObject[];
  page?: PageSlot;
  /** Only for the explicit confirmation of an idle Git consultation. */
  binding?: true;
}

/** Reads and writes whole tasks. Use the store directly for everything else. */
export interface Tasks {
  /** Rejects with a DamagedTaskError if the content of this task cannot be restored. */
  get(id: string): Promise<StoredTask>;
  /** Undefined if nobody has made this request. */
  find(key: string): Promise<StoredTask | undefined>;
  /** The most recently updated tasks first. A damaged one is named instead of left out. */
  list(limit: number): Promise<(Task | DamagedTask)[]>;

  /**
   * Returns the existing task, with another ID and its original creator, if the
   * same request has already been stored.
   */
  create(request: Pick<StoredTask, 'key' | 'input_hash'>, task: NewTask, change: Change): Promise<StoredTask>;
  /** Rejects with a StoreError `conflict` if the task has changed since it was read. */
  save(stored: StoredTask, next: Task, change: Change): Promise<StoredTask>;

  /**
   * Reads evidence with the digest that the task keeps for it. Rejects with
   * `snapshot` if the object or the digest is missing, or if they differ.
   */
  read<Name extends EvidenceName>(
    task: Task,
    name: Name,
    expected: string | undefined,
  ): Promise<Evidence[Name]>;
  /** Like `read`, if the task already has the content. */
  confirm(task: Task, name: string, expected: string | undefined): Promise<void>;
  /** The settings that currently apply to the task. */
  pinned(task: Task): Promise<Pinned>;
}

export type TaskStore = Pick<Store, 'get' | 'byKey' | 'list' | 'save' | 'object'>;

/** Everyone chooses their own keys, so the same key from two people is two requests. */
export function manualKey({ source, id }: Creator, key: string): string {
  return `manual/${digest([source, id])}/${key}`;
}

/**
 * An issue has one task, whoever hands it in. The one that takes the place of a
 * canceled task is found by the ID of that task, so there is only one as well.
 */
export function issueKey(repository: string, issue: number, canceled?: string): string {
  const key = `github/${repository.toLowerCase()}/${issue}`;
  return canceled === undefined ? key : `${key}/after/${canceled}`;
}

export function openTasks(store: TaskStore & Pick<Store, 'registers'>, internal = false): Tasks {
  function exposed(row: TaskRecord): StoredTask {
    const loaded = restore(row);
    if (loaded.task.audit_of && !internal) throw new StoreError('not_found');
    return loaded;
  }
  async function load(task: Task, name: string, expected: string | undefined): Promise<Uint8Array> {
    let data: Uint8Array;
    try {
      data = await store.object(task.id, sourceName(task, name));
    } catch (error) {
      // A failed connection says nothing about the evidence.
      if (!isStoreError(error, 'not_found') && !isStoreError(error, 'damaged')) throw error;
      throw new ApplicationError('snapshot', undefined, { cause: error });
    }
    if (expected === undefined || sha256(data) !== expected) throw new ApplicationError('snapshot');
    return data;
  }

  async function read<Name extends EvidenceName>(
    task: Task,
    name: Name,
    expected: string | undefined,
  ): Promise<Evidence[Name]> {
    const text = new TextDecoder().decode(await load(task, name, expected));
    // The digest proves that `evidence` encoded this value under this name.
    return parseJson(text) as Evidence[Name];
  }

  return {
    async get(id) {
      return exposed(await store.get(id));
    },

    async find(key) {
      try {
        return exposed(await store.byKey(key));
      } catch (error) {
        if (isStoreError(error, 'not_found')) return undefined;
        throw error;
      }
    },

    async list(limit) {
      return (await store.list(limit)).map(readEntry);
    },

    async create({ key, input_hash }, task, { event, objects, page }) {
      if (!task.created_by?.id || !task.created_by.source) {
        throw new ApplicationError('invalid', '依頼者を確認できません。認証の状態を確認してください');
      }
      const { id, state } = task;
      const body: Task = { ...task, revision: 0, created: 0, updated: 0 };
      const draft: TaskDraft = { id, key, input_hash, state, revision: 0, body };
      if (store.registers?.pending) attachDelivery(undefined, draft);
      return restore(await store.save(draft, event, objects, page));
    },

    async save({ task, key, input_hash }, next, { event, by, objects, page, binding }) {
      const bindingAllowed = binding && by && event.kind === 'work_prepared' && canBind(task, next);
      if (
        (binding && !bindingAllowed) ||
        identity(next, !!bindingAllowed) !== identity(task, !!bindingAllowed)
      ) {
        throw new TypeError(
          '保存済みのタスクの識別子、版、依頼者、操作した人、対象、差分の承認方法は変更できません',
        );
      }
      if (!keepsRecords(task, next)) {
        throw new TypeError('保存済みの試行の記録の変更と、記録のないタスクへの後付けはできません');
      }
      const { id, state, revision } = next;
      const body: Task = { ...next };
      if (by !== undefined) body.acts = [...(task.acts ?? []), { revision: revision + 1, by: identified(by) }];
      const draft: TaskDraft = { id, key, input_hash, state, revision, body };
      if (store.registers?.pending) attachDelivery(task, draft);
      const evidence = objects?.map((item) => ({ ...item, name: sourceName(next, item.name) }));
      return restore(await store.save(draft, event, evidence, page));
    },

    read,

    async confirm(task, name, expected) {
      await load(task, name, expected);
    },

    pinned: (task) => read(task, pinName(task), task.pin_digest),
  };
}

/** Persist only the receipt and a queue marker. Inspection and AI never run on the delivery path. */
function attachDelivery(before: Task | undefined, draft: TaskDraft): void {
  const { body: next, revision, id } = draft;
  if (next.audit_of) return;
  if (before?.release_basis) next.release_basis = before.release_basis;
  const repair = next.repair_pull;
  if (repair?.confirmed && !before?.repair_pull?.confirmed && repair.writable)
    next.release_basis = { digest: repair.confirmed.digest, revision: revision + 1 };
  const approved = next.state === 'approved' && before?.state !== 'approved' && before?.state !== 'publishing';
  const published = next.state === 'published' && before?.state !== 'published';
  if (next.candidate && (approved || published)) {
    const basis = published && next.pr_first !== true ? before?.release_basis : undefined;
    next.release_basis = {
      digest: basis?.digest ?? next.candidate.digest,
      revision: basis?.revision ?? revision + 1,
      head: next.pr_head,
    };
  }
  if (before?.delivery) next.delivery = before.delivery;
  // Resuming local work cannot deliver another change to an already merged pull request.
  if (next.foreign_merge && next.foreign_merge === before?.foreign_merge) return;
  if (!reviewable(next) || (before && reviewable(before) && edition(before) === edition(next))) return;
  const delivery = deliveryOf(next, revision + 1, before?.delivery?.revision);
  next.delivery = delivery;
  draft.deferred = {
    kind: 'audit',
    id: auditKey(id, delivery.revision),
    revision: 0,
    body: { task: id, delivery, anchor: anchor(next) },
    notice: 'enqueue',
  };
}

/** One entry among others. A damaged task is named instead of left out. */
export function readEntry(record: TaskRecord | DamagedTask): Task | DamagedTask {
  if ('damaged' in record) return record;
  try {
    return restore(record).task;
  } catch (error) {
    if (error instanceof DamagedTaskError) return error.task;
    throw error;
  }
}

/** What a later change can never alter, whoever makes it. Only `save` adds an operation to the others. */
function identity(task: Task, binding = false): string {
  const { id, revision, created_by, issue_author, acts, definition, input, pr_first } = task;
  const { issue, project, target } = input;
  const origin = {
    id,
    revision,
    created_by,
    issue_author,
    acts,
    project,
    issue,
    audit_of: task.audit_of,
    requested_paths: task.requested_paths,
    member: task.member,
    members: task.bundle?.members,
    combinations: task.bundle?.combinations,
  };
  if (binding) {
    const { title, request, from, criteria, mode, lenses } = input;
    return canonicalJson({
      ...origin,
      title,
      request,
      from,
      criteria,
      mode,
      lenses,
      issue_url: task.issue_url,
      outputs: task.outputs,
    });
  }
  return canonicalJson({ ...origin, definition, target, pr_first, development: task.development });
}

/** An earlier base and the manifest fetched by its runtime are immutable, including after a refresh. */
function sourceName(task: Task, name: string): string {
  const revision =
    name === 'base'
      ? task.development?.base_revision
      : name === 'manifest'
        ? task.development?.revision
        : undefined;
  return revision ? `${name}/${revision}` : name;
}

/**
 * A stored amount is final. A task that was accepted without records stays
 * without them, because a list that begins later would look complete.
 */
function keepsRecords({ attempts: before }: Task, { attempts: after }: Task): boolean {
  if (before === undefined || after === undefined) return before === after;
  return canonicalJson(after.slice(0, before.length)) === canonicalJson(before);
}

function restore(record: TaskRecord): StoredTask {
  const { id, key, input_hash, state, revision, body, created, updated } = record;
  const task: Task = { ...body, id, state, revision, created, updated };
  if (!describes(id, body) || !validAmendments(task)) throw new DamagedTaskError(record);
  return freeze({ task, key, input_hash });
}

/** A replaced body can still be valid JSON. This checks only what every reader relies on. */
function describes(id: string, { id: own, agent_names, input, stage }: Partial<Task>): boolean {
  return (
    own === id &&
    typeof stage === 'string' &&
    typeof agent_names === 'object' &&
    typeof input?.title === 'string' &&
    typeof input.project === 'string' &&
    Array.isArray(input.lenses)
  );
}

/** Every later step relies on the criteria, so a history that does not lead to them is never used. */
function validAmendments({ amendments = [], agent_names, revision, brief, input }: Task): boolean {
  if (amendments.length === 0) return true;
  if (!agent_names.decide || amendmentRevision(amendments) > revision) return false;
  try {
    applyAmendments(amendments, brief?.criteria ?? input.criteria ?? []);
    return true;
  } catch {
    return false;
  }
}

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
