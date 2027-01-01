import { promisify } from 'node:util';
import { constants, gunzip, gzip } from 'node:zlib';

import { digest } from '@sacty/contracts/digest';
import {
  DamagedTaskError,
  isStoreError,
  StoreError,
  type Event,
  type EventDraft,
  type Object as StoredObject,
  type NewRecord,
  type OpenedStore,
  type PageSlot,
  type ProposalRecord,
  type ProposalRecords,
  type Revision,
  type RegisterBook,
  type Registers,
  type RegisterWrite,
  type TaskDraft,
  type TaskRecord,
  type Workset,
} from '@sacty/contracts/store';
import type { DamagedTask, PageLedger, Task, TaskPosition } from '@sacty/contracts/task';

import { bytes, DuplicateError, integer, run, text, type Database, type Row, type Script } from './sql.js';

const maxObjectBytes = 96 * 1024 * 1024;
/** Each repetition means that somebody else has just confirmed the same change. */
const maxProposalAttempts = 10;

const compress = promisify(gzip);
const expand = promisify(gunzip);

const selectTasks = 'SELECT id,request_key,input_hash,state,rev,body,created,updated FROM tasks';

/** A validated `save`, with everything prepared that does not need the database. */
interface Change {
  readonly draft: TaskDraft;
  readonly body: string;
  readonly event: EventDraft;
  readonly objects: readonly StoredObject[];
  readonly page: PageSlot | undefined;
  readonly now: number;
}

/** A row that writers replace only if nobody else has done so since they read it. */
interface Slot<T> {
  readonly key: string;
  readonly revision: number;
  readonly body: T;
}

/** The people behind one change of a project definition. */
interface ProposalLedger {
  readonly proposal_records: ProposalRecord[];
}

export class SqlStore implements OpenedStore {
  readonly shared: boolean;
  readonly proposalRecords: ProposalRecords;
  readonly registers: RegisterBook;
  readonly #db: Database;

  constructor(db: Database) {
    this.shared = db.shared;
    this.#db = db;
    this.registers = {
      pending: (limit, after) => db.read(pending(limit, after)),
      read: async <K extends keyof Registers>(kind: K, id: string) => {
        const data = await db.read(findSlot<RegisterBody>(registerKey(kind, id)));
        if (!data) return;
        if (
          data.body.kind !== kind ||
          data.body.id !== id ||
          !data.body.value ||
          typeof data.body.value !== 'object'
        )
          throw new StoreError('damaged');
        return { revision: data.revision, body: data.body.value as Registers[K] };
      },
      commit: (writes) => db.transaction(writeRegisters(writes)),
    };
    this.proposalRecords = {
      keep: (record) => this.#keepProposal(record),
      find: (references) => db.read(listProposals(references)),
    };
  }

