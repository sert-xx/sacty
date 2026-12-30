import { digest } from '@sacty/contracts/digest';
import type { PinnedProject, Task, Version } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

import { GitHubError } from '../../src/github.js';
import type { GitHubFailure } from '../../src/github.js';

export const repo = 'sample/test';
export const base = 'a'.repeat(40);
export const taskId = 'f'.repeat(32);

export function base64(text: string): string {
  return Buffer.from(text).toString('base64');
}

export function createVersion(
  delta: Delta = { 'src/a.ts': { data: base64('changed') }, 'src/d.ts': null },
): Version {
  return { delta, patch: 'synthetic' };
}

export function createTask(version: Version, overrides: Partial<Task> = {}): Task {
  return {
    id: taskId,
    revision: 5,
    created: 1,
    updated: 2,
    created_by: { id: 'local', name: '登録者', source: 'local' },
    input: {
      project: 'app',
      title: '在庫の修正',
      request: '',
      criteria: ['欠品なら 0 個'],
      mode: 'auto',
      context: 'team',
      backend: 'local',
      lenses: ['acceptance'],
      issue: 1,
    },
    state: 'publishing',
    stage: 'review',
    base,
    excluded: 0,
    context_digest: '',
    github: repo,
    branch: 'main',
    demo: false,
    agent_names: {},
    max_reworks: 1,
    reworks: 0,
    retries: 0,
    runs: 1,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    candidate: {
      id: 'c'.repeat(32),
      digest: digest(version),
      paths: Object.keys(version.delta).sort(),
      added: 1,
      deleted: 1,
      summary: '残数を修正',
    },
    checks: [
      { command: ['node', '--test'], exit: 0, output: 'local-output', truncated: false, duration_ms: 1 },
    ],
    reviews: {
      acceptance: {
        lens: 'acceptance',
        digest: digest(version),
        opinion: { verdict: 'pass', summary: '条件を満たす', findings: [] },
      },
    },
    ...overrides,
  };
}

export function createProject(overrides: Partial<PinnedProject> = {}): PinnedProject {
  return {
    path: '/synthetic',
    branch: 'main',
    github: repo,
    checks: [['node', '--test']],
    allowed_paths: ['src'],
    max_files: 0,
    max_lines: 0,
    ...overrides,
  };
}

export function failsWith(code: GitHubFailure): (error: unknown) => boolean {
  return (error) => error instanceof GitHubError && error.code === code && error.cause === undefined;
}
