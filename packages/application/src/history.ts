import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import { ControllerReport, type DecisionRecord, type Signal } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Journal, Lookup, Recollection, Task, Verification } from '@sacty/contracts/task';
import { validateLookup } from '@sacty/domain/input';
import { amendmentRevision, decisionRef, repairText } from '@sacty/domain/policy';
import { lookup as field } from '@sacty/domain/policy/shape';
import { checkRef, criteriaAt, currentJudgment, feedbackActions, shorten } from '@sacty/domain/task';
import { failureDiagnostic, matchesRecord } from '@sacty/domain/verification';

import { ApplicationError, checkInput, isApplicationError } from './errors.js';
import type { Dependencies } from './service.js';

type HistoryDependencies = Pick<Dependencies, 'tasks'>;

/** The size of a page limits the response only. Every search covers the whole text of every record. */
const pageSize = 30;

/** One record, or all checks of one verification. */
interface Source {
  /** Names the record even if its original cannot be confirmed. */
  ref: string;
  /** Each check appends its number to the reference. */
  numbered?: true;
  /** Rejects with `snapshot` unless the stored original supports the record. */
  load(): Promise<Recollection[]>;
}

/** Searches the records of a task, or reads one of them. */
export async function recall(
  deps: HistoryDependencies,
  id: string,
  lookup: Lookup,
  signal?: AbortSignal,
): Promise<Journal> {
  const { task } = await deps.tasks.get(id);
  return entries(deps, task, lookup, signal);
}

/** Like `recall`, for a task that has already been read. */
export async function entries(
  deps: HistoryDependencies,
  task: Task,
  lookup: Lookup,
  signal?: AbortSignal,
): Promise<Journal> {
  const { ref = '', query = '', offset = 0, diff } = checkInput(() => validateLookup(lookup));
  if (ref === '') return search(deps, task, { query: fold(query).join(''), offset }, signal);

  const entry = await original(deps, task, ref, signal);
  const journal: Journal = { ...heading(task), entries: [entry] };
  if (diff === true) journal.diff = await recordedPatch(deps, task, entry);
  return journal;
}

/**
 * Reads one record in full, with the assessments that can be added to it now.
 * Rejects with `snapshot` if the record exists but its original does not
 * support it, and with a StoreError `not_found` only if there is no such record.
 */
export async function original(
  deps: HistoryDependencies,
  task: Task,
  ref: string,
  signal?: AbortSignal,
): Promise<Recollection> {
  signal?.throwIfAborted();
  const source = sources(deps, task).find(
    (known) => ref === known.ref || (known.numbered === true && ref.startsWith(`${known.ref}-`)),
  );
  const found = (await source?.load())?.find((entry) => entry.ref === ref);
  if (found === undefined) throw new StoreError('not_found');
  const entry = await annotated(deps, task, found);
  signal?.throwIfAborted();
  return { ...entry, actions: feedbackActions(task, entry) };
}

/** Reads the original output of a verification. Rejects with `snapshot` if the task states something else. */
export async function recordedChecks(
  { tasks }: HistoryDependencies,
  task: Task,
  run: Verification,
): Promise<Check[]> {
  const record = await tasks.read(task, `checks/${run.id}`, run.record_digest);
  if (!matchesRecord(run, record)) throw new ApplicationError('snapshot');
  return record.checks;
}

async function recordedPatch(
  { tasks }: HistoryDependencies,
  task: Task,
  { candidate_id: candidate = '', digest: version }: Recollection,
): Promise<string> {
  if (candidate === '') {
    throw new ApplicationError(
      'action',
      'この記録に対応する差分はありません。総合判断か検証の番号を指定してください',
    );
  }
  const { patch } = await tasks.read(task, `version/${candidate}`, version);
  return patch;
}

/**
 * One damaged record does not hide the others. Every page names all records
 * that could not be confirmed, because nobody can tell whether they match.
 */
async function search(
  deps: HistoryDependencies,
  task: Task,
  { query, offset }: { query: string; offset: number },
  signal: AbortSignal | undefined,
): Promise<Journal> {
  const journal = heading(task);
  const unavailable: string[] = [];
  let matched = 0;
  for (const source of sources(deps, task)) {
    signal?.throwIfAborted();
    const loaded = await confirmed(() => source.load());
    if (loaded === undefined) unavailable.push(source.ref);
    for (const record of loaded ?? []) {
      const entry = await confirmed(() => annotated(deps, task, record));
      if (entry === undefined) {
        unavailable.push(record.ref);
        continue;
      }
      const text = excerpt(entry, query);
      if (text === undefined) continue;
      matched += 1;
      if (matched > offset + pageSize) journal.next = offset + pageSize;
      else if (matched > offset) journal.entries.push(summary(entry, text));
    }
  }
  signal?.throwIfAborted();
  if (unavailable.length > 0) journal.unavailable = unavailable;
  return journal;
}

