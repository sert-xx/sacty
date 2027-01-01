import { useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { text, type Text } from '@/lib/locale';
import type { Task } from '@/lib/types';
import type { TaskDetailProps } from '../detail';

export type ReviewProps = Pick<TaskDetailProps, 'api' | 'detail' | 'notify' | 'refresh' | 'select'>;

export function useReviewAction({ api, detail: { task }, notify, refresh, select }: ReviewProps) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<Text | string>();
  async function send(name: string, body: object = {}) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const next = await api.post<Task>('/api/tasks/' + encodeURIComponent(task.id) + '/' + name, {
        revision: task.revision,
        ...body,
      });
      if (next.id !== task.id) select(next.id);
      else if (next.revision === task.revision) notify(text('新しい変更はありません。', 'No new changes.'));
      else notify(text('状態を更新しました。', 'Status updated.'));
    } catch (cause) {
      const warning =
        cause instanceof ApiError ? cause.text : text('状態を確認してください。', 'Check the current status.');
      setError(warning);
      notify(warning);
    } finally {
      refresh();
      setBusy(false);
      pending.current = false;
    }
  }
  return { busy, error, send };
}
