'use client';

import { useEffect, useState } from 'react';
import type { ProjectPreview } from '@/lib/types';
import { type ContextApi, describeFailure, type Failure, readPreview } from './requests';

interface Settled {
  key: string;
  preview?: ProjectPreview;
  failure?: Failure;
}

export interface PreviewLook {
  preview?: ProjectPreview;
  error?: string;
  loading: boolean;
  reload: () => void;
}

interface Wish {
  project: string;
  active: boolean;
  /** 運用者向けの操作で、前に読んだ内容が古くなり得るたびに進む。 */
  version: number;
  attempt: number;
}

/** 今の内容として見せてよい結果と、Git を読み始めるか。 */
export function judgePreview(settled: Settled | null, { active, attempt, project, version }: Wish) {
  const key = JSON.stringify([project, version, attempt]);
  // 選び直しや操作の直後に、前に読んだ内容を今の内容として見せない。
  const current = settled?.key === key ? settled : null;
  return { key, current, wanted: active && project !== '' && !current };
}

/**
 * 選んだ 1 件だけを Git から読む。project が空なら何も読まない。
 * active でない間は読み始めず、読み終えた内容は残して、表示を行き来するたびに Git を読まない。
 * active でない間に version が何度進んでも、次に見せるときに 1 度だけ読む。
 */
export function usePreview(api: ContextApi, project: string, active: boolean, version: number): PreviewLook {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled | null>(null);
  const { current, key, wanted } = judgePreview(settled, { active, attempt, project, version });

  useEffect(() => {
    if (!wanted) return;
    const request = new AbortController();
    readPreview(api, project, request.signal).then(
      (preview) => {
        if (!request.signal.aborted) setSettled({ key, preview });
      },
      (error: unknown) => {
        if (!request.signal.aborted) setSettled({ key, failure: describeFailure(error, 'read') });
      },
    );
    return () => request.abort();
  }, [api, key, project, wanted]);

  return {
    preview: current?.preview,
    error: current?.failure?.message,
    loading: project !== '' && !current,
    reload: () => setAttempt((count) => count + 1),
  };
}
