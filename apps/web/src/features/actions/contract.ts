import type { RefObject } from 'react';
import type { Navigation } from '@/features/detail/parts';
import type { Api } from '@/lib/api';
import type { ActionKind, Catalog, Detail } from '@/lib/types';

export interface TaskActionsProps {
  api: Api;
  detail: Detail;
  catalog: Catalog;
  notify: (message: string) => void;
  refresh: () => void;
  select: (id: string) => void;
  onNew: (refs?: string[]) => void;
  // 本文側のタブと記録を開く入口。本文が表示されるまでは null。
  navigation: RefObject<Navigation | null>;
}

// follow と download はタスクの状態を変えないため、サーバーの actions には含まれない。
export type ActionName = ActionKind | 'follow' | 'download';
export type DirectionKind = 'revise' | 'answer' | 'replan';

// 操作の対象にする版。
export interface Target {
  id: string;
  revision: number;
}
