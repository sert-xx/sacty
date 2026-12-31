'use client';

import {
  Check,
  Download,
  GitPullRequest,
  type LucideIcon,
  MessageCircleQuestion,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import type { Navigation } from '@/features/detail/parts';
import type { ActionKind } from '@/lib/types';
import { AcceptDialog } from './accept-dialog';
import type { ActionSession } from './action-form';
import { ApproveDialog } from './approve-dialog';
import {
  actionLabel,
  arrangeActions,
  availableActions,
  continuesAnew,
  footerNote,
  isPlanningQuestion,
  opensDialog,
  syncsPull,
} from './available';
import { AmendDialog, RedirectDialog } from './change-dialogs';
import { CancelDialog, PublishDialog, RetryDialog } from './confirm-dialogs';
import type { ActionName, Target, TaskActionsProps } from './contract';
import { DirectionDialog } from './direction-dialog';
import { resultMessage, short } from './labels';
import { describeFailure, patchPath, sendAction, statusOf } from './request';

export type { TaskActionsProps } from './contract';

// タスクが替わったら、開いているダイアログと入力を必ず作り直す。
export function TaskActions(props: TaskActionsProps) {
  return <ActionBar key={props.detail.task.id} {...props} />;
}

const ICONS: Partial<Record<ActionName, LucideIcon>> = {
  accept: Check,
  answer: MessageCircleQuestion,
  approve: Check,
  download: Download,
  follow: Plus,
  pause: Pause,
  publish: GitPullRequest,
  redirect: Pencil,
  resume: Play,
  revise: Pencil,
};

function ActionBar({ api, detail, catalog, notify, refresh, onNew, navigation }: TaskActionsProps) {
  const { task } = detail;
  const [dialog, setDialog] = useState<{ kind: ActionKind; serial: number }>();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(0);
  // state の反映を待たずに二度押しを止める。
  const lock = useRef(false);
  const leaving = useRef<(navigation: Navigation) => void>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 操作が受理された版を取得し終えるまで、古い内容に対する次の操作を受け付けない。
  const waiting = task.revision < settled;
  const { primary, secondary, minor } = arrangeActions(availableActions(detail, Boolean(catalog.orchestrator)));

  const run = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  // 応答の前に別のタスクへ移っていたら、どのタスクの結果かを添える。
  const report = (message: string) => notify(mounted.current ? message : `${task.input.title}　${message}`);
  const settle = (kind: ActionKind, updated: Target) => {
    setSettled(updated.revision);
    setVisible(false);
    report(syncsPull(kind, task) ? 'PR の状態を照合しました' : resultMessage(kind));
    refresh();
  };
  const act = (kind: ActionKind) =>
    run(async () => {
      try {
        settle(kind, await sendAction(api, task, task, kind));
      } catch (error) {
        report(describeFailure(error, false));
        if (statusOf(error) !== 401) refresh();
      }
    });
  const download = () =>
    run(async () => {
      if (!task.candidate) return;
      try {
        const patch = await api.text(patchPath(task.id, task.candidate.digest));
        saveFile(`sacty-v2-${short(task.id)}.patch`, patch);
      } catch (error) {
        report(error instanceof Error ? error.message : 'パッチを取得できませんでした。');
      }
    });

  const start = (name: ActionName) => {
    if (lock.current || waiting) return;
    if (name === 'follow') {
      const latest = task.outputs?.at(-1);
      if (latest) onNew([latest.ref]);
    } else if (name === 'download') {
      void download();
    } else if (opensDialog(name, task)) {
      setDialog((last) => ({ kind: name, serial: (last?.serial ?? 0) + 1 }));
      setVisible(true);
    } else {
      void act(name);
    }
  };

  const session: ActionSession = {
    api,
    detail,
    busy,
    run,
    settle,
    refresh,
    close: () => {
      if (!lock.current) setVisible(false);
    },
    leave: (visit) => {
      if (lock.current) return;
      leaving.current = visit;
      setVisible(false);
    },
  };

  const control = (name: ActionName, variant: 'default' | 'outline' | 'ghost') => {
    const Icon =
      name === 'revise' && isPlanningQuestion(task)
        ? ICONS.answer
        : (ICONS[name] ?? (variant === 'ghost' ? undefined : RefreshCw));
    return (
      <Button
        key={name}
        type="button"
        variant={variant}
        className={variant === 'ghost' ? 'text-muted-foreground max-sm:px-2' : 'max-sm:px-2'}
        disabled={busy || waiting}
        onClick={() => start(name)}
      >
        {Icon && <Icon aria-hidden="true" className="max-sm:hidden" />}
        {actionLabel(name, task)}
      </Button>
    );
  };

  return (
    <footer
      aria-label="タスクの操作"
      aria-busy={busy || waiting}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-border bg-background px-4 py-2 sm:gap-y-3 sm:px-6 sm:py-3"
    >
      <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
        {waiting
          ? '最新の状態を読み込んでいます'
          : continuesAnew(detail)
            ? '提案を引き継いで、新しい依頼で開発に進めます'
            : footerNote(task, Boolean(detail.source_warning))}
      </p>
      {/* 幅が足りないときは、変更・取り消しと、判断を進める操作の間で折り返す。 */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {minor.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">{minor.map((name) => control(name, 'ghost'))}</div>
        )}
        {primary && (
          <div className="flex flex-wrap justify-end gap-2">
            {secondary.map((name) => control(name, 'outline'))}
            {control(primary, 'default')}
          </div>
        )}
      </div>
      <Dialog
        open={visible}
        onOpenChange={(open, { reason }) => {
          // 枠の外を誤って押しても、書きかけの入力を失わない。
          if (!open && reason !== 'outside-press') session.close();
        }}
        // 閉じるとフォーカスが元のボタンに戻るため、その後で該当箇所へ移る。
        onOpenChangeComplete={(open) => {
          const visit = leaving.current;
          leaving.current = undefined;
          if (!open && visit && navigation.current) visit(navigation.current);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          {dialog && <ActionDialog key={dialog.serial} kind={dialog.kind} session={session} />}
        </DialogContent>
      </Dialog>
    </footer>
  );
}

function ActionDialog({ kind, session }: { kind: ActionKind; session: ActionSession }) {
  switch (kind) {
    case 'revise':
    case 'answer':
    case 'replan':
      return <DirectionDialog kind={kind} session={session} />;
    case 'publish':
    case 'reconcile':
      return <PublishDialog kind={kind} session={session} />;
    case 'accept':
      return <AcceptDialog session={session} />;
    case 'approve':
      return <ApproveDialog session={session} />;
    case 'amend':
      return <AmendDialog session={session} />;
    case 'redirect':
      return <RedirectDialog session={session} />;
    case 'cancel':
      return <CancelDialog session={session} />;
    case 'retry':
      return <RetryDialog session={session} />;
    default:
      return null;
  }
}

function saveFile(name: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