/** Undefined if the evidence is missing or differs. A failed connection says nothing about it. */
async function confirmed<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (isApplicationError(error, 'snapshot')) return undefined;
    throw error;
  }
}

function heading(task: Task): Journal {
  const { id, base, revision, input, context_digest, context_versions, settings_revision } = task;
  const { project, context, backend, environment } = input;
  return {
    id,
    project,
    base,
    revision,
    context,
    context_digest,
    context_versions,
    settings_revision,
    backend,
    environment,
    provisional: provisionalFields(task),
    entries: [],
  };
}

/**
 * Until an agent has chosen, the task holds the values of the first candidate.
 * They are no result, also if the choice has failed.
 */
function provisionalFields({ definition, environment, stage }: Task): Journal['provisional'] {
  if (environment === undefined || stage !== 'choose') return undefined;
  // The rules of a registered project never depend on the choice.
  return definition === undefined ? ['environment', 'context'] : ['environment'];
}

/** Adds what people noted later. A note that differs from its original makes the record unavailable. */
async function annotated(
  { tasks }: HistoryDependencies,
  task: Task,
  entry: Recollection,
): Promise<Recollection> {
  const notes = (task.feedback ?? []).filter(({ ref }) => ref === entry.ref);
  for (const note of notes) await tasks.confirm(task, `feedback/${note.revision}`, digest(note));
  return notes.length === 0 ? entry : { ...entry, notes };
}

/** What a list shows of a record. */
function summary(entry: Recollection, text: string): Recollection {
  const short: Recollection = { ...entry, text, excerpt: text !== entry.text };
  delete short.criteria;
  delete short.command;
  const note = entry.notes?.at(-1);
  if (note !== undefined) short.notes = [{ ...note, reason: '' }];
  return short;
}

/** Every record of the task by kind, the latest of a kind first. */
function sources(deps: HistoryDependencies, task: Task): Source[] {
  return [
    ...agreement(task),
    ...amendments(deps, task),
    ...answers(task),
    ...schedules(deps, task),
    ...decisions(deps, task),
    ...verifications(deps, task),
  ];
}

/** The task itself is the original of these records. */
function stated(entry: Recollection): Source {
  return { ref: entry.ref, load: async () => [entry] };
}

function agreement({ input, brief, amendments: changes = [] }: Task): Source[] {
  const past = changes.length > 0;
  const { title, request: text, criteria } = input;
  const request = stated({ ref: 'request', kind: 'request', title, revision: 1, past, text, criteria });
  if (brief === undefined) return [request];

  const lines = [brief.goal, '【方針】', ...brief.approach];
  if (brief.excludes.length > 0) lines.push('【対象外】', ...brief.excludes);
  if (brief.question !== '') lines.push('【確認事項】', brief.question);
  const proposal = stated({
    ref: 'brief',
    kind: 'brief',
    title: '開発提案',
    past,
    text: lines.join('\n'),
    criteria: brief.criteria,
  });
  return [request, proposal];
}

function amendments({ tasks }: HistoryDependencies, task: Task): Source[] {
  const changes = task.amendments ?? [];
  const all = changes.map((change, i): Source => {
    const { revision, number, before = '', after } = change;
    const ref = `amend-${revision}`;
    return {
      ref,
      async load() {
        await tasks.confirm(task, `amendment/${revision}`, digest(change));
        const past = changes.slice(i + 1).some((later) => later.number === number);
        const text = before === '' ? after : `${before}\n↓\n${after}`;
        return [{ ref, kind: 'amend', title: `条件 ${number} の訂正`, revision, past, text }];
      },
    };
  });
  return all.reverse();
}

function answers({ answers: given = {} }: Task): Source[] {
  return Object.entries(given)
    .sort(([a, { revision: x = 0 }], [b, { revision: y = 0 }]) => y - x || (a < b ? -1 : 1))
    .map(([key, { question, answer, revision }]) =>
      stated({
        ref: `answer-${key}`,
        kind: 'answer',
        title: '回答・補足',
        revision,
        text: question === '' ? answer : `${question}\n${answer}`,
      }),
    );
}

function schedules({ tasks }: HistoryDependencies, task: Task): Source[] {
  const all = (task.schedules ?? []).map((record): Source => {
    const { id, revision, trigger, schedule } = record;
    const ref = `schedule-${revision}`;
    return {
      ref,
      async load() {
        await tasks.confirm(task, `schedule/${id}`, digest(record));
        const past = revision < amendmentRevision(task.amendments);
        const steps = schedule.groups.map((group) => group.join(' / '));
        const text = [trigger, schedule.reason, ...steps].join('\n');
        return [{ ref, kind: 'schedule', title: '再計画', revision, past, text }];
      },
    };
  });
  return all.reverse();
}

