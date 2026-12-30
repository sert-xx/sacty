import { digest } from '@sacty/contracts/digest';
import type { Artifact, ContextChange, KnowledgePreview, KnowledgeRequest, Task } from '@sacty/contracts/task';
import { short } from '@sacty/domain/policy';
import { latest } from '@sacty/domain/task';

import { confirmShareable, decisionText } from '../decision-source.js';
import { ApplicationError } from '../errors.js';
import { original } from '../history.js';
import { loadArtifact } from '../outputs.js';
import type { Settings } from '../ports.js';
import type { Dependencies } from '../service.js';

type DraftDependencies = Pick<Dependencies, 'tasks' | 'settings'>;

/** A text for the shared guidance, before it is compared with the repository. */
export interface Draft {
  /** The settings that permit the proposal. */
  settings: Settings;
  /** What the person checks the text against. It never becomes part of the proposal. */
  origin: Omit<KnowledgePreview, keyof ContextChange | 'repository' | 'branch' | 'origin_commit'>;
  file: string;
  text: string;
  /** Changes with everything that the text relies on. */
  evidence: string;
}

/** Drafts the decision that the request states, or else the lesson that the task derived. */
export function prepareDraft(
  deps: DraftDependencies,
  task: Task,
  request: KnowledgeRequest,
  signal?: AbortSignal,
): Promise<Draft> {
  const draft = request.ref === undefined ? draftLesson : draftDecision;
  return draft(deps, task, request, signal);
}

async function draftLesson(
  deps: DraftDependencies,
  task: Task,
  { name }: KnowledgeRequest,
  signal: AbortSignal | undefined,
): Promise<Draft> {
  const { study, state, active, page_pending, revision, input } = task;
  const output = latest(task);
  const source = input.from?.[0];
  if (study === undefined || source === undefined || state !== 'delivered' || output?.kind !== 'research') {
    throw new ApplicationError('action');
  }
  if (active !== undefined || page_pending !== undefined) throw new ApplicationError('action');
  if (output.withdrawn === true) throw new ApplicationError('sharing');

  const settings = await confirmShareable(deps, task, signal);
  const artifact = await loadArtifact(deps, input.project, output.ref, signal);
  if (artifact.internal === true) throw new ApplicationError('sharing');
  if (!citesRecord(task, artifact)) {
    throw new ApplicationError(
      'action',
      '選んだ原文の直接引用がありません。記録の引用を含めるよう知識案を訂正してください',
    );
  }
  const { ref: edition, request: assignment, content } = artifact;
  const { answer, evidence, assumptions, unknowns } = content;
  return {
    settings,
    origin: { edition, source, ref: study.ref, assignment, evidence, assumptions, unknowns },
    file: `knowledge/${name}.md`,
    text: lessonText(answer),
    evidence: digest([edition, output.digest, study, revision]),
  };
}

async function draftDecision(
  deps: DraftDependencies,
  task: Task,
  { name, ref = '', when = '', rule = '' }: KnowledgeRequest,
  signal: AbortSignal | undefined,
): Promise<Draft> {
  const entry = await original(deps, task, ref, signal);
  const assignment = decisionText(task, entry);
  const settings = await confirmShareable(deps, task, signal);
  const { id, revision, pin_digest, input } = task;
  const { project } = input;
  const edition = `${id}@${entry.revision ?? 0}`;
  const origin: Draft['origin'] = { edition, source: id, ref, assignment, evidence: [], project };
  return {
    settings,
    origin,
    file: `decisions/${project}/${name}.md`,
    text: `# ${when}\n\n${rule}\n`,
    evidence: digest({ origin, revision, pin_digest }),
  };
}

/**
 * Whether the lesson quotes the selected record, which is the first line of the
 * request. Punctuation alone proves nothing. Whether the quote supports the
 * lesson is left to the person, who sees both.
 */
export function citesRecord({ input }: Pick<Task, 'input'>, { request, content }: Artifact): boolean {
  if (input.mode !== 'research' || request !== input.request) return false;
  const [selected = ''] = request.split('\n', 1);
  return content.evidence.some(
    // The title of the request is the first line of this source.
    ({ source, line, quote }) =>
      source === '@request' && line === 2 && selected.includes(quote) && /[\p{L}\p{N}]/u.test(quote),
  );
}

/** Uses a short opening sentence as the heading, which also appears in the index. */
export function lessonText(answer: string): string {
  const end = answer.indexOf('。');
  const title = answer.slice(0, Math.max(end, 0));
  const body = answer.slice(end + 1).trim();
  return body !== '' && short(title, 90) ? `# ${title}。\n\n${body}\n` : `${answer}\n`;
}
