'use client';

import { FolderIcon } from 'lucide-react';
import { useCallback, useId, useRef, useState } from 'react';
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
import { HowToRegister } from '@/features/settings/parts';
import type { Api } from '@/lib/api';
import { projectLabel, projectNames, registration } from '@/lib/projects';
import type { Catalog } from '@/lib/types';
import { ContextEditor } from './editor';
import { closeWarning, type Guard, type Guards, isSaving } from './guard';
import { ProjectOverview } from './overview';
import { shownProject } from './overview-model';
import { Field, selectClass } from './parts';
import { usePreview } from './use-preview';
import { ContextViewer } from './viewer';

export interface ProjectContextsProps {
  api: Api;
  catalog: Catalog;
  notify: (message: string) => void;
  refresh: () => void;
  /** アプリ全体で選んでいるプロジェクト。開いた時の初期値だけに使い、この中の選択は外へ伝えない。 */
  initialProject?: string;
}

const unguarded: Guards = { rules: 'idle', settings: 'idle' };

export function ProjectContexts({ api, catalog, notify, refresh, initialProject = '' }: ProjectContextsProps) {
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
      <DialogTrigger render={<Button variant="ghost" size="sm" title="プロジェクトの作業対象、送信先と規約" />}>
        <FolderIcon aria-hidden="true" />
        <span className="max-sm:sr-only">プロジェクト</span>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
        <DialogHeader className="pr-10">
          <DialogTitle>プロジェクト</DialogTitle>
          <DialogDescription>
            新しい依頼で使う内容です。受付済みの依頼は、受付時の内容で進みます。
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
          <ProjectPanel
            api={api}
            catalog={catalog}
            notify={notify}
            refresh={refresh}
            initialProject={initialProject}
            onGuard={onGuard}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type View = 'overview' | 'rules' | 'edit' | 'settings';

const viewLabels: Record<View, string> = {
  overview: '概要',
  rules: '現在の規約',
  edit: 'Git の規約を編集',
  settings: 'プロジェクトの設定',
};

/** 誰でも確かめられる表示。ほかは管理用の認証が要り、選ぶまで入力欄も出さない。 */
const readingViews: readonly View[] = ['overview', 'rules'];

export function ProjectPanel({
  api,
  catalog,
  notify,
  refresh,
  initialProject = '',
  onGuard,
}: ProjectContextsProps & { onGuard: (kind: keyof Guards, guard: Guard) => void }) {
  const id = useId();
  const [view, setView] = useState<View>('overview');
  const [opened, setOpened] = useState<readonly View[]>([]);
  // どの表示でも同じプロジェクトを見られるよう、選択はここで持つ。
  const [picked, setPicked] = useState(initialProject);
  const guardRules = useCallback((guard: Guard) => onGuard('rules', guard), [onGuard]);
  const guardSettings = useCallback((guard: Guard) => onGuard('settings', guard), [onGuard]);
  const { missing, project } = shownProject(catalog, picked);
  const entry = registration(catalog, project);
  // 運用者向けの操作の後だけ進める。表示を選び直しただけでは変えない。
  const [version, setVersion] = useState(0);
  const onGit = () => setVersion((count) => count + 1);
  const look = usePreview(api, entry && !entry.fault ? project : '', view === 'overview', version);
  const projects = projectNames(catalog);
  const profiles = catalog.git_profiles ?? [];
  const managing: View[] = profiles.length || opened.includes('edit') ? ['edit', 'settings'] : ['settings'];

  function show(next: View) {
    setView(next);
    setOpened((last) => (last.includes(next) ? last : [...last, next]));
  }

  return (
    <div className="-mx-4 min-w-0 overflow-y-auto border-t border-border px-4 pt-4 pb-1">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <Views label="確かめる内容" names={readingViews} view={view} onShow={show} />
        <Views label="運用者向け" labeled names={managing} view={view} onShow={show} />
      </div>
      {!readingViews.includes(view) ? null : !projects.length ? (
        <div className="grid min-w-0 gap-5">
          <p className="text-sm leading-6">使えるプロジェクトがありません。</p>
          <HowToRegister open />
        </div>
      ) : (
        <div className="grid min-w-0 gap-6">
          <Field id={`${id}-project`} label="プロジェクト">
            <select
              id={`${id}-project`}
              className={selectClass}
              value={project}
              onChange={(event) => setPicked(event.target.value)}
            >
              {project ? null : <option value="">選んでください</option>}
              {projects.map((name) => (
                <option key={name} value={name}>
                  {projectLabel(catalog, name)}
                </option>
              ))}
            </select>
          </Field>
          {!project ? (
            <p className="text-sm leading-6 wrap-anywhere text-muted-foreground">
              {missing
                ? `${missing} は、今の設定にありません。ほかのプロジェクトを選べます。`
                : '選ぶと、登録した Git から今の内容を読み込みます。'}
            </p>
          ) : view === 'overview' ? (
            <ProjectOverview catalog={catalog} project={project} look={look} />
          ) : (
            <ContextViewer api={api} catalog={catalog} project={project} version={version} />
          )}
        </div>
      )}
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
            onGit={onGit}
          />
        </div>
      ) : null}
      {opened.includes('settings') ? (
        <div hidden={view !== 'settings'}>
          <ProjectSettingsEditor
            api={api}
            catalog={catalog}
            project={project}
            onProject={setPicked}
            onGuard={guardSettings}
            onGit={onGit}
          />
        </div>
      ) : null}
    </div>
  );
}

interface ViewsProps {
  label: string;
  /** 見出しを画面にも出す。 */
  labeled?: boolean;
  names: readonly View[];
  view: View;
  onShow: (name: View) => void;
}

function Views({ label, labeled = false, names, view, onShow }: ViewsProps) {
  return (
    <fieldset className="flex min-w-0 flex-wrap items-center gap-1">
      <legend className="sr-only">{label}</legend>
      {labeled ? (
        <span aria-hidden="true" className="mr-1 text-xs text-muted-foreground">
          {label}
        </span>
      ) : null}
      {names.map((name) => (
        <Button
          key={name}
          variant={view === name ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={view === name}
          onClick={() => onShow(name)}
        >
          {viewLabels[name]}
        </Button>
      ))}
    </fieldset>
  );
}
