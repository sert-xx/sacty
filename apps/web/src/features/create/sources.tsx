'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
import { splitTasks } from '@/lib/tasks';
import type { Catalog, DamagedTask, Detail, TaskRow } from '@/lib/types';
import {
  continuedMode,
  describeRef,
  type Draft,
  editionOfRef,
  messageOf,
  ownerOf,
  type Plan,
  type Problem,
  selectable,
  titleOfRef,
} from './draft';
import { selectClass } from './fields';

/**
 * 選んであるのに、今の設定では渡せない参照。統括が外れると送る内容に入らないので、本人が外すまで送らない。
 * 作業環境の確認では、もともと参照を送らない。
 */
export function lostRefs(
  { orchestrator }: Pick<Catalog, 'orchestrator'>,
  { refs }: Pick<Draft, 'refs'>,
  { preparing }: Pick<Plan, 'preparing'>,
): string[] {
  return orchestrator || preparing ? [] : refs;
}

export function checkRefs(lost: string[]): Problem | null {
  if (!lost.length) return null;
  return {
    field: 'refs',
    // 案内を出したまま言語を切り替えても追従するよう、文は読むたびに作る。
    get message() {
      return say(
        '参照する成果は、今の設定では使えません。「参照を外して続ける」を選んでから、もう一度「依頼する」を押してください。',
        'The referenced results cannot be used with the current settings. Select “Remove references and continue”, then select “Submit task” again.',
      );
    },
  };
}

interface Loaded {
  rows: TaskRow[];
  project: string;
  /** 最初の参照元に合う種類の初期値。決めないときは空文字列。 */
  mode: string;
  /** 読めなかった原因。描画のたびに文にして、言語の切り替えに追従する。 */
  failure?: { cause: unknown };
}

export interface Sources extends Omit<Loaded, 'failure'> {
  error: string;
  loading: boolean;
  reload: () => void;
}

/** 参照できる成果と、最初の参照元が属するプロジェクトを読み込む。 */
export function useSources(api: Api, first: string, enabled: boolean): Sources {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const owner = ownerOf(first);

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    const { signal } = request;
    const load = async (): Promise<Loaded> => {
      const { rows } = splitTasks(await api.get<(TaskRow | DamagedTask)[]>('/api/tasks', { signal }));
      const row = rows.find(({ id }) => id === owner);
      if (row) return { rows, project: row.project, mode: continuedMode(row, first) };
      if (!owner) return { rows, project: '', mode: '' };
      // 一覧の件数から外れた古い依頼も参照元にできる。
      const { task } = await api.get<Detail>(`/api/tasks/${encodeURIComponent(owner)}`, { signal });
      return { rows, project: task.input.project, mode: continuedMode(task, first) };
    };
    load().then(
      (next) => {
        if (!signal.aborted) setLoaded(next);
      },
      (cause: unknown) => {
        if (!signal.aborted) setLoaded({ rows: [], project: '', mode: '', failure: { cause } });
      },
    );
    return () => request.abort();
  }, [api, first, owner, enabled, attempt]);

  return {
    rows: loaded?.rows ?? [],
    project: loaded?.project ?? '',
    mode: loaded?.mode ?? '',
    error: loaded?.failure ? messageOf(loaded.failure.cause) : '',
    loading: enabled && !loaded,
    reload: () => {
      setLoaded(null);
      setAttempt((count) => count + 1);
    },
  };
}

interface SourcePickerProps {
  sources: Sources;
  project: string;
  refs: string[];
  onChange: (refs: string[]) => void;
}

export function SourcePicker({ sources, project, refs, onChange }: SourcePickerProps) {
  const box = useRef<HTMLDivElement>(null);
  const focus = useRef<number | null>(null);

  // 押したボタンや選択欄が消えても、キーボードの位置を近くに残す。
  useEffect(() => {
    if (focus.current === null) return;
    const buttons = Array.from(box.current?.querySelectorAll<HTMLElement>('[data-remove-source]') ?? []);
    const target = buttons[focus.current] ?? box.current?.querySelector('select') ?? buttons.at(-1);
    focus.current = null;
    target?.focus();
  }, [refs]);

  if (sources.error)
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert" className="min-w-0 wrap-anywhere text-destructive">
          {say(
            `過去の成果を確認できませんでした。${sources.error}`,
            `Earlier results could not be checked. ${sources.error}`,
          )}
        </p>
        <Button variant="outline" size="sm" onClick={sources.reload}>
          {say('もう一度読み込む', 'Load again')}
        </Button>
      </div>
    );
  if (sources.loading)
    return refs.length ? (
      <p role="status" className="text-sm text-muted-foreground">
        {say('参照する成果を確認しています…', 'Checking the referenced results…')}
      </p>
    ) : null;

  const choices = selectable(sources.rows, project, refs);
  if (!refs.length && !choices.length) return null;
  const change = (next: string[], position: number) => {
    focus.current = position;
    onChange(next);
  };
  return (
    <div ref={box} className="min-w-0 space-y-2">
      {refs.length ? (
        <div className="min-w-0 border-l-2 border-border pl-3">
          <p className="text-sm font-medium">{say('参照する成果', 'Referenced results')}</p>
          <ul>
            {refs.map((ref, index) => (
              <li key={ref} className="flex min-w-0 items-start gap-2 text-sm">
                <span className="shrink-0 py-1.5 text-muted-foreground">@{index + 1}</span>
                <span className="min-w-0 flex-1 py-1.5 wrap-anywhere" title={describeRef(sources.rows, ref)}>
                  {/* 省くのは題名だけにし、固定した版はいつも読めるようにする。 */}
                  <span className="line-clamp-3">{titleOfRef(sources.rows, ref)}</span>
                  <span className="block text-xs text-muted-foreground">{editionOfRef(ref)}</span>
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  data-remove-source=""
                  aria-label={say(`@${index + 1} を外す`, `Remove @${index + 1}`)}
                  onClick={() => {
                    const next = refs.filter((value) => value !== ref);
                    change(next, index);
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            {say(
              'ここで選んだ版を固定します。変更や公開の承認は引き継ぎません。',
              'The versions chosen here stay fixed. Approvals to change or publish are not carried over.',
            )}
          </p>
        </div>
      ) : null}
      {choices.length ? (
        <select
          name="add-ref"
          aria-label={say('参照する成果を追加', 'Add a referenced result')}
          className={selectClass}
          value=""
          onChange={(event) => {
            const { value } = event.target;
            if (value) change([...refs, value], refs.length + 1);
          }}
        >
          <option value="">
            {refs.length
              ? say('別の成果を追加', 'Add another result')
              : say('過去の成果を使う（任意）', 'Use an earlier result (optional)')}
          </option>
          {choices.map((ref) => (
            <option key={ref} value={ref}>
              {describeRef(sources.rows, ref)}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}
