import type { Auth, Config, Environment, Project } from '@sacty/contracts/config';
import type { Check } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';

export const imageId = `sha256:${'a'.repeat(64)}`;

export const check = (command: string[], exit = 0): Check => ({
  command,
  exit,
  output: 'private-log',
  truncated: false,
  duration_ms: 5,
});

export interface Accepted {
  config: Config;
  task: Task;
  pinned: Pinned;
}

/** A task as intake fixes it, together with the settings that it came from. */
export function accepted(): Accepted {
  const auth: Auth = { mode: 'api-key', secret: 'test-ref' };
  const web: Environment = { image: 'web:stable', description: '画面', checks: [['lint']] };
  const project: Project = {
    path: '/repo',
    branch: 'main',
    checks: [['node', '--test']],
    allowed_paths: ['src'],
    max_files: 0,
    max_lines: 0,
    environments: ['other', 'web'],
  };
  const config: Config = {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 600,
      concurrency: 2,
      max_reworks: 2,
    },
    projects: { sample: project },
    contexts: { base: {} },
    environments: { web, other: { image: 'other:stable' } },
    providers: { claude: { auth }, codex: { auth } },
    agents: { author: { provider: 'claude', model: 'custom' }, reviewer: { provider: 'codex' } },
    backends: { local: { kind: 'docker', image: 'worker:dev' } },
  };
  const task: Task = {
    id: '1'.repeat(32),
    revision: 1,
    created: 0,
    updated: 0,
    input: {
      project: 'sample',
      title: '在庫',
      request: '',
      mode: 'quick',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
      environment: 'web',
      allowed_paths: ['src'],
    },
    state: 'queued',
    stage: 'implement',
    base: 'b'.repeat(40),
    excluded: 0,
    context_digest: 'c'.repeat(64),
    branch: 'main',
    demo: false,
    agent_names: { implement: 'author', review: 'reviewer' },
    max_reworks: 2,
    environment: {
      name: 'web',
      image: 'web:stable',
      reason: '依頼時の指定',
      survey: { commit: 'b'.repeat(40), files: 1, bytes: 1, tests: 0 },
      resolved: { reference: 'web:stable', id: imageId },
    },
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  };
  const pinned: Pinned = {
    environment: web,
    // Like intake, which never stores the page targets of a project.
    project: { ...project, checks: [['node', '--test'], ['lint']], pages: undefined },
    backend: { kind: 'docker', image: 'web:stable' },
    context: {},
    roles: {
      implement: { agent: { provider: 'claude', model: 'custom' }, auth },
      review: { agent: { provider: 'codex' }, auth },
    },
    timeout: 600,
  };
  // One clone of all three would keep the shared parts shared. A test changes only one side.
  return { config: structuredClone(config), task: structuredClone(task), pinned: structuredClone(pinned) };
}

export function candidate(...paths: string[]): NonNullable<Task['candidate']> {
  return { id: '2'.repeat(32), digest: 'd'.repeat(64), paths, added: 1, deleted: 0, summary: '変更' };
}
