'use client';

import { BookOpenIcon } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import type { Api } from '@/lib/api';
import type { Catalog } from '@/lib/types';
import { ContextEditor, type Guard } from './editor';
import { ContextViewer } from './viewer';

export interface ProjectContextsProps {
  api: Api;
  catalog: Catalog;
  notify: (message: string) => void;
  refresh: () => void;
}

export function ProjectContexts({ api, catalog, notify, refresh }: ProjectContextsProps) {
  const [owner, setOwner] = useState(() => api);
  const [open, setOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const guard = useRef<Guard>('idle');
  const place = useRef<Element | null>(null);

  // 接続の認証が変わったら、前の利用者が開いた規約と管理トークンを残さない。
  if (owner !== api) {
    setOwner(() => api);
    setOpen(false);
    setDiscarding(false);
  }

  const onGuard = useCallback((next: Guard) => {
    guard.current = next;
    if (next !== 'dirty') setDiscarding(false);
  }, []);

  function change(next: boolean) {
    if (next) return setOpen(true);
    if (guard.current === 'saving') return;
    if (guard.current === 'dirty') {
      if (!discarding) place.current = document.activeElement;
      return setDiscarding(true);
    }
    setOpen(false);
  }

  // 押したボタンが消えるため、編集していた位置へ先にフォーカスを戻す。
  function resume() {
    if (place.current instanceof HTMLElement) place.current.focus();
    setDiscarding(false);
  }

  function discard() {
    setDiscarding(false);
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>
        <BookOpenIcon aria-hidden="true" />
        規約
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
        <DialogHeader className="pr-10">
          <DialogTitle>プロジェクトの規約</DialogTitle>
          <DialogDescription>新しい依頼で担当が読む規約、スキル、資料を確認します。</DialogDescription>
          {discarding ? (
            <div
              role="alert"
              className="mt-2 flex flex-wrap items-center gap-2 border-l-2 border-destructive pl-3"
            >
              <p className="mr-auto">保存していない規約の変更があります。</p>
              <Button variant="outline" size="sm" autoFocus onClick={resume}>
                編集を続ける
              </Button>
              <Button variant="destructive" size="sm" onClick={discard}>
                破棄して閉じる
              </Button>
            </div>
          ) : null}
        </DialogHeader>
        {/* 閉じた時点で取り外し、管理トークンと本文を破棄する。 */}
        {open ? (
          <ContextPanel api={api} catalog={catalog} notify={notify} refresh={refresh} onGuard={onGuard} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ContextPanel({
  api,
  catalog,
  notify,
  refresh,
  onGuard,
}: ProjectContextsProps & { onGuard: (guard: Guard) => void }) {
  const [editing, setEditing] = useState(false);
  const [started, setStarted] = useState(false);
  const profiles = catalog.git_profiles ?? [];
  return (
    <div className="-mx-4 min-w-0 overflow-y-auto border-t border-border px-4 pt-4 pb-1">
      {profiles.length || started ? (
        <fieldset className="mb-5 flex flex-wrap gap-1">
          <legend className="sr-only">規約の表示</legend>
          <Button
            variant={editing ? 'ghost' : 'secondary'}
            size="sm"
            aria-pressed={!editing}
            onClick={() => setEditing(false)}
          >
            現在の規約
          </Button>
          <Button
            variant={editing ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={editing}
            onClick={() => {
              setStarted(true);
              setEditing(true);
            }}
          >
            Git の規約を編集
          </Button>
        </fieldset>
      ) : null}
      {editing ? null : <ContextViewer api={api} catalog={catalog} />}
      {/* 確認画面と行き来しても、編集中の本文を失わない。 */}
      {started ? (
        <div hidden={!editing}>
          <ContextEditor
            api={api}
            profiles={profiles}
            preferred={catalog.context}
            notify={notify}
            refresh={refresh}
            onGuard={onGuard}
          />
        </div>
      ) : null}
    </div>
  );
}
