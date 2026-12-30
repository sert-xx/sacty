import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Backend } from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import { digest, newId } from '@sacty/contracts/digest';
import { version } from '@sacty/contracts/job';
import type { Phase, Request, Result, Spec, Status } from '@sacty/contracts/job';
import type { File, Files } from '@sacty/contracts/worktree';
import { createFile } from '@sacty/system/worktree/files';

import { openBackend } from '../src/backend.js';
import { commit } from './support.js';

const cleanupMs = 30_000;

/** Neither a local container nor a manager behind a socket has a secret in its settings. */
export const noSecrets = (): Promise<string> => Promise.reject(new Error('unexpected request for a secret'));

/**
 * The texts that docker/test-provider.mjs looks for in the input of a model. It
 * has its own copy, because it runs alone inside an image.
 */
export const markers = {
  rule: 'SACTY_EXPECTED_RULE',
  /** Must never reach a model. */
  hidden: 'SACTY_HIDDEN_PROJECT_INSTRUCTION',
  proof: 'SACTY_DISCOVERY_PROOF',
  skill: 'SACTY_CHOSEN_SKILL',
  tail: 'SACTY_PATCH_REMOVED_TAIL',
} as const;

export interface Lab {
  backend: Backend;
  spec: Spec;
  /** Fails at once if the environment is gone, unless the caller waits for that. */
  until: (target: Spec, phase: Phase) => Promise<Status>;
  finished: (target: Spec) => Promise<Result>;
}

export function text(content: string): File {
  return createFile(Buffer.from(content));
}

/** Creates nothing yet. The removal is registered first, so no failure leaves a container behind. */
export function lab(t: TestContext, config: BackendConfig, changes: Partial<Spec> = {}): Lab {
  const backend = openBackend(config, noSecrets);
  const spec: Spec = {
    id: newId(),
    image: config.image,
    stage: 'verify',
    ttl_seconds: 120,
    ...(config.workspace === 'task' && { runtime: newId() }),
    ...changes,
  };
  t.after(() => backend.remove(spec, AbortSignal.timeout(cleanupMs)));

  const until = async (target: Spec, phase: Phase): Promise<Status> => {
    for (;;) {
      const status = await backend.inspect(target, t.signal);
      if (status.phase === phase) return status;
      const gone = status.phase === 'missing' || status.phase === 'lost';
      assert.ok(!gone || phase === 'missing', `${status.phase} while waiting for ${phase}`);
      await sleep(150, undefined, { signal: t.signal });
    }
  };
  const finished = async (target: Spec): Promise<Result> => {
    const { result } = await until(target, 'finished');
    assert.ok(result);
    return result;
  };
  return { backend, spec, until, finished };
}

/**
 * Starts a shared environment. Returns its observed identity and the digest of
 * its base, which covers the packed skills.
 */
export async function open(
  { backend, spec, until }: Lab,
  files: Files,
  pack?: Files,
): Promise<{ observed: Spec; base: string }> {
  await backend.ensure(spec);
  const { instance } = await until(spec, 'ready');
  assert.match(instance ?? '', /^[0-9a-f]{64}$/);
  const observed: Spec = { ...spec, instance };
  assert.ok(backend.load);
  const source = { commit, files, ...(pack && { pack }) };
  return { observed, base: digest(await backend.load(observed, source)) };
}

export function another(spec: Spec, stage: Spec['stage'] = 'verify'): Spec {
  return { ...spec, id: newId(), stage };
}

/** Runs programs of Node.js in the container, without a model or a credential. */
export function verification(spec: Spec, programs: string[], changes: Partial<Request> = {}): Request {
  return {
    version,
    id: spec.id,
    stage: 'verify',
    timeout_seconds: 30,
    files: {},
    context: { rules: [], skills: {} },
    agent: { provider: '' },
    input: { title: '', request: '', criteria: [] },
    checks: programs.map((program) => ['node', '-e', program]),
    ...changes,
  };
}

/** The exit code and the output of every check. */
export function outcomes({ checks = [], problem }: Result): [number, string][] {
  assert.equal(problem, undefined);
  return checks.map(({ exit, output }) => [exit, output]);
}
