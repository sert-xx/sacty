'use client';

import { Search } from 'lucide-react';
import { type FormEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Api } from '@/lib/api';
import { say, type Text, text } from '@/lib/locale';
import { type CorrectionPath, correctionPath } from '@/lib/publication';
import { recipientNote } from '@/lib/recipients';
import type { Catalog, FeedbackMode, Journal, RecallQuery, Recollection, Task } from '@/lib/types';
import {
  type CarriedScope,
  carriedScope,
  decisionSource,
  type Failure,
  failureText,
  feedbackHelp,
  feedbackName,
  isConflict,
  recordFacts,
  recordLabels,
} from './model';
import {
  Bullets,
  Code,
  ErrorText,
  Facts,
  Field,
  Fold,
  Hint,
  Prose,
  Section,
  selectClass,
  TextButton,
  useOperation,
} from './parts';
import { lookUp, requestStudy, sendFeedback } from './requests';
import type { ProposalSource } from './types';

interface Results {
  query: string;
  offset: number;
  journal: Journal;
}

export interface Records {
  query: string;
  setQuery: (value: string) => void;
  results: Results | null;
  record: Journal | null;
  busy: boolean;
  error: string;
  search: (query: string, offset?: number) => Promise<void>;
  open: (task: string, ref: string, diff?: boolean) => Promise<void>;
  reload: () => Promise<void>;
  back: () => void;
  studyKey: (task: string, ref: string) => string;
}

/** 検索と原文は画面の再取得とは別に持ち、入力中の追記や読みかけの記録を消さない。 */
export function useRecords(api: Api, task: string): Records {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const [record, setRecord] = useState<Journal | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const ticket = useRef(0);
  const shown = useRef<{ task: string; lookup: RecallQuery } | null>(null);
  const keys = useRef(new Map<string, string>());

  // 遅れて届いた以前の応答で、後から開いた記録を上書きしない。
  const load = async (owner: string, lookup: RecallQuery, apply: (journal: Journal) => void) => {
    const current = ++ticket.current;
    setBusy(true);
    setFailure(null);
    try {
      const journal = await lookUp(api, owner, lookup);
      if (ticket.current === current) apply(journal);
    } catch (cause) {
      if (ticket.current === current) setFailure({ cause });
    } finally {
      if (ticket.current === current) setBusy(false);
    }
  };
  const leave = () => {
    shown.current = null;
    setRecord(null);
  };
  const search = (text: string, offset = 0) =>
    load(task, { query: text, offset }, (journal) => {
      setResults({ query: text, offset, journal });
      leave();
    });

  return {
    query,
    setQuery,
    results,
    record,
    busy,
    error: failureText(failure),
    search,
    open(owner, ref, diff = false) {
      const lookup: RecallQuery = diff ? { ref, diff } : { ref };
      return load(owner, lookup, (journal) => {
        shown.current = { task: owner, lookup };
        setRecord(journal);
      });
    },
    async reload() {
      const target = shown.current;
      if (target) await load(target.task, target.lookup, setRecord);
    },
    back() {
      ticket.current++;
      setBusy(false);
      setFailure(null);
      leave();
      if (!results) return;
      // 追記した直後の一覧にも、最新の状態を出す。
      setQuery(results.query);
      void search(results.query, results.offset);
    },
    studyKey(owner, ref) {
      const name = `${owner} ${ref}`;
      const key = keys.current.get(name) ?? crypto.randomUUID();
      keys.current.set(name, key);
      return key;
    },
  };
}

interface Shared {
  api: Api;
  records: Records;
  /** 新しい依頼を受け取り得る AI。 */
  recipients: Catalog['recipients'];
  notify: (message: Text | string) => void;
  refresh: () => void;
  select: (id: string) => void;
}

interface Opened {
  journal: Journal;
  entry: Recollection;
}

