'use client';

import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { splitTasks } from '@/lib/tasks';
import type { DamagedTask, Detail, TaskRow } from '@/lib/types';
import { continuedMode, describeRef, editionOfRef, messageOf, ownerOf, selectable, titleOfRef } from './draft';
import { selectClass } from './fields';

interface Loaded {
  rows: TaskRow[];
  project: string;
  /** 最初の参照元に合う種類の初期値。決めないときは空文字列。 */
  mode: string;
  error: string;
}

export interface Sources extends Loaded {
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
      if (row) return { rows, project: row.project, mode: continuedMode(row, first), error: '' };
      if (!owner) return { rows, project: '', mode: '', error: '' };
      // 一覧の件数から外れた古い依頼も参照元にできる。
      const { task } = await api.get<Detail>(`/api/tasks/${encodeURIComponent(owner)}`, { signal });
      return { rows, project: task.input.project, mode: continuedMode(task, first), error: '' };
    };
    load().then(
      (next) => {
        if (!signal.aborted) setLoaded(next);
      },
      (error: unknown) => {
        if (!signal.aborted) setLoaded({ rows: [], project: '', mode: '', error: messageOf(error) });
      },
    );
    return () => request.abort();
  }, [api, first, owner, enabled, attempt]);

  return {
    rows: loaded?.rows ?? [],
    project: loaded?.project ?? '',
    mode: loaded?.mode ?? '',
    error: loaded?.error ?? '',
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
          過去の成果を確認できませんでした。{sources.error}
        </p>
        <Button variant="outline" size="sm" onClick={sources.reload}>
          もう一度読み込む
        </Button>
      </div>
    );
  if (sources.loading)
    return refs.length ? (
      <p role="status" className="text-sm text-muted-foreground">
        参照する成果を確認しています…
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
          <p className="text-sm font-medium">参照する成果</p>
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
                  aria-label={`@${index + 1} を外す`}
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
            ここで選んだ版を固定します。変更や公開の承認は引き継ぎません。
          </p>
        </div>
      ) : null}
      {choices.length ? (
        <select
          name="add-ref"
          aria-label="参照する成果を追加"
          className={selectClass}
          value=""
          onChange={(event) => {
            const { value } = event.target;
            if (value) change([...refs, value], refs.length + 1);
          }}
        >
          <option value="">{refs.length ? '別の成果を追加' : '過去の成果を使う（任意）'}</option>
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
