import type { Backend } from '@sacty/contracts/backend';
import type { CombinationRun } from '@sacty/contracts/bundles';
import { digest } from '@sacty/contracts/digest';
import type { Companion, Entry, Request, Source } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import type { Delta, Files } from '@sacty/contracts/worktree';
import { validateManifest, validateRequest, validateSource } from '@sacty/domain/job';
import { apply } from '@sacty/domain/worktree';
import { noGuidance } from '@sacty/domain/switching';
import { readBase, readManifest } from '../content.js';
import { callBackend } from '../engine/connection.js';
import { ApplicationError } from '../errors.js';
import { confirmedVersion } from '../release.js';
import type { Dependencies } from '../service.js';

type Readers = Pick<Dependencies, 'tasks' | 'settings'>;

/** A worker fetches every base. Compare the inventories to those observed during planning. */
export async function loadCombined(
  deps: Readers,
  backend: Backend,
  run: CombinationRun,
  children: Task[],
  signal?: AbortSignal,
) {
  const load = backend.load?.bind(backend);
  if (!load) throw new ApplicationError('scope');
  if (!run.spec.remote) {
    const files: Files = {};
    for (const { target } of run.versions) {
      const task = children.find((child) => child.input.target === target);
      if (!task || task.remote_source) throw new ApplicationError('snapshot');
      for (const [name, file] of Object.entries(await readBase(deps, task))) files[target + '/' + name] = file;
    }
    const local: Source = { files, commit: digest(run.versions) };
    validateSource(local, false);
    const result = await callBackend((limit) => load(run.spec, local, limit), signal);
    validateManifest(result, local);
    return digest(result);
  }
  const parts: Companion[] = [];
  const entries: Record<string, Entry> = {};
  for (const { target } of run.versions) {
    const task = children.find((c) => c.input.target === target);
    if (!task?.github || !task.remote_source || !task.manifest_digest) throw new ApplicationError('snapshot');
    const manifest = await readManifest(deps, task);
    parts.push({ folder: target, github: task.github, commit: task.base, paths: task.source_paths });
    for (const [name, entry] of Object.entries(manifest.entries)) entries[target + '/' + name] = entry;
  }
  const [root, ...others] = parts;
  if (!root) throw new ApplicationError('snapshot');
  const source: Source = {
    files: null,
    github: root.github,
    commit: root.commit,
    paths: root.paths,
    together: { root: root.folder, others },
  };
  validateSource(source, true);
  const manifest = await callBackend((limit) => load(run.spec, source, limit), signal);
  validateManifest(manifest, source);
  if (digest(entries) !== digest(manifest.entries)) throw new ApplicationError('snapshot');
  return digest(manifest);
}

export async function verificationRequest(
  deps: Readers,
  run: CombinationRun,
  children: Task[],
  checks: string[][],
  timeout: number,
  signal?: AbortSignal,
) {
  const files: Files = {};
  const delta: Delta = {};
  for (const { target } of run.versions) {
    const task = children.find((c) => c.input.target === target);
    if (!task) throw new ApplicationError('snapshot');
    const edits = task.member?.role === 'change' ? (await confirmedVersion(deps, task, signal)).delta : {};
    if (task.remote_source || run.spec.runtime) {
      if (!run.loaded) throw new ApplicationError('snapshot');
      for (const [name, file] of Object.entries(edits)) delta[target + '/' + name] = file;
    } else {
      const base = await readBase(deps, task);
      const next = Object.keys(edits).length ? apply(base, edits) : base;
      for (const [name, file] of Object.entries(next)) files[target + '/' + name] = file;
    }
  }
  const request: Request = {
    version: 1,
    id: run.spec.id,
    stage: 'verify',
    timeout_seconds: timeout,
    files,
    ...(run.loaded && { workspace: { digest: run.loaded, delta } }),
    context: noGuidance,
    agent: { provider: '' },
    input: { title: '', request: '', criteria: [] },
    checks,
  };
  validateRequest(request);
  return request;
}
