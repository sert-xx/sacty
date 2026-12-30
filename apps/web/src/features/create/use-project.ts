'use client';

import { useEffect, useState } from 'react';
import type { Api } from '@/lib/api';
import type { ProjectPreview } from '@/lib/types';
import { messageOf, type Problem } from './draft';
import { changesBetween } from './registered';

interface Settled {
  key: string;
  project: string;
  preview?: ProjectPreview;
  error?: string;
  /** 最後に見せた内容。読み直しに失敗しても、次に読めたときに比べられるよう残す。 */
  seen?: ProjectPreview;
  changes: string[];
}

export interface ProjectLook {
  preview?: ProjectPreview;
  error?: string;
  loading: boolean;
  /** 読み直したときの、前に見せた内容からの変更点。 */
  changes: string[];
  reload: () => void;
}

export function follow(
  last: Settled | null,
  next: Pick<Settled, 'key' | 'project' | 'preview' | 'error'>,
): Settled {
  const seen = last?.project === next.project ? last.seen : undefined;
  return {
    ...next,
    seen: next.preview ?? seen,
    changes: seen && next.preview ? changesBetween(seen, next.preview) : [],
  };
}

/**
 * 確認が済む前に送ろうとした人への、今の進み具合に合った案内。
 * まだ依頼できずに止まっているなら null。変更点の案内が次の操作を示しているなら空文字列。
 */
export function checkNote({ changes, loading, preview }: ProjectLook): string | null {
  if (loading)
    return 'プロジェクトの今の内容を確認しています。終わるまで依頼できません。入力した内容は残っています。';
  if (!preview || preview.context_fault) return null;
  if (changes.length) return '';
  return '今の内容を確認できました。もう一度「依頼する」を押してください。入力した内容は残っています。';
}

/**
 * 送信のエラーに代えて出す案内。null ならエラーを残し、空文字列なら変更点の案内だけにする。
 * 更新で断られた理由は、変更点を示せるまで残す。ほかのエラーは、更新と重なっても隠さない。
 */
export function replacement(problem: Problem | null, look: ProjectLook): string | null {
  if (problem?.unchecked) return checkNote(look);
  return problem?.outdated && look.changes.length ? '' : null;
}

/** 選んだ 1 件だけを、その場で Git から読む。project が空なら何も読まない。 */
export function useProject(api: Api, project: string): ProjectLook {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled | null>(null);
  const key = `${project}#${attempt}`;

  useEffect(() => {
    if (!project) return;
    const request = new AbortController();
    const finish = (result: Pick<Settled, 'preview' | 'error'>) => {
      if (!request.signal.aborted) setSettled((last) => follow(last, { key, project, ...result }));
    };
    const path = `/api/projects/${encodeURIComponent(project)}/preview`;
    api.get<ProjectPreview>(path, { signal: request.signal }).then(
      (preview) => finish({ preview }),
      (error: unknown) => finish({ error: messageOf(error) }),
    );
    return () => request.abort();
  }, [api, key, project]);

  // 選び直した直後に、前のプロジェクトの内容を新しい選択の内容として見せない。
  const current = settled?.key === key ? settled : null;
  return {
    preview: current?.preview,
    error: current?.error,
    loading: project !== '' && !current,
    changes: current?.changes ?? [],
    reload: () => setAttempt((count) => count + 1),
  };
}
