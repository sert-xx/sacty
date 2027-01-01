import assert from 'node:assert/strict';

import type { Service } from '@sacty/application/service';
import type { Creator, Detail, Task } from '@sacty/contracts/task';

import { runExtra } from '../../src/extra.js';

export const id = 'a'.repeat(32);
export const creator: Creator = { id: 'local', name: 'ローカル利用者', source: 'local' };

export function task(parts: Partial<Task> = {}): Task {
  return {
    id,
    revision: 5,
    created: 0,
    updated: 0,
    input: {
      project: 'app',
      title: '出庫',
      request: '在庫を直す',
      mode: 'auto',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state: 'delivered',
    stage: 'respond',
    base: 'b'.repeat(40),
    excluded: 0,
    context_digest: 'c'.repeat(64),
    branch: 'main',
    demo: false,
    agent_names: { decide: 'lead' },
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...parts,
  };
}

export function detail(parts: Partial<Detail> = {}): Detail {
  return { task: task(), history: [], actions: [], decision: { verdict: 'pending' }, ...parts };
}

export interface Call {
  output: string;
  /** How often the standard input was read. */
  reads: number;
}

interface Settings {
  json?: boolean;
  input?: string;
}

/** Every other call of the service fails. */
export function only(methods: Partial<Service>): Service {
  return { ...unexpected, ...methods };
}

export async function run(
  methods: Partial<Service>,
  [cmd = '', ...args]: readonly string[],
  { json = false, input = '' }: Settings = {},
): Promise<Call> {
  const call: Call = { output: '', reads: 0 };
  const known = await runExtra(cmd, args, {
    service: only(methods),
    creator,
    json,
    signal: new AbortController().signal,
    write: (text) => {
      call.output += text;
    },
    read: () => {
      call.reads++;
      return Promise.resolve(input);
    },
  });
  assert.equal(known, true);
  return call;
}

/** What a request contains once it has been encoded. Fields set to undefined are absent. */
export function wire(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

const refuse = (): Promise<never> => Promise.reject(new Error('unexpected call of the service'));

const unexpected: Service = {
  create: refuse,
  learn: refuse,
  develop: refuse,
  diagnoseRepository: refuse,
  inbox: refuse,
  poll: refuse,
  subscribe: refuse,
  previewSubscription: refuse,
  changeRule: refuse,
  retryIssue: refuse,
  importTicket: refuse,
  confirmReport: refuse,
  audit: refuse,
  assess: refuse,
  operations: refuse,
  startOperation: refuse,
  decideOperation: refuse,
  reassign: refuse,
  startBundle: refuse,
  approveBundle: refuse,
  retryCombination: refuse,
  reviewPull: refuse,
  refreshReview: refuse,
  postReview: refuse,
  reconcileReview: refuse,
  repairPull: refuse,
  stopReviewPost: refuse,
  collectRepair: refuse,
  appendRepair: refuse,
  survey: refuse,
  act: refuse,
  get: refuse,
  list: refuse,
  rows: refuse,
  detail: refuse,
  comparisons: refuse,
  patch: refuse,
  patchAt: refuse,
  recall: refuse,
  annotate: refuse,
  artifact: refuse,
  sharing: refuse,
  current: refuse,
  previewProject: refuse,
  projectContext: refuse,
  snapshotContext: refuse,
  decisionChanges: refuse,
  proposeKnowledge: refuse,
  contextFiles: refuse,
  editContext: refuse,
  projectSettings: refuse,
  editProject: refuse,
  previewPage: refuse,
  publishPage: refuse,
  reconcilePage: refuse,
  releasePage: refuse,
  step: refuse,
  work: refuse,
};
