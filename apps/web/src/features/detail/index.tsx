'use client';

import { type KeyboardEvent, type Ref, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { OperationPanel } from '../operations/panel';
import { AuditPanel } from '../audit/panel';
import { StaffingPanel } from './staffing';
import { BundleLink, BundlePanel } from '../bundles/panel';
import { SourcePanel } from '@/features/automation/source';
import { ReviewPanel } from '@/features/reviews/panel';
import { ServiceActivity } from './service-activity';
import { TaskResources } from '@/features/resources';
import type { Api } from '@/lib/api';
import { say, type Text, text } from '@/lib/locale';
import type { Catalog, Detail } from '@/lib/types';
import { ArtifactDialog } from './artifact';
import { ContextDialog } from './context';
import { DevelopmentPanel } from './development';
import { DiffPanel } from './diff-view';
import { EvidencePanel } from './evidence';
import { Header } from './header';
import { History } from './history';
import { BACKENDS, nameOf } from './labels';
import { type Tab, type TabId, tabsFor } from './model';
import { Overview } from './overview';
import { type Navigation, NavigationProvider } from './parts';
import { Conditions } from './progress';
import { RecordDialog } from './record';
import type { DetailView } from './types';

export interface TaskDetailProps {
  api: Api;
  detail: Detail;
  catalog: Catalog;
  notify: (message: Text | string) => void;
  refresh: () => void;
  select: (id: string) => void;
  /** 'plan' は、成果から開発へ進むと人が選んだときだけ渡す。新しい依頼を開くだけで、送信しない。 */
  onNew: (refs?: string[], mode?: 'plan', follow?: import('../create/unfinished').FollowUp) => void;
  /** 詳細の外にある操作から、タブと記録を開くための入口。 */
  handle?: Ref<Navigation>;
}

export function TaskDetail(props: TaskDetailProps) {
  const { api, detail, catalog, notify, refresh, onNew } = props;
  const view: DetailView = detail;
  const t = view.task;
  const tabs = tabsFor(view);
  const [selected, setSelected] = useState<TabId>('overview');
  // 一度開いたタブは隠すだけにして、開いた項目や入力中の内容を保つ。
  const [visited, setVisited] = useState<ReadonlySet<TabId>>(() => new Set<TabId>(['overview']));
  const [trail, setTrail] = useState<readonly string[]>([]);
  const [record, setRecord] = useState<string | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const id = useId();
  const tabList = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<TabId, HTMLButtonElement>());

  const available = tabs.filter((tab) => !tab.disabled);
  const active = available.some((tab) => tab.id === selected) ? selected : 'overview';
  // 修正の開始などで差分が消えたら概要に戻し、再び現れても自動では切り替えない。
  if (active !== selected) setSelected(active);

  const navigation = useMemo<Navigation>(() => {
    const show = (tab: TabId) => {
      setSelected(tab);
      setVisited((previous) => new Set(previous).add(tab));
    };
    return {
      openTab: (tab) => {
        show(tab);
        tabList.current?.scrollIntoView({ block: 'nearest' });
        buttons.current.get(tab)?.focus({ preventScroll: true });
      },
      openArtifact: (ref) => setTrail((previous) => [...previous, ref]),
      openRecord: setRecord,
    };
  }, []);
  useImperativeHandle(props.handle, () => navigation, [navigation]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = available.findIndex((tab) => tab.id === active);
    const targets: Partial<Record<string, Tab>> = {
      ArrowRight: available[(index + 1) % available.length],
      ArrowLeft: available[(index - 1 + available.length) % available.length],
      Home: available[0],
      End: available.at(-1),
    };
    const next = targets[event.key];
    if (!next) return;
    event.preventDefault();
    navigation.openTab(next.id);
  };

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(t.id);
      notify(text('依頼の ID をコピーしました', 'Task ID copied'));
    } catch {
      notify(
        text(`コピーできませんでした。依頼の ID は ${t.id} です`, `Could not copy. The task ID is ${t.id}`),
      );
    }
  };

  const kind = catalog.backends[t.input.backend]?.kind;
  const panel = (tab: Tab) => {
    switch (tab.id) {
      case 'overview':
        if (t.operation)
          return <OperationPanel key={t.id + '-' + t.revision} {...props} operation={t.operation} />;
        if (detail.coordination) return <BundlePanel {...props} />;
        return (
          <>
            {t.service_work && <ServiceActivity work={t.service_work} />}
            <Overview
              view={view}
              catalog={catalog}
              onNew={onNew}
              development={
                detail.develop && (
                  <DevelopmentPanel
                    key={t.revision}
                    api={api}
                    detail={detail}
                    catalog={catalog}
                    notify={notify}
                    refresh={refresh}
                  />
                )
              }
            />
          </>
        );
      case 'diff':
        return <DiffPanel api={api} task={t} refresh={refresh} />;
      case 'evidence':
        return <EvidencePanel view={view} />;
      case 'history':
        return <History view={view} />;
      case 'resources':
        return <TaskResources {...props} />;
    }
  };

  return (
    <NavigationProvider value={navigation}>
      {/* 本文の幅は置く側が決めるため、段組みは画面ではなくこの領域の幅で決める。 */}
      <article className="@container min-w-0 space-y-3 sm:space-y-5">
        <Header view={view} />
        <BundleLink {...props} />
        <StaffingPanel key={t.id} {...props} />
        {t.delivery && <AuditPanel key={t.id + '@' + t.delivery.revision} {...props} delivery={t.delivery} />}
        <SourcePanel key={detail.task.id + '-' + detail.task.revision + '-source'} {...props} />
        <ReviewPanel key={detail.task.id + '-' + detail.task.revision} {...props} />
        {/* 狭い幅では文字と余白を段階的に詰めて 1 行に収める。それでも入らなければ、隠さずに折り返す。 */}
        <div
          ref={tabList}
          role="tablist"
          aria-label={say('タスク詳細', 'Task details')}
          onKeyDown={move}
          className="flex flex-wrap border-b border-border @md:gap-x-1"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              ref={(node) => {
                if (node) buttons.current.set(tab.id, node);
                else buttons.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${tab.id}`}
              aria-controls={`${id}-panel-${tab.id}`}
              aria-selected={tab.id === active}
              tabIndex={tab.id === active ? 0 : -1}
              disabled={tab.disabled}
              onClick={() => navigation.openTab(tab.id)}
              className={`shrink-0 grow border-b-2 px-1 py-2 text-xs font-medium whitespace-nowrap @xs:text-[0.8125rem] @sm:px-1.5 @sm:text-sm @md:grow-0 @md:px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50 ${
                tab.id === active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
              {tab.count !== undefined && (
                <span className="ml-1 text-xs text-muted-foreground @md:ml-1.5">{tab.count}</span>
              )}
            </button>
          ))}
        </div>
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            id={`${id}-panel-${tab.id}`}
            aria-labelledby={`${id}-tab-${tab.id}`}
            hidden={tab.id !== active}
          >
            {!tab.disabled && visited.has(tab.id) && panel(tab)}
          </div>
        ))}
        <Conditions
          task={t}
          backend={nameOf(BACKENDS, kind, t.input.backend)}
          copyId={() => void copyId()}
          openContext={() => setContextOpen(true)}
        />
      </article>
      <ArtifactDialog
        api={api}
        trail={trail}
        onBack={() => setTrail((previous) => previous.slice(0, -1))}
        onClose={() => setTrail([])}
      />
      <RecordDialog api={api} taskId={t.id} target={record} onClose={() => setRecord(null)} />
      <ContextDialog api={api} task={t} open={contextOpen} onClose={() => setContextOpen(false)} />
    </NavigationProvider>
  );
}