function FeedbackForm({
  api,
  records,
  notify,
  refresh,
  journal,
  entry,
  modes,
  carries,
  path,
}: Shared &
  Opened & {
    modes: [FeedbackMode, ...FeedbackMode[]];
    carries: CarriedScope | undefined;
    path: CorrectionPath | undefined;
  }) {
  const operation = useOperation();
  const [chosen, setChosen] = useState<string>(modes[0]);
  const [reason, setReason] = useState('');
  const [conflict, setConflict] = useState(false);
  const mode = modes.find((name) => name === chosen) ?? modes[0];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void operation.run(async () => {
      setConflict(false);
      try {
        await sendFeedback(api, journal, entry.ref, mode, reason);
      } catch (error) {
        if (isConflict(error)) setConflict(true);
        throw error;
      }
      setReason('');
      notify(text('記録に追記しました', 'Note added to the record'));
      refresh();
      if (operation.mounted()) await records.reload();
    });
  };
  const reread = () =>
    void operation.run(async () => {
      setConflict(false);
      refresh();
      await records.reload();
    });
  return (
    <Fold summary={say('この記録に追記', 'Add a note to this record')}>
      <form autoComplete="off" onSubmit={submit} className="space-y-3">
        <fieldset disabled={operation.busy} className="min-w-0 space-y-3">
          <Field label={say('操作', 'Action')} hint={feedbackHelp(mode, carries, path)}>
            {(props) => (
              <select
                {...props}
                className={selectClass}
                value={mode}
                onChange={(event) => setChosen(event.target.value)}
              >
                {modes.map((name) => (
                  <option key={name} value={name}>
                    {feedbackName(name)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={say('理由', 'Reason')}>
            {(props) => (
              <Input
                {...props}
                required
                maxLength={480}
                autoComplete="off"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            )}
          </Field>
        </fieldset>
        <ErrorText>{operation.error}</ErrorText>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline" disabled={operation.busy}>
            {operation.busy ? say('処理中…', 'Working…') : say('追記を保存', 'Save note')}
          </Button>
          {conflict && (
            <Button variant="ghost" disabled={operation.busy} onClick={reread}>
              {say('入力を残して読み直す', 'Reload and keep my input')}
            </Button>
          )}
        </div>
      </form>
    </Fold>
  );
}

export function StudyForm({
  api,
  records,
  recipients,
  notify,
  refresh,
  select,
  journal,
  entry,
  initialNote = '',
}: Shared & Opened & { initialNote?: string }) {
  const operation = useOperation();
  const [note, setNote] = useState(initialNote);
  // 知識案は今の設定で動く。元の依頼がデモでも、実際の AI に送ることがある。
  const receiving = recipientNote(recipients);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void operation.run(async () => {
      const key = records.studyKey(journal.id, entry.ref);
      try {
        const created = await requestStudy(api, journal, entry.ref, note, key, recipients);
        notify(text('知識案を依頼しました', 'Knowledge proposal requested'));
        if (operation.mounted()) select(created.id);
        refresh();
      } catch (error) {
        // 記録の版と AI の送信先だけを取り直す。key は変えず、受付済みなら同じ依頼として扱う。
        if (isConflict(error)) {
          refresh();
          if (operation.mounted()) await records.reload();
        }
        throw error;
      }
    });
  };
  return (
    <Fold summary={say('再発防止の知識案を依頼', 'Request a knowledge proposal to prevent recurrence')}>
      <Prose>
        {say(
          `下の抜粋、当時の条件、試作 ${journal.study_trial} を使って調査します。試作はこの記録より後に作られた場合があります。Git への提案は別の操作です。`,
          `The research uses the excerpt below, the conditions at that time, and prototype ${journal.study_trial}. The prototype may have been made after this record. Proposing to Git is a separate step.`,
        )}
      </Prose>
      <blockquote className="border-l-2 pl-3 whitespace-pre-wrap wrap-anywhere">
        {journal.study_quote}
      </blockquote>
      <form autoComplete="off" onSubmit={submit} className="space-y-3">
        <fieldset disabled={operation.busy} className="min-w-0">
          <Field label={say('後日確認したこと（任意）', 'What you found later (optional)')}>
            {(props) => (
              <Input
                {...props}
                maxLength={480}
                autoComplete="off"
                placeholder={say('テストで見落としたことなど', 'For example, something the tests missed')}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
        </fieldset>
        {receiving ? <Hint>{receiving}</Hint> : null}
        <ErrorText>{operation.error}</ErrorText>
        <Button type="submit" disabled={operation.busy}>
          {operation.busy ? say('処理中…', 'Working…') : say('知識案を依頼', 'Request knowledge proposal')}
        </Button>
      </form>
    </Fold>
  );
}

function RecordView({
  journal,
  entry,
  task,
  manage,
  onBack,
  onPropose,
  ...shared
}: Shared &
  Opened & {
    task: Task;
    manage: boolean;
    onBack: () => void;
    onPropose: (source: ProposalSource) => void;
  }) {
  const { records, select } = shared;
  const heading = useRef<HTMLHeadingElement>(null);
  // 一覧の行が消えるため、読み上げと操作の位置を原文へ移す。
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const own = journal.id === task.id;
  const [first, ...rest] = entry.actions ?? [];
  const proposal = manage ? decisionSource(journal, entry.ref) : null;
  const { match } = entry;
  const body = entry.text || say('（本文なし）', '(no text)');
  return (
    <article className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onBack}>
          {records.results
            ? say('検索結果に戻る', 'Back to search results')
            : say('記録の検索に戻る', 'Back to record search')}
        </Button>
        {!own && (
          <Button size="sm" variant="outline" onClick={() => select(journal.id)}>
            {say('元の依頼を開く', 'Open original task')}
          </Button>
        )}
      </div>
      {!own && (
        <Hint>
          {say(
            `別の依頼 ${journal.id.slice(0, 8)} の記録です。`,
            `This record belongs to another task, ${journal.id.slice(0, 8)}.`,
          )}
        </Hint>
      )}
      <div>
        <Hint>{recordLabels(entry)}</Hint>
        <h3 ref={heading} tabIndex={-1} className="scroll-mt-4 text-base wrap-anywhere">
          {entry.title}
        </h3>
        {entry.command && (
          <Hint>
            {say('終了コード', 'Exit code')} {entry.exit ?? say('不明', 'unknown')}
          </Hint>
        )}
      </div>
      {entry.command ? <Code label={say('検証の出力', 'Check output')}>{body}</Code> : <Prose>{body}</Prose>}
      {match && (
        <div className="space-y-1">
          <Hint>
            {say(
              '検証時に一致した記録があります。原因は未確認です。',
              'A matching record was found during the check. The cause is not confirmed.',
            )}
          </Hint>
          <TextButton onClick={() => void records.open(match.task, match.ref)}>
            {say('以前の依頼の原文を開く', 'Open the original record from the earlier task')}
          </TextButton>
        </div>
      )}
      {entry.notes?.length ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">
            {say('当時の判定に対する追記', 'Notes on the original decision')}
          </h4>
          <Facts
            rows={entry.notes.map((note) => [`r${note.revision} · ${feedbackName(note.mode)}`, note.reason])}
          />
        </div>
      ) : null}
      {first && (
        <FeedbackForm
          {...shared}
          journal={journal}
          entry={entry}
          modes={[first, ...rest]}
          carries={own ? carriedScope(task) : undefined}
          path={own ? correctionPath(task) : undefined}
        />
      )}
      {journal.study_trial && <StudyForm {...shared} journal={journal} entry={entry} />}
      {proposal && (
        <Button variant="outline" onClick={() => onPropose(proposal)}>
          {say('この決定を Git で共有する案を作る', 'Draft a proposal to share this decision in Git')}
        </Button>
      )}
      {entry.criteria?.length ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">{say('記録時の条件', 'Conditions when recorded')}</h4>
          <Bullets ordered items={entry.criteria} />
        </div>
      ) : null}
      <Fold summary={say('記録時の環境と版', 'Environment and versions when recorded')}>
        <Facts rows={recordFacts(journal, entry)} />
      </Fold>
      {entry.candidate_id &&
        (journal.diff ? (
          <div className="space-y-2">
            <h4 className="text-sm font-semibold">
              {say('当時の差分（確認用）', 'Diff at that time (for review)')}
            </h4>
            <Code label={say('当時の差分', 'Diff at that time')}>{journal.diff}</Code>
          </div>
        ) : (
          <TextButton disabled={records.busy} onClick={() => void records.open(journal.id, entry.ref, true)}>
            {say('当時の差分を確認', 'View diff at that time')}
          </TextButton>
        ))}
    </article>
  );
}

function ResultList({ records, results, task }: { records: Records; results: Results; task: string }) {
  const { journal, offset, query } = results;
  const { next } = journal;
  return (
    <div className="space-y-3">
      {journal.unavailable?.length ? (
        <Hint>
          {say('照合できなかった記録があります。', 'Some records could not be verified: ')}
          {journal.unavailable.join(say('、', ', '))}
        </Hint>
      ) : null}
      {journal.entries.length ? (
        <ul className="divide-y">
          {journal.entries.map((entry) => (
            <li key={entry.ref}>
              <button
                type="button"
                onClick={() => void records.open(task, entry.ref)}
                className="block w-full rounded-md px-2 py-2.5 text-left text-sm hover:bg-muted"
              >
                <span className="block text-xs wrap-anywhere text-muted-foreground">{recordLabels(entry)}</span>
                <span className="block font-medium wrap-anywhere">{entry.title}</span>
                <span className="block wrap-anywhere text-muted-foreground">{entry.text}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Hint>{say('一致する記録はありません。', 'No matching records.')}</Hint>
      )}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {offset > 0 && (
          <Button size="sm" variant="ghost" disabled={records.busy} onClick={() => void records.search(query)}>
            {say('先頭へ', 'Back to first')}
          </Button>
        )}
        {next ? (
          <Button
            size="sm"
            variant="outline"
            disabled={records.busy}
            onClick={() => void records.search(query, next)}
          >
            {say('続きを表示', 'Show more')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function RecordsSection({
  task,
  anchor,
  manage,
  onPropose,
  ...shared
}: Shared & {
  task: Task;
  anchor: RefObject<HTMLDivElement | null>;
  manage: boolean;
  onPropose: (source: ProposalSource) => void;
}) {
  const { records } = shared;
  const { record, results } = records;
  const entry = record?.entries[0];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void records.search(records.query);
  };
  const back = () => {
    anchor.current?.focus();
    records.back();
  };
  return (
    <Section title={say('過去の判断と根拠を検索', 'Search past decisions and evidence')}>
      <form role="search" autoComplete="off" onSubmit={submit}>
        <Field
          label={say('この依頼の記録', 'Records of this task')}
          hint={say(
            '要求、回答、条件の訂正、判断、検証の原文を探します。空欄なら全件を表示します。',
            'Searches the original text of requests, answers, corrected conditions, decisions, and checks. Leave it empty to show everything.',
          )}
        >
          {(props) => (
            <div className="flex gap-2">
              <Input
                {...props}
                type="search"
                maxLength={300}
                placeholder={say('条件、判断の理由、エラーなど', 'Condition, reason for a decision, error…')}
                value={records.query}
                onChange={(event) => records.setQuery(event.target.value)}
              />
              <Button type="submit" variant="outline">
                <Search aria-hidden="true" />
                {say('検索', 'Search')}
              </Button>
            </div>
          )}
        </Field>
      </form>
      <div ref={anchor} tabIndex={-1} aria-busy={records.busy} className="scroll-mt-32 space-y-3">
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {records.busy ? say('記録を読み込んでいます…', 'Loading records…') : ''}
        </p>
        <ErrorText>{records.error}</ErrorText>
        {record && entry ? (
          <RecordView
            {...shared}
            key={`${record.id} ${entry.ref}`}
            journal={record}
            entry={entry}
            task={task}
            manage={manage}
            onBack={back}
            onPropose={onPropose}
          />
        ) : (
          results && <ResultList records={records} results={results} task={task.id} />
        )}
      </div>
    </Section>
  );
}