  async get(id: string): Promise<TaskRecord> {
    return found(await this.#db.read(findTask('id', id)));
  }

  async byKey(key: string): Promise<TaskRecord> {
    return found(await this.#db.read(findTask('request_key', key)));
  }

  list(limit: number): Promise<(TaskRecord | DamagedTask)[]> {
    return this.#db.read(listTasks(limit));
  }

  revisions(limit: number, includeMembers = false): Promise<Revision[]> {
    return this.#db.read(listRevisions(limit, includeMembers));
  }

  positions(limit: number, after?: TaskPosition): Promise<TaskPosition[]> {
    return this.#db.read(listPositions(limit, after));
  }

  scan(after: string, limit: number, state?: Task['state']): Promise<(TaskRecord | DamagedTask)[]> {
    return this.#db.read(scanTasks(after, limit, state));
  }

  saves(): Promise<number> {
    return this.#db.read(countSaves());
  }

  workset(limit: number, except: readonly string[] = []): Promise<Workset> {
    return this.#db.read(selectWorkset(limit, except));
  }

  async createFamily(root: NewRecord, members: readonly NewRecord[]): Promise<TaskRecord> {
    const { draft } = root;
    const expected = draft.body.bundle?.members;
    if (
      !expected ||
      !members.length ||
      expected.length !== members.length ||
      draft.body.member ||
      members.some(
        ({ draft: d }, i) =>
          d.body.member?.parent !== draft.id ||
          d.id !== expected[i]?.id ||
          d.key !== 'member/' + draft.id + '/' + d.id ||
          d.body.bundle,
      )
    )
      throw new StoreError('conflict');
    const now = Date.now();
    const changes: Change[] = [];
    for (const { draft: entry, event, objects = [] } of [root, ...members]) {
      validate(entry, event, undefined);
      if (entry.revision !== 0) throw new StoreError('conflict');
      const packed: StoredObject[] = [];
      for (const { name, data } of objects) packed.push({ name, data: await pack(data) });
      changes.push({
        draft: entry,
        body: JSON.stringify(entry.body),
        objects: packed,
        event,
        now,
        page: undefined,
      });
    }
    try {
      return await this.#db.transaction(createFamily(changes, draft));
    } catch (error) {
      if (!(error instanceof DuplicateError)) throw error;
      const winner = await this.#db.read(findTask('request_key', draft.key));
      if (!winner) throw new StoreError('conflict');
      return sameRequest(winner, draft);
    }
  }

  async save(
    draft: TaskDraft,
    event: EventDraft,
    objects: readonly StoredObject[] = [],
    page?: PageSlot,
  ): Promise<TaskRecord> {
    validate(draft, event, page);
    // Serialize first. The caller may change its task while the objects are compressed.
    const body = JSON.stringify(draft.body);
    const packed: StoredObject[] = [];
    for (const { name, data } of objects) packed.push({ name, data: await pack(data) });
    const change: Change = { draft, body, event, objects: packed, page, now: Date.now() };
    try {
      return await this.#db.transaction(write(change));
    } catch (error) {
      if (!(error instanceof DuplicateError)) throw error;
      // Another process has created the task since the script looked for it.
      const winner = await this.#db.read(findTask('request_key', draft.key));
      if (winner === undefined) throw new StoreError('conflict');
      return sameRequest(winner, draft);
    }
  }

  events(id: string): Promise<Event[]> {
    return this.#db.read(listEvents(id));
  }

  async object(id: string, name: string): Promise<Uint8Array> {
    const data = found(await this.#db.read(findObject(id, name)));
    try {
      return await expand(data, { maxOutputLength: maxObjectBytes });
    } catch {
      throw new StoreError('damaged');
    }
  }

  async objectOwner(name: string): Promise<string> {
    return found((await this.#db.read(listOwners(name, 1)))[0]);
  }

  objectOwners(name: string): Promise<string[]> {
    return this.#db.read(listOwners(name));
  }

  page(key: string): Promise<PageSlot | undefined> {
    return this.#db.read(findSlot<PageLedger>(key));
  }

  withLease<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return this.#db.withLease(signal, work);
  }

  close(): Promise<void> {
    return this.#db.close();
  }

  async #keepProposal(record: ProposalRecord): Promise<void> {
    const { at, by, reference } = record;
    if (!reference || !by.id || !by.source || !isCount(at)) {
      throw new TypeError('設定変更の記録の識別子、操作した人、時刻のいずれかが不正です');
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#db.transaction(addProposal(record));
      } catch (error) {
        if (!isStoreError(error, 'conflict') || attempt === maxProposalAttempts) throw error;
      }
    }
  }
}

function found<T>(value: T | undefined): T {
  if (value === undefined) throw new StoreError('not_found');
  return value;
}

function validate(draft: TaskDraft, event: EventDraft, page: PageSlot | undefined): void {
  const { id, key, input_hash, state, revision } = draft;
  if (!id || !key || !input_hash || !state || !event.kind || !isCount(revision)) {
    throw new TypeError('保存するタスクの識別子、状態、版、出来事のいずれかが不正です');
  }
  if (page !== undefined && (!/^[0-9a-f]{64}$/.test(page.key) || !isCount(page.revision))) {
    throw new TypeError('公開先の識別子または版が不正です');
  }
}

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Not a parameter, because the drivers disagree on the type of a number after LIMIT. */
function limited(limit: number): string {
  if (!isCount(limit)) throw new TypeError('件数の上限が不正です');
  return `LIMIT ${limit}`;
}

async function pack(data: Uint8Array): Promise<Uint8Array> {
  if (data.byteLength > maxObjectBytes) throw new StoreError('too_large');
  return compress(data, { level: constants.Z_BEST_SPEED });
}

/** Only this module writes these columns, and the types of its arguments determine their contents. */
function parse<T extends Task | PageLedger | ProposalLedger | RegisterBody>(json: string): T {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new StoreError('damaged');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new StoreError('damaged');
  return value as T;
}

/** Damage outside of the body can concern the whole database, so it is not blamed on one task. */
function readTask(row: Row): TaskRecord {
  const columns = {
    id: text(row, 'id'),
    key: text(row, 'request_key'),
    input_hash: text(row, 'input_hash'),
    state: text(row, 'state') as TaskRecord['state'],
    revision: integer(row, 'rev'),
    created: integer(row, 'created'),
    updated: integer(row, 'updated'),
  };
  try {
    return { ...columns, body: parse<Task>(text(row, 'body')) };
  } catch (error) {
    throw isStoreError(error, 'damaged') ? new DamagedTaskError(columns) : error;
  }
}

function readEntry(row: Row): TaskRecord | DamagedTask {
  try {
    return readTask(row);
  } catch (error) {
    if (error instanceof DamagedTaskError) return error.task;
    throw error;
  }
}

function* findTask(column: 'id' | 'request_key', value: string): Script<TaskRecord | undefined> {
  const { rows } = yield* run(`${selectTasks} WHERE ${column}=?`, value);
  return rows.length === 0 ? undefined : readTask(rows[0]);
}

function* listTasks(limit: number): Script<(TaskRecord | DamagedTask)[]> {
  const { rows } = yield* run(
    `${selectTasks} WHERE request_key NOT LIKE 'member/%' ORDER BY updated DESC,id DESC ${limited(limit)}`,
  );
  return rows.map(readEntry);
}

function* listRevisions(limit: number, includeMembers: boolean): Script<Revision[]> {
  const roots = includeMembers ? '' : " WHERE request_key NOT LIKE 'member/%'";
  const { rows } = yield* run(
    `SELECT id,rev FROM tasks${roots} ORDER BY updated DESC,id DESC ${limited(limit)}`,
  );
  return rows.map((row) => ({ id: text(row, 'id'), revision: integer(row, 'rev') }));
}

// The first comparison alone limits the range of the index, which not every database
// would derive from the others. An offset would skip tasks once another one has moved.
function* listPositions(limit: number, after: TaskPosition | undefined): Script<TaskPosition[]> {
  const rest = after === undefined ? '' : ' AND updated<=? AND (updated<? OR id<?)';
  const { rows } = yield* run(
    `SELECT id,updated FROM tasks WHERE request_key NOT LIKE 'member/%'${rest} ORDER BY updated DESC,id DESC ${limited(limit)}`,
    ...(after === undefined ? [] : [after.updated, after.updated, after.id]),
  );
  return rows.map((row) => ({ updated: integer(row, 'updated'), id: text(row, 'id') }));
}

// By ID, because a save changes the order of the times while somebody goes through it.
function* scanTasks(
  after: string,
  limit: number,
  state: Task['state'] | undefined,
): Script<(TaskRecord | DamagedTask)[]> {
  const only = state === undefined ? '' : ' AND state=?';
  const { rows } = yield* run(
    `${selectTasks} WHERE id>?${only} ORDER BY id ${limited(limit)}`,
    ...[after, ...(state === undefined ? [] : [state])],
  );
  return rows.map(readEntry);
}

/** Every save adds one to a revision, a new task included, and nothing removes a task. */
function* countSaves(): Script<number> {
  const { rows } = yield* run('SELECT COALESCE(SUM(rev),0) AS saves FROM tasks');
  return integer(rows[0], 'saves');
}

// One statement is one snapshot, so a task that is being started cannot be
// missed or counted twice. The bodies are not read at every poll.
function* selectWorkset(limit: number, except: readonly string[]): Script<Workset> {
  const others = except.length === 0 ? '' : ` AND id NOT IN (${except.map(() => '?').join(',')})`;
  const { rows } = yield* run(
    `SELECT id,state,attempts FROM tasks WHERE state IN ('running','stopping','cleaning')${others}
     UNION ALL
     SELECT id,state,0 FROM (
       SELECT id,state FROM tasks WHERE state='queued'${others} ORDER BY updated,id ${limited(limit)}) AS waiting`,
    ...[...except, ...except],
  );
  const workset: Workset = { active: [], queued: [], used: 0 };
  for (const row of rows) {
    workset.used += integer(row, 'attempts');
    (text(row, 'state') === 'queued' ? workset.queued : workset.active).push(text(row, 'id'));
  }
  return workset;
}

function* listEvents(id: string): Script<Event[]> {
  const { rows } = yield* run('SELECT rev,at,kind,detail FROM events WHERE task=? ORDER BY rev', id);
  return rows.map((row) => ({
    revision: integer(row, 'rev'),
    at: integer(row, 'at'),
    kind: text(row, 'kind'),
    detail: text(row, 'detail'),
  }));
}

function* findObject(id: string, name: string): Script<Uint8Array | undefined> {
  const { rows } = yield* run('SELECT data FROM objects WHERE task=? AND name=?', id, name);
  return rows.length === 0 ? undefined : bytes(rows[0], 'data');
}

function* listOwners(name: string, limit?: number): Script<string[]> {
  const end = limit === undefined ? '' : ` ${limited(limit)}`;
  const { rows } = yield* run(`SELECT task FROM objects WHERE name=? ORDER BY task${end}`, name);
  return rows.map((row) => text(row, 'task'));
}

interface RegisterBody {
  kind: keyof Registers;
  id: string;
  value: Registers[keyof Registers];
}
function registerKey(kind: keyof Registers, id: string): string {
  if (!id) throw new TypeError('管理記録には識別子が必要です');
  return digest({ kind: 'control', type: kind, id });
}
/** All other slots are hex digests. This sparse range makes a sweep independent of task history. */
function* pending(limit: number, after = 'q'): Script<{ cursor: string; id: string }[]> {
  if (!/^q(?:[0-9a-f]{63})?$/.test(after)) throw new TypeError('監査待ちの読み取り位置が不正です');
  const { rows } = yield* run(
    `SELECT slot_key,body FROM page_slots WHERE slot_key>? AND slot_key<'r' ORDER BY slot_key ${limited(limit)}`,
    after,
  );
  return rows.map((row) => ({ cursor: text(row, 'slot_key'), id: text(row, 'body') }));
}

function* writeRegisters(writes: RegisterWrite[]): Script<void> {
  for (const write of writes) {
    const { kind, id, body, revision } = write;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new TypeError('管理記録の版が不正です');
    const key = registerKey(kind, id);
    yield* writeSlot({ key, revision, body: { kind, id, value: body } });
    if (write.kind === 'audit' && write.notice) {
      const cursor = 'q' + key.slice(1);
      if (write.notice === 'enqueue') {
        yield* orReject('conflict', run('INSERT INTO page_slots(slot_key,rev,body) VALUES(?,1,?)', cursor, id));
      } else {
        const { changes } = yield* run('DELETE FROM page_slots WHERE slot_key=? AND body=?', cursor, id);
        if (changes !== 1) throw new StoreError('conflict');
      }
    }
  }
}

function* findSlot<T extends PageLedger | ProposalLedger | RegisterBody>(
  key: string,
): Script<Slot<T> | undefined> {
  const { rows } = yield* run('SELECT rev,body FROM page_slots WHERE slot_key=?', key);
  if (rows.length === 0) return undefined;
  return { key, revision: integer(rows[0], 'rev'), body: parse<T>(text(rows[0], 'body')) };
}

/**
 * The people of a change belong to no task, like the state of a page, and need the
 * same protection from concurrent writers. So they share its table. The kind keeps
 * the keys apart, and a version that does not know these rows never reads them.
 */
function proposalKey(reference: string): string {
  return digest({ kind: 'project-proposal', reference });
}

function recordsOf({ proposal_records: records }: ProposalLedger): ProposalRecord[] {
  if (!Array.isArray(records)) throw new StoreError('damaged');
  return records;
}

function* listProposals(references: readonly string[]): Script<ProposalRecord[]> {
  const keys = [...new Set(references)].map(proposalKey);
  if (keys.length === 0) return [];
  const { rows } = yield* run(
    `SELECT body FROM page_slots WHERE slot_key IN (${keys.map(() => '?').join(',')})`,
    ...keys,
  );
  const records = rows.flatMap((row) => recordsOf(parse<ProposalLedger>(text(row, 'body'))));
  return records.sort((a, b) => a.at - b.at);
}

function* addProposal(record: ProposalRecord): Script<void> {
  const key = proposalKey(record.reference);
  const slot = yield* findSlot<ProposalLedger>(key);
  const kept = slot === undefined ? [] : recordsOf(slot.body);
  const { id, source } = record.by;
  if (kept.some(({ by }) => by.id === id && by.source === source)) return;
  yield* writeSlot({ key, revision: slot?.revision ?? 0, body: { proposal_records: [...kept, record] } });
}

/** A repeated request gets the task that it has already created, in its current state. */
function sameRequest(existing: TaskRecord, draft: TaskDraft): TaskRecord {
  if (existing.input_hash !== draft.input_hash) throw new StoreError('key');
  return existing;
}

function* createFamily(changes: Change[], draft: TaskDraft): Script<TaskRecord> {
  const old = yield* findTask('request_key', draft.key);
  if (old) return sameRequest(old, draft);
  let root: TaskRecord | undefined;
  for (const change of changes) {
    const written = yield* write(change);
    if (written.id !== change.draft.id || written.revision !== 1) throw new StoreError('conflict');
    root ??= written;
  }
  if (!root) throw new StoreError('conflict');
  return root;
}

function* write({ draft, body, event, objects, page, now }: Change): Script<TaskRecord> {
  const { id, key, input_hash, state } = draft;
  const attempts = 1 + (draft.body.peers?.length ?? 0);
  const revision = draft.revision + 1;
  let created = now;
  if (draft.revision === 0) {
    const existing = yield* findTask('request_key', key);
    if (existing !== undefined) return sameRequest(existing, draft);
    yield* run(
      `INSERT INTO tasks(id,request_key,input_hash,state,rev,attempts,body,created,updated)
       VALUES(?,?,?,?,1,?,?,?,?)`,
      ...[id, key, input_hash, state, attempts, body, now, now],
    );
  } else {
    const { changes } = yield* run(
      `UPDATE tasks SET state=?,rev=rev+1,attempts=?,body=?,updated=?
       WHERE id=? AND rev=? AND request_key=? AND input_hash=?`,
      ...[state, attempts, body, now, id, draft.revision, key, input_hash],
    );
    if (changes !== 1) throw new StoreError('conflict');
    const { rows } = yield* run('SELECT created FROM tasks WHERE id=?', id);
    created = integer(rows[0], 'created');
  }
  if (page !== undefined) yield* writeSlot(page);
  if (draft.deferred) yield* writeRegisters([draft.deferred]);
  // PostgreSQL cannot store NUL in text. The detail is for people, unlike the JSON, which escapes it.
  const detail = event.detail.replaceAll('\0', '\uFFFD');
  yield* run(
    'INSERT INTO events(task,rev,at,kind,detail) VALUES(?,?,?,?,?)',
    ...[id, revision, now, event.kind, detail],
  );
  for (const { name, data } of objects) {
    yield* orReject('object_exists', run('INSERT INTO objects(task,name,data) VALUES(?,?,?)', id, name, data));
  }
  return { id, key, input_hash, state, revision, body: parse<Task>(body), created, updated: now };
}

function* writeSlot({ key, revision, body }: Slot<PageLedger | ProposalLedger | RegisterBody>): Script<void> {
  const json = JSON.stringify(body);
  if (revision === 0) {
    yield* orReject('conflict', run('INSERT INTO page_slots(slot_key,rev,body) VALUES(?,1,?)', key, json));
    return;
  }
  const { changes } = yield* run(
    'UPDATE page_slots SET rev=rev+1,body=? WHERE slot_key=? AND rev=?',
    ...[json, key, revision],
  );
  if (changes !== 1) throw new StoreError('conflict');
}

function* orReject<T>(code: 'conflict' | 'object_exists', script: Script<T>): Script<T> {
  try {
    return yield* script;
  } catch (error) {
    throw error instanceof DuplicateError ? new StoreError(code) : error;
  }
}
