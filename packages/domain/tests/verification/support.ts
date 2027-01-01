import { digest as digestOf } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { Candidate, Task } from '@sacty/contracts/task';

import { recordVerification } from '../../src/verification.js';

export function newTask(changes: Partial<Task> = {}): Task {
  return {
    id: 'task',
    revision: 0,
    created: 1,
    updated: 1,
    input: {
      project: 'stock',
      title: '在庫を表示する',
      request: '',
      criteria: ['在庫がなければ 0 を表示する'],
      mode: 'quick',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state: 'queued',
    stage: 'verify',
    base: 'b0',
    excluded: 0,
    pin_digest: 'pin',
    context_digest: 'c0',
    branch: 'main',
    demo: false,
    agent_names: { decide: 'lead' },
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...changes,
  };
}

export function candidate(digest: string, changes: Partial<Candidate> = {}): Candidate {
  return { id: `id-${digest}`, digest, paths: [], added: 1, deleted: 1, summary: '下限を直した', ...changes };
}

export function check(name: string, changes: Partial<Check> = {}): Check {
  return { command: ['run', name], exit: 0, output: '', truncated: false, duration_ms: 1, ...changes };
}

export function failure(name: string, output = `${name} failed`, changes: Partial<Check> = {}): Check {
  return check(name, { exit: 1, output, ...changes });
}

/** A successful command that lists the test files it ran. */
export function listed(name: string, ...files: string[]): Check {
  return check(name, { test_selection: { count: files.length, files } });
}

/** Stores a verification of one version, as the controller does. A new task gives it revision 1. */
export function verify(task: Task, digest: string, checks: Check[], order?: number[]): Task {
  const current = task.candidate?.digest === digest ? task.candidate : candidate(digest);
  const { verification, notes } = recordVerification(
    {
      ...task,
      candidate: current,
      active: {
        spec: { id: `run-${task.revision + 1}`, image: 'worker', stage: 'verify', ttl_seconds: 60 },
        digest,
        started: 0,
        deadline: 0,
        created: true,
        confirmed: true,
        dispatched: true,
      },
    },
    checks,
    order,
  );
  const passed = verification.failed === undefined;
  return {
    ...task,
    revision: verification.revision,
    candidate: current,
    checks,
    check_notes: notes,
    checked: passed ? digest : undefined,
    check_seal: passed ? digestOf(checks) : undefined,
    verifications: [...(task.verifications ?? []), verification],
  };
}
