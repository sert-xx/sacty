import type { Task } from '@/lib/types';

// 公開の応答を受け取れず、GitHub に届いたかが分からない状態。
// 通信中も state は同じ publishing なので、記録された問題で見分ける。
export function publishUnconfirmed({ state, problem }: Pick<Task, 'state' | 'problem'>): boolean {
  return state === 'publishing' && problem?.code === 'publish_unconfirmed';
}
