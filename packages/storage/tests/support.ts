import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { ProposalRecord, TaskDraft } from '@sacty/contracts/store';
import type { Attempt, Task } from '@sacty/contracts/task';

export function temporaryDirectory(t: TestContext): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'sacty-storage-')));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

/** A directory that a journal accepts. */
export function privateDirectory(t: TestContext): string {
  const path = join(temporaryDirectory(t), 'state');
  mkdirSync(path, { mode: 0o700 });
  return path;
}

export function sampleTask(changes: Partial<Task> = {}): Task {
  return {
    id: 'task',
    revision: 0,
    created: 0,
    updated: 0,
    input: {
      project: 'stock',
      title: '在庫を表示する',
      request: '',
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
    agent_names: {},
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...changes,
  };
}

export function sampleAttempt(id: string): Attempt {
  return {
    spec: { id, image: 'image', stage: 'respond', ttl_seconds: 60 },
    digest: 'd1',
    started: 1,
    deadline: 2,
    created: true,
    confirmed: true,
    dispatched: true,
  };
}

export function sampleProposal(reference: string, person: string, at: number): ProposalRecord {
  return {
    reference,
    project: 'stock',
    url: 'https://github.com/example/stock-context.git',
    base: 'c'.repeat(64),
    digest: 'd'.repeat(64),
    reason: '表示名を直す🌱',
    by: { id: person, name: `利用者🌸\0${person}`, source: 'oidc' },
    at,
  };
}

export function sampleDraft(id: string, changes: Partial<TaskDraft> = {}): TaskDraft {
  const body = sampleTask({ id });
  return { id, key: `key-${id}`, input_hash: 'hash', state: 'queued', revision: 0, body, ...changes };
}
