'use client';

import { useEffect, useState } from 'react';
import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
import type { ProjectPreview } from '@/lib/types';
import { messageOf, type Problem } from './draft';
import { changesBetween } from './registered';

interface Settled {
  key: string;
  project: string;
  preview?: ProjectPreview;
  /** 読めなかった原因。描画のたびに文にして、言語の切り替えに追従する。 */
  error?: unknown;
  /** 最後に見せた内容。読み直しに失敗しても、次に読めたときに比べられるよう残す。 */
  seen?: ProjectPreview;
  changes: string[];
  /** 変更点があったときに比べたもの。言語を切り替えたら、同じ変更点を今の言語で示す。 */
  compared?: Parameters<typeof changesBetween>;
}

export interface ProjectLook {
  preview?: ProjectPreview;
  error?: string;
  loading: boolean;
  /** 読み直したときの、前に見せた内容からの変更点。 */
  changes: string[];
  /** 最後に見せた内容。画面を移っても、次に読めたときに比べられるよう控える。 */
  seen?: ProjectPreview;
  reload: () => void;
}

export function follow(
  last: Settled | null,
  next: Pick<Settled, 'key' | 'project' | 'preview' | 'error'>,
): Settled {
  const { preview } = next;
  const seen = last?.project === next.project ? last.seen : undefined;
  const changes = seen && preview ? changesBetween(seen, preview) : [];
  const compared: Settled['compared'] = seen && preview && changes.length ? [seen, preview] : undefined;
  return { ...next, seen: preview ?? seen, changes, compared };
}

/**
 * 確認が済む前に送ろうとした人への、今の進み具合に合った案内。
 * まだ依頼できずに止まっているなら null。変更点の案内が次の操作を示しているなら空文字列。
 */
export function checkNote({ changes, loading, preview }: ProjectLook): string | null {
  if (loading)
    return say(
      'プロジェクトの今の内容を確認しています。終わるまで依頼できません。入力した内容は残っています。',
      'Checking the current state of the project. You cannot submit until this is done. What you entered is kept.',
    );
  if (preview?.context_fault) return null;
  // 確認を待つ間に、設定に直接書いたものへ替わると、preview がないまま変更点だけがある。
  if (changes.length) return '';
  if (!preview) return null;
  return say(
    '今の内容を確認できました。もう一度「依頼する」を押してください。入力した内容は残っています。',
    'The current state has been checked. Select “Submit task” again. What you entered is kept.',
  );
}

/**
 * 送信のエラーに代えて出す案内。null ならエラーを残し、空文字列なら変更点の案内だけにする。
 * 更新で断られた理由は、変更点を示せるまで残す。ほかのエラーは、更新と重なっても隠さない。
 */
export function replacement(problem: Problem | null, look: ProjectLook): string | null {
  if (problem?.unchecked) return checkNote(look);
  return problem?.outdated && look.changes.length ? '' : null;
}

/**
 * 選んだ 1 件だけを、その場で Git から読む。project が空なら何も読まない。
 * kept は、画面を移る前に見せた内容。今の内容としては使わず、読めた内容と比べるだけにする。
 */
export function useProject(api: Api, project: string, kept: Pick<Settled, 'project' | 'seen'>): ProjectLook {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled>(() => {
    return { key: '', project: kept.project, seen: kept.seen, changes: [] };
  });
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
      (error: unknown) => finish({ error }),
    );
    return () => request.abort();
  }, [api, key, project]);

  // 選び直した直後に、前のプロジェクトの内容を新しい選択の内容として見せない。
  const current = settled.key === key ? settled : null;
  return {
    preview: current?.preview,
    error: current && 'error' in current ? messageOf(current.error) : undefined,
    loading: project !== '' && !current,
    changes: current?.compared ? changesBetween(...current.compared) : [],
    seen: settled.project === project ? settled.seen : undefined,
    reload: () => setAttempt((count) => count + 1),
  };
}
