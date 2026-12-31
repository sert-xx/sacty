import type { Creator, PullRequestStatus, Task } from '@sacty/contracts/task';
import { State } from '@sacty/contracts/task';
import { overtaken } from '@sacty/domain/task';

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
 * What has become of the pull request, because a draft alone completes nothing if
 * a person decides on GitHub. Undefined for every other task.
 */
export function pullStatus(task: Task): string | undefined {
  // The merge does not have this version, so it must not look like a finished delivery.
  if (overtaken(task)) return '前の版がマージ済み・修正版は未反映';
  const { pr_first: first, pr_status: status, state } = task;
  if (first !== true || state !== State.published) return undefined;
  return status === undefined ? 'PR の状態は未照合' : pullNames[status];
}

function taskStatus(task: Task): string {
  const { state, outputs } = task;
  const pull = pullStatus(task);
  if (pull !== undefined) return `${state}（${pull}）`;
  const latest = outputs?.at(-1);
  const held =
    (state === State.ready || state === State.approved) &&
    latest?.kind === 'trial' &&
    latest.withdrawn === true;
  return held ? `${state}（納品停止中）` : state;
}

/** The operation has already succeeded. A failure to read more must not look like its failure. */
async function withdrawalNotice({ service, signal }: ExtraContext, task: Task): Promise<string[]> {
  if (task.carry_corrections !== true || !deliverable.has(task.state)) return [];
  const link = `decisions ${task.id}`;
  try {
    const { withdrawn = [] } = await service.detail(task.id, signal);
    if (withdrawn.length === 0) return [];
    return [row('注意', `以前に直すと決めた問題の撤回 ${withdrawn.length} 件`, link)];
  } catch {
    return [row('注意', '以前に直すと決めた問題の撤回があるか確認できませんでした', link)];
  }
}
