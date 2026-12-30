import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Publication, WorkspaceBackend } from '@sacty/contracts/backend';
import type { Config, Project } from '@sacty/contracts/config';
import { ExecutionError } from '@sacty/execution/errors';
import type { RuntimeSpec } from '@sacty/execution/http/messages';

import { ManagerService } from '../src/service.js';
import type { ManagerOptions } from '../src/service.js';

export const image = 'worker:test';
export const commit = 'a'.repeat(40);

export const spec: RuntimeSpec = {
  id: '1'.repeat(32),
  runtime: '2'.repeat(32),
  instance: 'instance-1',
  image,
  stage: 'verify',
  ttl_seconds: 90,
};

export const project: Project = {
  source: 'github',
  path: '',
  github: 'example/project',
  branch: 'main',
  checks: [['node', '--test']],
  source_paths: ['src', 'test'],
  max_files: 0,
  max_lines: 0,
};

export const publication: Publication = {
  id: '3'.repeat(32),
  github: 'example/project',
  branch: 'main',
  base: commit,
  issue: 0,
  title: 'Title',
  message: 'Message',
  patch: 'diff',
  body: '',
};

export function failure(code: string): (error: unknown) => boolean {
  return (error) => error instanceof ExecutionError && error.code === code;
}

/** Every operation that a test does not expect fails the call. */
export function target(operations: Partial<WorkspaceBackend>): WorkspaceBackend {
  const unexpected = async (): Promise<never> => assert.fail('unexpected operation');
  return {
    ensure: unexpected,
    inspect: unexpected,
    load: unexpected,
    submit: unexpected,
    remove: unexpected,
    ...operations,
  };
}

export function service(options: Partial<ManagerOptions>): ManagerService {
  return new ManagerService({
    image,
    target: target({}),
    open: () => assert.fail('unexpected image'),
    access: { projects: [], images: [] },
    signal: new AbortController().signal,
    ...options,
  });
}

export function config(values: Partial<Config>): Config {
  return {
    version: 1,
    defaults: {
      context: 'default',
      backend: 'manager',
      agent: 'author',
      plan_agent: 'author',
      review_agent: 'author',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 0,
    },
    projects: {},
    providers: {},
    agents: {},
    ...values,
  };
}

export async function directory(t: TestContext, mode = 0o700): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'sacty-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  await chmod(path, mode);
  return path;
}