function decisions({ tasks }: HistoryDependencies, task: Task): Source[] {
  const records = task.decisions ?? [];
  const all = records.map((record, i): Source => {
    const number = i + 1;
    const ref = decisionRef(number);
    const { id, candidate_id, digest: version, conditions_revision, judgment } = record;
    return {
      ref,
      async load() {
        await tasks.confirm(task, `decision/${id}`, digest(record));
        return [
          {
            ref,
            kind: 'decision',
            title: `総合判断 ${number}\u3000${judgment.verdict}`,
            past: number < records.length || currentJudgment(task) === undefined,
            text: decisionText(record),
            criteria: agreedCriteria(task, conditions_revision),
            conditions_revision,
            candidate_id,
            digest: version,
          },
        ];
      },
    };
  });
  return all.reverse();
}

function verifications(deps: HistoryDependencies, task: Task): Source[] {
  const runs = task.verifications ?? [];
  const all = runs.map((run, i): Source => {
    const { revision, candidate_id, digest: version, conditions_revision, image, pin_digest } = run;
    return {
      ref: `check-${revision}`,
      numbered: true,
      async load() {
        const checks = await recordedChecks(deps, task, run);
        const criteria = agreedCriteria(task, conditions_revision);
        const past =
          i + 1 < runs.length ||
          candidate_id !== task.candidate?.id ||
          (conditions_revision ?? 0) !== amendmentRevision(task.amendments);
        return checks.map(({ command, exit, output, truncated }, position): Recollection => {
          const number = position + 1;
          return {
            ref: checkRef(revision, number),
            kind: 'check',
            title: `検証 ${number}\u3000${exit === 0 ? '成功' : '失敗'}`,
            revision,
            past,
            text: output,
            criteria,
            conditions_revision,
            candidate_id,
            digest: version,
            image,
            pin_digest,
            command,
            exit,
            truncated,
            diagnostic: failureDiagnostic(run, number),
            match: field(run.matches ?? {}, String(number)),
          };
        });
      },
    };
  });
  return all.reverse();
}

/** The criteria that applied to a record. The current ones never stand in for them. */
function agreedCriteria(task: Task, revision = 0): string[] {
  const criteria = criteriaAt(task, revision);
  if (criteria === undefined) throw new ApplicationError('snapshot');
  return criteria;
}

/** The ruling, the repair that it authorized, and every signal with its answer. */
function decisionText(record: DecisionRecord): string {
  const { judgment, reports } = record;
  const parts = [judgment.action, repairText(record)].filter((part) => part !== '');
  const ordered = Object.entries(reports).sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [lens, { summary: outcome, signals }] of ordered) {
    const lines = [`${lens}\u3000${outcome}`];
    for (const { ref, use, reason } of judgment.responses) {
      const signal = field(signals, ref);
      if (signal === undefined) continue;
      lines.push(`${ref}${place(lens, signal)}`, signal.fact, signal.impact);
      if (signal.uncertainty !== '') lines.push(signal.uncertainty);
      lines.push(`${use}\u3000${reason}`);
    }
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

function place(lens: string, { file, line }: Signal): string {
  // A measurement concerns an operation, and an earlier problem cites a decision.
  if (file === '') return '';
  return lens === ControllerReport.earlier ? `\u3000${file} の修正 ${line}` : `\u3000${file} ${line} 行`;
}

/**
 * The part of a record around the first match, or its beginning without a
 * query. Undefined if nothing matches. The query must already be folded.
 */
function excerpt(entry: Recollection, query: string): string | undefined {
  if (query === '') return shorten(collapse(entry.text), 160);
  const { text, title, ref, command = [], criteria = [], diagnostic = '', notes = [] } = entry;
  const fields = [text, title, ref, command.join(' '), criteria.join('\n'), diagnostic, entry.digest ?? ''];
  for (const content of [...fields, ...notes.map(({ reason }) => reason)]) {
    const folded = fold(content);
    let rest = folded.join('').indexOf(query);
    if (rest < 0) continue;
    const position = folded.findIndex((character) => (rest -= character.length) < 0);
    const start = Math.max(0, position - 48);
    const tail = collapse([...content].slice(start).join(''));
    return shorten(`${start > 0 ? '…' : ''}${tail}`, Math.max(160, [...query].length + 64));
  }
  return undefined;
}

/** Ignores case one character at a time. The lower case of a whole text can have another length. */
function fold(text: string): string[] {
  return Array.from(text, (character) => character.toLowerCase());
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
