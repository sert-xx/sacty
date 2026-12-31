'use client';

import { Box, Check, Copy, FlaskConical, Folder, GitBranch, Layers, RefreshCw, User } from 'lucide-react';
import { type KeyboardEvent, type Ref, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { TaskResources } from '@/features/resources';
import type { Api } from '@/lib/api';
import type { Catalog, Detail } from '@/lib/types';
import { ArtifactDialog } from './artifact';
import { ContextDialog } from './context';
import { DiffPanel } from './diff-view';
import { EvidencePanel } from './evidence';
import { History } from './history';
import { BACKENDS, nameOf, OUTPUT_KINDS } from './labels';
import {
  consulting,
  creatorLabel,
  editionOf,
  issueAuthorLabel,
  list,
  pipeline,
  preparationNote,
  preparing,
  short,
  stamp,
  type Tab,
  type TabId,
  tabsFor,
  taskStatus,
} from './model';
import { Overview } from './overview';
import { Code, GitHubLink, type Navigation, NavigationProvider, StatusText } from './parts';
import { RecordDialog } from './record';
import type { DetailView, TaskView } from './types';

export interface TaskDetailProps {
  api: Api;
  detail: Detail;
  catalog: Catalog;
  notify: (message: string) => void;
  refresh: () => void;
  select: (id: string) => void;
  onNew: (refs?: string[]) => void;
  /** 詳細の外にある操作から、タブと記録を開くための入口。 */
  handle?: Ref<Navigation>;
}

function Header({
  task: t,
  backend,
  notify,
  openContext,
}: {
  task: TaskView;
  backend: string;
  notify: (message: string) => void;
  openContext: () => void;
}) {
  const status = taskStatus(t);
  const author = issueAuthorLabel(t);
  const button =
    'inline-flex items-center gap-1.5 rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t.id);
      notify('タスク ID をコピーしました');
    } catch {
      notify(`コピーできませんでした。タスク ID は ${t.id} です`);
    }
  };
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
          <Folder aria-hidden="true" className="size-4 shrink-0" />
          {t.input.project}
        </span>
        {t.input.issue ? <GitHubLink url={t.issue_url} label={`Issue #${t.input.issue}`} /> : null}
        {t.demo && (
          <Badge variant="outline" title="実装・レビューにはデモ応答を使用">
            <FlaskConical aria-hidden="true" />
            デモ
          </Badge>
        )}
        <span className="sm:ml-auto">更新 {stamp(t.updated)}</span>
        <button type="button" onClick={copy} aria-label="タスク ID をコピー" className={button}>
          <Code>{short(t.id)}</Code>
          <Copy aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <h1 className="min-w-0 flex-1 basis-72 text-xl leading-8 font-semibold text-foreground [overflow-wrap:anywhere]">
          {t.input.title}
        </h1>
        <span className="pt-1">
          <StatusText tone={status.tone}>{status.label}</StatusText>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
          <User aria-hidden="true" className="size-4 shrink-0" />
          {creatorLabel(t.created_by)} · {stamp(t.created)}
        </span>
        {author && (
          <span className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
            <User aria-hidden="true" className="size-4 shrink-0" />
            {author}
          </span>
        )}
        <span className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
          <GitBranch aria-hidden="true" className="size-4 shrink-0" />
          {t.definition && !t.input.target ? (
            '作業先なし'
          ) : (
            <>
              {t.input.target ? `${t.input.target} · ` : ''}
              {t.notes_only ? '資料のみ' : t.branch} <Code>{short(t.base)}</Code>
            </>
          )}
        </span>
        <button type="button" onClick={openContext} className={button}>
          <Layers aria-hidden="true" className="size-4 shrink-0" />
          <span className="sr-only">固定した規約を見る　</span>
          {/* 登録したプロジェクトの規約は 1 つで、名前はプロジェクトと同じになる。 */}
          <span className="min-w-0 text-left [overflow-wrap:anywhere]">
            {t.definition ? '規約' : t.input.context}
          </span>
        </button>
        <span className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
          <Box aria-hidden="true" className="size-4 shrink-0" />
          {backend}
          {t.environment ? ` · ${t.environment.name}` : ''}
        </span>
        {t.reworks > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <RefreshCw aria-hidden="true" className="size-4 shrink-0" />
            自動修正 {t.reworks} / {t.max_reworks}
          </span>
        )}
      </div>
    </header>
  );
}

/** 実装の工程を持たない依頼の、進行状況に代わる説明。 */
function Purpose({ label, note }: { label: string; note: string }) {
  return (
    <div className="border-y border-border py-3 text-sm leading-6">
      <p className="font-semibold">{label}</p>
      <p className="text-muted-foreground [overflow-wrap:anywhere]">{note}</p>
    </div>
  );
}

function Progress({ task: t }: { task: TaskView }) {
  if (preparing(t)) return <Purpose label="作業環境の確認" note={preparationNote(t)} />;
  if (consulting(t)) {
    const result = t.state === 'delivered' ? list(t.outputs).at(-1) : undefined;
    const label = result
      ? `${nameOf(OUTPUT_KINDS, result.kind, '成果')} · r${editionOf(result.ref)}`
      : t.brief
        ? '開発の提案'
        : t.inspecting
          ? '依存関係・設定の点検'
          : '相談';
    return (
      <Purpose label={label} note={t.route_reason || '資料を確認し、読み取り専用で回答や提案を作成します。'} />
    );
  }
  return (
    <ol aria-label="進行状況" className="flex flex-wrap gap-x-6 gap-y-2 border-y border-border py-3 text-sm">
      {pipeline(t).map((step, index) => (
        <li
          key={step.id}
          aria-current={step.status === 'current' ? 'step' : undefined}
          className={`inline-flex items-center gap-2 ${step.status === 'current' ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
        >
          <span
            aria-hidden="true"
            className={`inline-flex size-5 items-center justify-center rounded-full border text-xs ${
              step.status === 'current'
                ? 'border-primary bg-primary text-primary-foreground'
                : step.status === 'done'
                  ? 'border-emerald-600 text-emerald-700'
                  : 'border-border'
            }`}
          >
            {step.status === 'done' ? <Check className="size-3" /> : index + 1}
          </span>
          {step.label}
          <span className="sr-only">{step.state}</span>
        </li>
      ))}
    </ol>
  );
}

export function TaskDetail(props: TaskDetailProps) {
  const { api, detail, catalog, notify, refresh } = props;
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

  const kind = catalog.backends[t.input.backend]?.kind;
  const panel = (tab: Tab) => {
    switch (tab.id) {
      case 'overview':
        return <Overview view={view} />;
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
      {/* 左の一覧で本文の幅が変わるため、段組みは画面ではなくこの領域の幅で決める。 */}
      <article className="@container min-w-0 space-y-5">
        <Header
          task={t}
          backend={nameOf(BACKENDS, kind, t.input.backend)}
          notify={notify}
          openContext={() => setContextOpen(true)}
        />
        <Progress task={t} />
        {/* 狭い幅では余白を詰めて 1 行に収める。それでも入らなければ、隠さずに折り返す。 */}
        <div
          ref={tabList}
          role="tablist"
          aria-label="タスク詳細"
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
              className={`shrink-0 grow border-b-2 px-1.5 py-2 text-sm @md:grow-0 @md:px-3 font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50 ${
                tab.id === active
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
              {tab.count !== undefined && (
                <span className="ml-1.5 text-xs text-muted-foreground">{tab.count}</span>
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
