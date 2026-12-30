'use client';

import { useEffect, useRef, useState } from 'react';

interface Settled<T> {
  key: string;
  data?: T;
  error?: string;
}

export interface Loaded<T> {
  data?: T;
  error?: string;
  loading: boolean;
  retry: () => void;
}

export const messageOf = (cause: unknown): string =>
  cause instanceof Error && cause.message ? cause.message : '読み込めませんでした。';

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
        if (!controller.signal.aborted) setSettled({ key: request, error: messageOf(cause) });
      },
    );
    return () => controller.abort();
  }, [request]);

  const current = settled && settled.key === request ? settled : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: request !== null && !current,
    retry: () => setAttempt((n) => n + 1),
  };
}
