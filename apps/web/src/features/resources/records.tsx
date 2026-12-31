'use client';

import { Search } from 'lucide-react';
import { type FormEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Api } from '@/lib/api';
import { type CorrectionPath, correctionPath } from '@/lib/publication';
import { recipientNote } from '@/lib/recipients';
import type { Catalog, FeedbackMode, Journal, RecallQuery, Recollection, Task } from '@/lib/types';
import {
  type CarriedScope,
  carriedScope,
  decisionSource,
  feedbackHelp,
  feedbackName,
  isConflict,
  messageOf,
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
  const [error, setError] = useState('');
  const ticket = useRef(0);
  const shown = useRef<{ task: string; lookup: RecallQuery } | null>(null);
  const keys = useRef(new Map<string, string>());

  // 遅れて届いた以前の応答で、後から開いた記録を上書きしない。
  const load = async (owner: string, lookup: RecallQuery, apply: (journal: Journal) => void) => {
    const current = ++ticket.current;
    setBusy(true);
    setError('');
    try {
      const journal = await lookUp(api, owner, lookup);
      if (ticket.current === current) apply(journal);
    } catch (failure) {
      if (ticket.current === current) setError(messageOf(failure));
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
    error,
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
      setError('');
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
  notify: (message: string) => void;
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
      notify('記録に追記しました');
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
    <Fold summary="この記録に追記">
      <form autoComplete="off" onSubmit={submit} className="space-y-3">
        <fieldset disabled={operation.busy} className="min-w-0 space-y-3">
          <Field label="操作" hint={feedbackHelp(mode, carries, path)}>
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
          <Field label="理由">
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
            {operation.busy ? '処理中…' : '追記を保存'}
          </Button>
          {conflict && (
            <Button variant="ghost" disabled={operation.busy} onClick={reread}>
              入力を残して読み直す
            </Button>
          )}
        </div>
      </form>
    </Fold>
  );
}

function StudyForm({ api, records, recipients, notify, refresh, select, journal, entry }: Shared & Opened) {
  const operation = useOperation();
  const [note, setNote] = useState('');
  // 知識案は今の設定で動く。元の依頼がデモでも、実際の AI に送ることがある。
  const receiving = recipientNote(recipients);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void operation.run(async () => {
      const key = records.studyKey(journal.id, entry.ref);
      try {
        const created = await requestStudy(api, journal, entry.ref, note, key, recipients);
        notify('知識案を依頼しました');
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
    <Fold summary="再発防止の知識案を依頼">
      <Prose>
        {`下の抜粋、当時の条件、試作 ${journal.study_trial} を使って調査します。試作はこの記録より後に作られた場合があります。Git への提案は別の操作です。`}
      </Prose>
      <blockquote className="border-l-2 pl-3 whitespace-pre-wrap wrap-anywhere">
        {journal.study_quote}
      </blockquote>
      <form autoComplete="off" onSubmit={submit} className="space-y-3">
        <fieldset disabled={operation.busy} className="min-w-0">
          <Field label="後日確認したこと（任意）">
            {(props) => (
              <Input
                {...props}
                maxLength={480}
                autoComplete="off"
                placeholder="テストで見落としたことなど"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
        </fieldset>
        {receiving ? <Hint>{receiving}</Hint> : null}
        <ErrorText>{operation.error}</ErrorText>
        <Button type="submit" disabled={operation.busy}>
          {operation.busy ? '処理中…' : '知識案を依頼'}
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
  return (
    <article className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onBack}>
          {records.results ? '検索結果に戻る' : '記録の検索に戻る'}
        </Button>
        {!own && (
          <Button size="sm" variant="outline" onClick={() => select(journal.id)}>
            元の依頼を開く
          </Button>
        )}
      </div>
      {!own && <Hint>別の依頼 {journal.id.slice(0, 8)} の記録です。</Hint>}
      <div>
        <Hint>{recordLabels(entry)}</Hint>
        <h3 ref={heading} tabIndex={-1} className="scroll-mt-4 text-base wrap-anywhere">
          {entry.title}
        </h3>
        {entry.command && <Hint>終了コード {entry.exit ?? '不明'}</Hint>}
      </div>
      {entry.command ? (
        <Code label="検証の出力">{entry.text || '（本文なし）'}</Code>
      ) : (
        <Prose>{entry.text || '（本文なし）'}</Prose>
      )}
      {match && (
        <div className="space-y-1">
          <Hint>検証時に一致した記録があります。原因は未確認です。</Hint>
          <TextButton onClick={() => void records.open(match.task, match.ref)}>
            以前の依頼の原文を開く
          </TextButton>
        </div>
      )}
      {entry.notes?.length ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">当時の判定に対する追記</h4>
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
          この決定を Git で共有する案を作る
        </Button>
      )}
      {entry.criteria?.length ? (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">記録時の条件</h4>
          <Bullets ordered items={entry.criteria} />
        </div>
      ) : null}
      <Fold summary="記録時の環境と版">
        <Facts rows={recordFacts(journal, entry)} />
      </Fold>
      {entry.candidate_id &&
        (journal.diff ? (
          <div className="space-y-2">
            <h4 className="text-sm font-semibold">当時の差分（確認用）</h4>
            <Code label="当時の差分">{journal.diff}</Code>
          </div>
        ) : (
          <TextButton disabled={records.busy} onClick={() => void records.open(journal.id, entry.ref, true)}>
            当時の差分を確認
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
        <Hint>照合できなかった記録があります。{journal.unavailable.join('、')}</Hint>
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
        <Hint>一致する記録はありません。</Hint>
      )}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {offset > 0 && (
          <Button size="sm" variant="ghost" disabled={records.busy} onClick={() => void records.search(query)}>
            先頭へ
          </Button>
        )}
        {next ? (
          <Button
            size="sm"
            variant="outline"
            disabled={records.busy}
            onClick={() => void records.search(query, next)}
          >
            続きを表示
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
    <Section title="過去の判断と根拠を検索">
      <form role="search" autoComplete="off" onSubmit={submit}>
        <Field
          label="この依頼の記録"
          hint="要求、回答、条件の訂正、判断、検証の原文を探します。空欄なら全件を表示します。"
        >
          {(props) => (
            <div className="flex gap-2">
              <Input
                {...props}
                type="search"
                maxLength={300}
                placeholder="条件、判断の理由、エラーなど"
                value={records.query}
                onChange={(event) => records.setQuery(event.target.value)}
              />
              <Button type="submit" variant="outline">
                <Search aria-hidden="true" />
                検索
              </Button>
            </div>
          )}
        </Field>
      </form>
      <div ref={anchor} tabIndex={-1} aria-busy={records.busy} className="scroll-mt-32 space-y-3">
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {records.busy ? '記録を読み込んでいます…' : ''}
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
