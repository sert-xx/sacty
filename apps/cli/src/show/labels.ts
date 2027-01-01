import type { Answer } from '@sacty/contracts/job';
import { type HistoryEvent, OutputKind, State, type Task, type TaskMode } from '@sacty/contracts/task';
import { orderedAnswers } from '@sacty/domain/job';
import { latest, orchestrated } from '@sacty/domain/task';

import { creatorLabel, pullStatus, row, shortDigest } from '../extra/output.js';

const maxBrief = 140;
const maxExcerpt = 360;

/**
 * Whether the reply to a publication was lost, so that a draft may exist. A
 * publication that still runs has the same state, but no recorded problem.
 */
export function publishUnconfirmed({ state, problem }: Task): boolean {
  return state === State.publishing && problem?.code === 'publish_unconfirmed';
}

/** The state, together with what keeps a person from relying on it. */
export function taskStatus(task: Task): string {
  if (publishUnconfirmed(task)) return `${task.state}（公開の結果が未確認）`;
  const pull = pullStatus(task);
  if (pull !== undefined) return `${task.state}（${pull}）`;
  const output = latest(task);
  const deliverable = task.state === State.ready || task.state === State.approved;
  const held = deliverable && output?.kind === OutputKind.trial && output.withdrawn === true;
  return held ? `${task.state}（納品停止中）` : task.state;
}

export function creatorName({ created_by: creator }: Pick<Task, 'created_by'>): string {
  return creator === undefined ? '記録なし' : creatorLabel(creator);
}

/** Who carried out what an event records. A hyphen stands for an event without an operation. */
export function operatorName(by: HistoryEvent['by']): string {
  if (by === undefined) return '-';
  return by === null ? '操作した人の記録なし' : creatorLabel(by);
}

/** What was fixed for the task of a registered project. The other tasks have no definition. */
export function definitionLines({ base, branch, definition, github, input }: Task): string[] {
  if (definition === undefined) return [];
  const { target } = input;
  const work =
    target === undefined
      ? ['なし（コードは取得しません）']
      : [target, ...(github ? [github] : []), `${branch}@${shortDigest(base)}`];
  return [
    row('定義の Git の版', `${definition.url}@${shortDigest(definition.commit)}`),
    row('作業対象', ...work),
  ];
}

/** Another request that uses earlier results. It keeps the target, which is not known from the results. */
export function requestCommand({ input }: Task, refs: readonly string[], mode?: TaskMode): string {
  const target = input.target === undefined ? '' : ` -target ${input.target}`;
  const kind = mode === undefined ? '' : ` -mode ${mode}`;
  return `create -project ${input.project}${target}${kind} -from ${refs.join(' -from ')} -title '…'`;
}

/** Where the commands and the output of the checks on the base are. The texts for people leave them out. */
export function baselineRecord({ id }: Pick<Task, 'id'>): string {
  return `-json show ${id} の task.environment.baseline.checks`;
}

/** Tells the opinion of an agent from the exit status of a command. */
export function reviewLabel(task: Task): string {
  if (orchestrated(task)) return task.demo ? 'デモの総合判断' : 'AI の総合判断';
  return task.demo ? 'デモのレビュー' : 'AI レビュー';
}

/**
 * The answers about work that could not be done, apart from all others. Only
 * their key tells them apart. In both lists, a later answer comes last.
 */
export function splitAnswers(answers: Task['answers'] = {}): { unmet: Answer[]; others: Answer[] } {
  const select = (unmet: boolean): Answer[] => {
    const entries = Object.entries(answers).filter(([key]) => key.startsWith('unmet-') === unmet);
    return orderedAnswers(Object.fromEntries(entries));
  };
  return { unmet: select(true), others: select(false) };
}

/** One line that fits the overview. The full text stays in the JSON. */
export function brief(text: string): string {
  const characters = [...oneLine(text)];
  return characters.length > maxBrief ? `${characters.slice(0, maxBrief - 1).join('')}…` : characters.join('');
}

/** A test runner often names the suite first and gives the cause at the end. */
export function excerpt(output: string): string {
  const short = [...output].length <= maxExcerpt && output.split('\n').length <= 6;
  if (short) return output;
  const characters = [...oneLine(output)];
  if (characters.length <= maxExcerpt) return characters.join('');
  return `${characters.slice(0, 120).join('')} … ${characters.slice(-230).join('')}`;
}

/** In the time zone of the person. */
export function localTime(at: number): string {
  const date = new Date(at);
  const two = (value: number): string => String(value).padStart(2, '0');
  const day = [date.getMonth() + 1, date.getDate()].map(two).join('/');
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')}`;
}

/** Also removes the wide spaces between the cells of a row, so that no text can imitate a line or a cell. */
export function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}
