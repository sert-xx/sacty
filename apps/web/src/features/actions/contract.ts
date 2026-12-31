import type { RefObject } from 'react';
import type { Navigation } from '@/features/detail/parts';
import type { Api } from '@/lib/api';
import type { Text } from '@/lib/locale';
import type { ActionKind, Catalog, Detail } from '@/lib/types';

export interface TaskActionsProps {
  api: Api;
  detail: Detail;
  catalog: Catalog;
  notify: (message: Text | string) => void;
  refresh: () => void;
  select: (id: string) => void;
  // 'plan' は、成果を引き継いで開発の提案から始めるときに渡す。
  onNew: (refs?: string[], mode?: 'plan') => void;
  // 本文側のタブと記録を開く入口。本文が表示されるまでは null。
  navigation: RefObject<Navigation | null>;
}

// follow と download はタスクの状態を変えないため、サーバーの actions には含まれない。
export type ActionName = ActionKind | 'follow' | 'download';
export type DirectionKind = 'revise' | 'answer' | 'replan';
// 人が文章を書く操作。書いた文章は、接続の間だけ、依頼と操作の組ごとに残す。
export type TextKind = DirectionKind | 'amend' | 'approve' | 'redirect' | 'retry';

// 操作の対象にする版。
export interface Target {
  id: string;
  revision: number;
}
