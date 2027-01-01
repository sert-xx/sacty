import type { PreviousPublication, Publication, PublicationInput } from '@sacty/contracts/backend';
import { parseJson } from '@sacty/contracts/json';
import { validateSource, validCommit, validId } from '@sacty/domain/job';
import { maxPatch } from '@sacty/system/worktree/limits';

import { loginDirectory, validToken } from './repository.js';

export interface PublishInput {
  publication: Publication;
  /** Empty if the login was prepared in a mounted directory. */
  token: string;
}

const known: ReadonlySet<string> = new Set<keyof PublicationInput>([
  'id',
  'github',
  'branch',
  'base',
  'issue',
  'title',
  'message',
  'patch',
  'body',
  'previous',
  'bootstrap',
]);

/** Checks a confirmed change again. No error repeats a value, as it can be private. */
export function parseInput(data: Uint8Array): PublishInput {
  const value = parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data));
  if (!isRecord(value) || !Object.keys(value).every((name) => known.has(name))) throw invalid();
  const { issue, previous, bootstrap } = value;
  if (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue < 0) throw invalid();
  if (bootstrap !== undefined && (typeof bootstrap !== 'string' || !validToken(bootstrap))) throw invalid();
  const publication: Publication = {
    id: text(value.id),
    github: text(value.github),
    branch: text(value.branch),
    base: text(value.base),
    issue,
    title: text(value.title),
    message: text(value.message),
    patch: text(value.patch),
    body: value.body === '' ? '' : text(value.body),
    // Without it a new draft is requested, so a malformed one must never be dropped.
    ...(previous !== undefined && { previous: parsePrevious(previous) }),
  };
  const { id, github, base, patch } = publication;
  if (
    publication.previous?.append &&
    (publication.previous.head !== base || publication.previous.append.ref === publication.branch)
  )
    throw invalid();
  if (!validId(id) || Buffer.byteLength(patch) > maxPatch) throw invalid();
  validateSource({ github, commit: base, files: null }, true);
  return { publication, token: bootstrap ?? '' };
}

function parsePrevious(value: unknown): PreviousPublication {
  if (!isRecord(value) || Object.keys(value).some((k) => !['head', 'number', 'append'].includes(k)))
    throw invalid();
  const { head, number, append } = value;
  if (typeof head !== 'string' || !validCommit(head)) throw invalid();
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) throw invalid();
  if (append === undefined) return { head, number };
  if (!isRecord(append) || Object.keys(append).length !== 2) throw invalid();
  const comparison = text(append.comparison);
  if (!validCommit(comparison)) throw invalid();
  return { head, number, append: { ref: text(append.ref), comparison } };
}

/**
 * Accepts exactly one way to receive the login. A prepared one must be in memory
 * and read-only here, so that neither a disk nor this container can keep it.
 */
export function checkLogin(mountinfo: string, token: string): void {
  const mounts = mountinfo
    .split('\n')
    .map((line) => line.split(' '))
    .filter((fields) => fields[4] === loginDirectory);
  const [mount] = mounts;
  if (token !== '' && mount === undefined) return;
  // A variable number of optional fields ends with a single dash.
  const type = mount?.[mount.indexOf('-', 6) + 1];
  const readOnly = mount?.[5]?.split(',').includes('ro') === true;
  if (token !== '' || mounts.length !== 1 || type !== 'tmpfs' || !readOnly) {
    throw new Error('GitHub の認証情報の受け渡し方法が不正です');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid();
  return value;
}

function invalid(): Error {
  return new Error('公開の依頼の形式が不正です');
}
