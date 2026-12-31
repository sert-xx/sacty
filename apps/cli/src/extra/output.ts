import { isWatched } from '@sacty/application/pulls/rounds';
import type { Creator, Output, PullRequestStatus, Task } from '@sacty/contracts/task';
import { State } from '@sacty/contracts/task';
import { answersEarlier, latest, overtaken } from '@sacty/domain/task';

import type { ExtraContext } from './command.js';

/** Control characters and direction marks can hide or forge what a terminal shows. */
const unsafe = /[^\P{Cc}\n\t]|\p{Bidi_Control}/gu;

const deliverable: ReadonlySet<State> = new Set<State>([State.ready, State.approved, State.published]);

const pullNames: Readonly<Record<PullRequestStatus, string>> = {
  open: 'マージ待ち',
  closed: 'マージされずに終了',
  changed: '発行した版と不一致',
  merged: 'マージ済み',
};

export function terminalText(text: string): string {
  return text.replace(unsafe, '\ufffd');
}

/** One line whose cells are set apart by a wide space. */
export function row(...cells: readonly (string | number)[]): string {
  return cells.join('\u3000');
}

export function shortDigest(digest: string): string {
  return digest.slice(0, 12);
}

/**
 * Several people can have the same name, so a login adds the start of its stable
 * id. The other sources identify nobody, and an id would suggest that they do.
 */
export function creatorLabel({ id, name, source }: Creator): string {
  return source === 'oidc' ? `${name}（${id.slice(0, 8)}）` : name;
}

/** Leaves the text unchanged for other programs. JSON already escapes the control characters of a terminal. */
export function printJson({ write }: ExtraContext, value: unknown): void {
  write(`${JSON.stringify(value, undefined, 2)}\n`);
}

/** Every text for people goes through here, so that none of it reaches a terminal unfiltered. */
export function printLines({ write }: ExtraContext, lines: readonly string[]): void {
  write(terminalText(`${lines.join('\n')}\n`));
}

/** Shows the task after an operation. The notes are only for people. */
export async function printTask(
  context: ExtraContext,
  task: Task,
  notes: readonly string[] = [],
): Promise<void> {
  if (context.json) {
    printJson(context, task);
    return;
  }
  const lines = [`${task.id}  ${taskStatus(task)}  ${task.stage}  r${task.revision}`];
  lines.push(...(await withdrawalNotice(context, task)));
  if (task.published_url) lines.push(task.published_url);
  printLines(context, [...lines, ...notes]);
}

/**
 * Whether the published version is being reviewed, which changes neither the version
 * nor its pull request. A repair that follows has the phase `applied`, so it is none.
 */
export function reviewsPull({ pr_first: first, pr_head: head, pr_review: review, state }: Task): boolean {
  if (first !== true || head === undefined || review?.head !== head || review.phase === 'applied') return false;
  return state !== State.published && state !== State.canceled;
}

/**
 * Whether everything known about the pull request, also a success, is only as recent as
 * the last look that has succeeded. A mark that is left where nobody looks says nothing.
 */
export function watchFailed(task: Task): boolean {
  return task.pr_watch_failed === true && isWatched(task);
}

/** The current version, if a person has stopped its use, also by a rejection. */
export function stoppedTrial(task: Task): Output | undefined {
  const output = latest(task);
  return output?.kind === 'trial' && output.withdrawn === true ? output : undefined;
}

/**
 * What has become of the pull request, because a draft alone completes nothing if
 * a person decides on GitHub. Undefined for every other task.
 */
export function pullStatus(task: Task): string | undefined {
  // The merge does not have this version, so it must not look like a finished delivery.
  if (overtaken(task)) return '前の版がマージ済み・修正版は未反映';
  const { pr_first: first, pr_status: status, state } = task;
  const reviewing = reviewsPull(task);
  if (!reviewing && (first !== true || state !== State.published)) return undefined;
  const known = status === undefined ? 'PR の状態は未照合' : pullNames[status];
  const notes = [reviewing ? 'PR のレビュー' : known];
  // Nobody should merge a version that a person has stopped. A merge itself stays a fact.
  if (status !== 'merged' && stoppedTrial(task) !== undefined) notes.push('引き継ぎ停止中');
  if (watchFailed(task)) notes.push('自動確認に失敗中');
  return notes.join('・');
}

function taskStatus(task: Task): string {
  const { state } = task;
  const pull = pullStatus(task);
  if (pull !== undefined) return `${state}（${pull}）`;
  const held = (state === State.ready || state === State.approved) && stoppedTrial(task) !== undefined;
  return held ? `${state}（納品停止中）` : state;
}

/** The operation has already succeeded. A failure to read more must not look like its failure. */
async function withdrawalNotice({ service, signal }: ExtraContext, task: Task): Promise<string[]> {
  if (!answersEarlier(task) || !deliverable.has(task.state)) return [];
  const link = `decisions ${task.id}`;
  try {
    const { withdrawn = [] } = await service.detail(task.id, signal);
    if (withdrawn.length === 0) return [];
    return [row('注意', `以前に直すと決めた問題の撤回 ${withdrawn.length} 件`, link)];
  } catch {
    return [row('注意', '以前に直すと決めた問題の撤回があるか確認できませんでした', link)];
  }
}
