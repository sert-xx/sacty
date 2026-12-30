import type { ProviderName, Skill } from '@sacty/contracts/config';
import type { Instructions, Request } from '@sacty/contracts/job';
import type { Lens, Report, Reports, Stage } from '@sacty/contracts/policy';
import type { File } from '@sacty/contracts/worktree';
import { createFile } from '@sacty/system/worktree/files';

export const secret = 'synthetic-value-not-a-key';
/** The version that every report of a decision is about. */
export const digest = 'a'.repeat(64);

export function file(content: string | Uint8Array): File {
  return createFile(typeof content === 'string' ? Buffer.from(content) : content);
}

export function document(text: string, source = 'team/knowledge/note.md'): Skill {
  return { source, text, locked: false };
}

export function sample(
  stage: Stage,
  input: Partial<Instructions> = {},
  provider: ProviderName = 'claude',
): Request {
  return {
    version: 1,
    id: 'b'.repeat(32),
    stage,
    timeout_seconds: 15,
    files: { 'src/save.mjs': file('export function save(db, items) {}\n') },
    context: { rules: [], skills: {} },
    agent: { provider },
    credential: { mode: 'api-key', value: secret },
    input: {
      title: '複数の明細を登録する',
      request: '順に登録する。',
      criteria: ['登録した順に入る'],
      ...input,
    },
  };
}

function report(lens: Report['lens']): Report {
  return { lens, digest, summary: '懸念なし', signals: {} };
}

/** A decision about one patch. Every requested observer has replied. */
export function decision(input: Partial<Instructions> = {}, extra: Report['lens'][] = []): Request {
  const lenses: Lens[] = ['acceptance', 'scope', 'maintenance'];
  const reports: Reports = Object.fromEntries([...lenses, ...extra].map((lens) => [lens, report(lens)]));
  return sample('decide', { patch: '+candidate-patch\n', candidate_digest: digest, reports, ...input });
}
