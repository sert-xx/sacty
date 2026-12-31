'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { read, say } from '@/lib/locale';

/** 失敗は原因のまま持ち、文には描画のたびに直す。表示中に言語を替えても、読み直さずに追従する。 */
type Settled<T> = { key: string; data: T } | { key: string; cause: unknown };

export interface Loaded<T> {
  data?: T;
  error?: string;
  loading: boolean;
  retry: () => void;
}

export function messageOf(cause: unknown): string {
  if (cause instanceof ApiError && cause.text) return read(cause.text);
  return cause instanceof Error && cause.message
    ? cause.message
    : say('読み込めませんでした。', 'Could not load.');
}

// key が変わると前の結果を捨てる。遅れて届いた別の版の応答は表示しない。
export function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [settled, setSettled] = useState<Settled<T>>();
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  const request = key === null ? null : `${key}#${attempt}`;

  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    if (request === null) return;
    const controller = new AbortController();
    latest.current(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setSettled({ key: request, data });
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) setSettled({ key: request, cause });
      },
    );
    return () => controller.abort();
  }, [request]);

  const current = settled && settled.key === request ? settled : undefined;
  return {
    data: current && 'data' in current ? current.data : undefined,
    error: current && 'cause' in current ? messageOf(current.cause) : undefined,
    loading: request !== null && !current,
    retry: () => setAttempt((n) => n + 1),
  };
}
