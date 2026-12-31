'use client';

import { FolderIcon } from 'lucide-react';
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
import { ProjectSettingsEditor } from '@/features/settings';
import type { Api } from '@/lib/api';
import type { Catalog } from '@/lib/types';
import { ContextEditor } from './editor';
import { closeWarning, type Guard, type Guards, isSaving } from './guard';
import { ContextViewer } from './viewer';

export interface ProjectContextsProps {
  api: Api;
  catalog: Catalog;
  notify: (message: string) => void;
  refresh: () => void;
}

const unguarded: Guards = { rules: 'idle', settings: 'idle' };

export function ProjectContexts({ api, catalog, notify, refresh }: ProjectContextsProps) {
  const [owner, setOwner] = useState(() => api);
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState('');
  const guards = useRef<Guards>(unguarded);
  const place = useRef<Element | null>(null);

  // 接続の認証が変わったら、前の利用者が開いた規約、設定、管理トークンを残さない。
  if (owner !== api) {
    setOwner(() => api);
    setOpen(false);
    setWarning('');
  }

  const onGuard = useCallback((kind: keyof Guards, next: Guard) => {
    guards.current = { ...guards.current, [kind]: next };
    if (isSaving(guards.current) || !closeWarning(guards.current)) setWarning('');
  }, []);

  function change(next: boolean) {
    if (next) return setOpen(true);
    if (isSaving(guards.current)) return;
    const lost = closeWarning(guards.current);
    if (lost) {
      if (!warning) place.current = document.activeElement;
      return setWarning(lost);
    }
    setOpen(false);
  }

  // 押したボタンが消えるため、編集していた位置へ先にフォーカスを戻す。
  function resume() {
    if (place.current instanceof HTMLElement) place.current.focus();
    setWarning('');
  }

  function discard() {
    setWarning('');
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger render={<Button variant="ghost" size="sm" title="プロジェクトの規約と設定" />}>
        <FolderIcon aria-hidden="true" />
        <span className="max-sm:sr-only">プロジェクト</span>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
        <DialogHeader className="pr-10">
          <DialogTitle>プロジェクトの規約と設定</DialogTitle>
          <DialogDescription>
            新しい依頼で使う内容を確認し、変更できます。受付済みの依頼は、受付時の内容で進みます。
          </DialogDescription>
          {warning ? (
            <div
              role="alert"
              className="mt-2 flex flex-wrap items-center gap-2 border-l-2 border-destructive pl-3"
            >
              <p className="mr-auto">{warning}</p>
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
          <ProjectPanel api={api} catalog={catalog} notify={notify} refresh={refresh} onGuard={onGuard} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type View = 'rules' | 'edit' | 'settings';

const viewLabels: Record<View, string> = {
  rules: '現在の規約',
  edit: 'Git の規約を編集',
  settings: 'プロジェクトの設定',
};

function ProjectPanel({
  api,
  catalog,
  notify,
  refresh,
  onGuard,
}: ProjectContextsProps & { onGuard: (kind: keyof Guards, guard: Guard) => void }) {
  const [view, setView] = useState<View>('rules');
  const [opened, setOpened] = useState<readonly View[]>([]);
  // 規約と設定で同じプロジェクトを見られるよう、選択はここで持つ。
  const [project, setProject] = useState('');
  const guardRules = useCallback((guard: Guard) => onGuard('rules', guard), [onGuard]);
  const guardSettings = useCallback((guard: Guard) => onGuard('settings', guard), [onGuard]);
  const profiles = catalog.git_profiles ?? [];
  const views: View[] = ['rules'];
  if (profiles.length || opened.includes('edit')) views.push('edit');
  views.push('settings');

  function show(next: View) {
    setView(next);
    setOpened((last) => (last.includes(next) ? last : [...last, next]));
  }

  return (
    <div className="-mx-4 min-w-0 overflow-y-auto border-t border-border px-4 pt-4 pb-1">
      <fieldset className="mb-5 flex flex-wrap gap-1">
        <legend className="sr-only">表示する内容</legend>
        {views.map((name) => (
          <Button
            key={name}
            variant={view === name ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={view === name}
            onClick={() => show(name)}
          >
            {viewLabels[name]}
          </Button>
        ))}
      </fieldset>
      {view === 'rules' ? (
        <ContextViewer api={api} catalog={catalog} project={project} onProject={setProject} />
      ) : null}
      {/* ほかの表示と行き来しても、編集中の内容を失わない。 */}
      {opened.includes('edit') ? (
        <div hidden={view !== 'edit'}>
          <ContextEditor
            api={api}
            profiles={profiles}
            preferred={catalog.context}
            notify={notify}
            refresh={refresh}
            onGuard={guardRules}
          />
        </div>
      ) : null}
      {opened.includes('settings') ? (
        <div hidden={view !== 'settings'}>
          <ProjectSettingsEditor
            api={api}
            catalog={catalog}
            project={project}
            onProject={setProject}
            onGuard={guardSettings}
          />
        </div>
      ) : null}
    </div>
  );
}
