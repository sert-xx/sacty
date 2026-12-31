import { StoreError, type EventDraft, type TaskRecord } from '@sacty/contracts/store';
import type { Creator, Pinned } from '@sacty/contracts/task';

import type { NewTask, TaskStore } from '../src/tasks.js';

export const requester: Creator = { id: 'user-1', name: '依頼者', source: 'https://login.example' };
/** Another person with the same access. */
export const reviewer: Creator = { ...requester, id: 'user-3', name: '確認者' };

export function newTask(changes: Partial<NewTask> = {}): NewTask {
  return {
    id: 'task',
    created_by: requester,
    input: {
      project: 'stock',
      title: '在庫を表示する',
      request: '',
      criteria: ['在庫がなければ 0 を表示する'],
      mode: 'ask',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state: 'queued',
    stage: 'respond',
    base: 'c0ffee',
    excluded: 0,
    context_digest: 'd1',
    branch: 'main',
    demo: false,
    agent_names: { respond: 'lead', decide: 'lead' },
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...changes,
  };
}

export function pinnedSettings(timeout: number): Pinned {
  return {
    project: { path: '/synthetic', branch: 'main', checks: [], max_files: 0, max_lines: 0 },
    backend: { kind: 'docker', image: 'worker' },
    context: {},
    roles: {},
    timeout,
  };
}

export interface MemoryStore extends TaskStore {
  readonly records: Map<string, TaskRecord>;
  /** By "task/name". */
  readonly contents: Map<string, Uint8Array>;
  readonly events: EventDraft[];
}

/** Follows the contract of the store in one process, without a file. */
export function memoryStore(): MemoryStore {
  const records = new Map<string, TaskRecord>();
  const contents = new Map<string, Uint8Array>();
  const events: EventDraft[] = [];
  let clock = 1000;

  function found(record: TaskRecord | undefined): TaskRecord {
    if (record === undefined) throw new StoreError('not_found');
    return structuredClone(record);
  }

  const byKey = (key: string): TaskRecord | undefined =>
    [...records.values()].find((record) => record.key === key);

  return {
    records,
    contents,
    events,
    get: async (id) => found(records.get(id)),
    byKey: async (key) => found(byKey(key)),
    list: async (limit) =>
      [...records.values()]
        .sort((a, b) => b.updated - a.updated)
        .slice(0, limit)
        .map(found),
    async object(id, name) {
      const data = contents.get(`${id}/${name}`);
      if (data === undefined) throw new StoreError('not_found');
      return data;
    },
    async save(draft, event, objects = []) {
      const known = draft.revision === 0 ? byKey(draft.key) : undefined;
      if (known !== undefined) {
        if (known.input_hash !== draft.input_hash) throw new StoreError('key');
        return structuredClone(known);
      }
      const current = records.get(draft.id);
      if ((current?.revision ?? 0) !== draft.revision) throw new StoreError('conflict');
      if (objects.some(({ name }) => contents.has(`${draft.id}/${name}`))) {
        throw new StoreError('object_exists');
      }

      clock += 1;
      const record: TaskRecord = {
        ...structuredClone(draft),
        revision: draft.revision + 1,
        created: current?.created ?? clock,
        updated: clock,
      };
      records.set(draft.id, record);
      for (const { name, data } of objects) contents.set(`${draft.id}/${name}`, data);
      events.push(event);
      return structuredClone(record);
    },
  };
}
