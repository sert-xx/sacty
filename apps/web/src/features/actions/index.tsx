'use client';

import {
  Check,
  ChevronDown,
  Download,
  ExternalLink,
  GitPullRequest,
  type LucideIcon,
  MessageCircleQuestion,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { LanguageSelect } from '@/components/language-select';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { githubLink } from '@/features/detail/model';
import type { Navigation } from '@/features/detail/parts';
import { say, type Text, text } from '@/lib/locale';
import type { ActionKind } from '@/lib/types';
import { AcceptDialog } from './accept-dialog';
import type { ActionSession } from './action-form';
import { ApproveDialog } from './approve-dialog';
import {
  actionLabel,
  arrangeActions,
  availableActions,
  continuesAnew,
  followMode,
  footerNote,
  isPlanningQuestion,
  opensDialog,
  pullEntry,
  syncsPull,
} from './available';
import { AmendDialog, RedirectDialog } from './change-dialogs';
import { CancelDialog, PublishDialog, RetryDialog } from './confirm-dialogs';
import type { ActionName, Target, TaskActionsProps } from './contract';
import { DirectionDialog } from './direction-dialog';
import { foldedActions } from './folding';
import { PULL_LINK_LABEL, resultOf, resultText, short } from './labels';
import { failureNotice, messageOf, patchPath, sendAction, statusOf } from './request';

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

/** 狭い画面では、主操作を残りの幅まで広げて、補助の操作より選びやすくする。 */
const EMPHASIS = { default: 'max-sm:grow', outline: '', ghost: 'text-muted-foreground' } as const;

function ActionBar({ api, detail, catalog, notify, refresh, onNew, navigation }: TaskActionsProps) {
  const { task } = detail;
  const [dialog, setDialog] = useState<{ kind: ActionKind; serial: number }>();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(0);
  // 狭い画面で、補助の操作を開いているか。
  const [more, setMore] = useState(false);
  const controls = useId();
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
  const offered = availableActions(detail, Boolean(catalog.orchestrator));
  const { primary, secondary, minor } = arrangeActions(offered, task);
  const entry = pullEntry(detail);
  const pullUrl = entry && githubLink(task.published_url);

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
  const report = (message: Text) => notify(mounted.current ? message : resultOf(task.input.title, message));
  const settle = (kind: ActionKind, updated: Target) => {
    setSettled(updated.revision);
    setVisible(false);
    report(syncsPull(kind, task) ? text('PR の状態を照合しました', 'PR status checked') : resultText(kind));
    refresh();
  };
  const act = (kind: ActionKind) =>
    run(async () => {
      try {
        settle(kind, await sendAction(api, task, task, kind));
      } catch (error) {
        report(failureNotice(error, false));
        if (statusOf(error) !== 401) refresh();
      }
    });
  const download = () =>
    run(async () => {
      if (!task.candidate) return;
      try {
        const patch = await api.text(patchPath(task.id, task.candidate.digest));
        saveFile(`sacty-${short(task.id)}.patch`, patch);
      } catch (error) {
        report(messageOf(error, text('パッチを取得できませんでした。', 'Could not get the patch.')));
      }
    });

  const start = (name: ActionName) => {
    if (lock.current || waiting) return;
    if (name === 'follow') {
      const latest = task.outputs?.at(-1);
      if (latest) onNew([latest.ref], followMode(detail));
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

  // 提案の編集だけは閉じると消えるので、閉じずに言語を替えられるようにする。ほかの操作の文章は、閉じても残る。
  const switchable = dialog?.kind === 'approve';
  const folded = foldedActions({ primary, secondary, minor }, task, Boolean(pullUrl));
  // 全部を隠す組は、枠ごと隠して隙間を残さない。
  const tucked = (...names: ActionName[]) =>
    !more && names.every((name) => folded.includes(name)) ? 'max-sm:hidden' : '';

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
        className={`max-sm:px-2 ${EMPHASIS[variant]} ${tucked(name)}`}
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
      aria-label={say('タスクの操作', 'Task actions')}
      aria-busy={busy || waiting}
      // 縦に短い画面では、本文を読む高さを残すために余白を詰める。
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-border bg-background px-4 py-2 sm:gap-x-6 sm:gap-y-3 sm:px-6 sm:py-3 [@media(max-height:30rem)]:gap-y-1 [@media(max-height:30rem)]:py-1.5"
    >
      <p
        role="status"
        className={`flex min-w-0 items-center gap-2 text-sm text-muted-foreground max-sm:text-[0.8125rem] max-sm:leading-5 ${folded.length > 0 ? 'max-sm:flex-1' : ''}`}
      >
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
        {waiting
          ? say('最新の状態を読み込んでいます', 'Loading the latest status')
          : detail.develop && !task.development && !detail.source_warning
            ? say('概要で作業対象と環境を確認できます', 'Choose a repository and environment under Overview')
            : continuesAnew(detail)
              ? say(
                  '提案を引き継いで、新しい依頼で開発に進めます',
                  'You can carry this plan over to a new task and start development',
                )
              : footerNote(task, Boolean(detail.source_warning), detail)}
      </p>
      {folded.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-2 px-2 text-muted-foreground sm:hidden"
          aria-expanded={more}
          aria-controls={controls}
          onClick={() => setMore((open) => !open)}
        >
          {say('ほかの操作', 'More actions')}
          <ChevronDown aria-hidden="true" className={more ? 'rotate-180' : ''} />
        </Button>
      )}
      {/* 幅が足りないときは、変更・取り消しと、判断を進める操作の間で折り返す。 */}
      <div
        id={controls}
        className={`flex flex-wrap items-center justify-end gap-2 empty:hidden max-sm:grow ${folded.length > 0 ? 'max-sm:basis-full' : ''}`}
      >
        {minor.length > 0 && (
          <div className={`flex flex-wrap justify-end gap-2 ${tucked(...minor)}`}>
            {minor.map((name) => control(name, 'ghost'))}
          </div>
        )}
        {(primary || secondary.length > 0 || pullUrl) && (
          <div className="flex flex-wrap justify-end gap-2 max-sm:grow">
            {secondary.map((name) => control(name, 'outline'))}
            {pullUrl && (
              // 操作を受理した後、最新の版を読み込むまでは、前の版の確認を勧めない。
              <PullLink url={pullUrl} variant={waiting ? 'outline' : entry} />
            )}
            {primary && control(primary, 'default')}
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
        <DialogContent className={switchable ? 'sm:max-w-xl **:data-[slot=dialog-title]:pr-10' : 'sm:max-w-xl'}>
          {dialog && <ActionDialog key={dialog.serial} kind={dialog.kind} session={session} />}
          {switchable && <LanguageSelect inDialog />}
        </DialogContent>
      </Dialog>
    </footer>
  );
}

function PullLink({ url, variant }: { url: string; variant: 'default' | 'outline' }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      // relative は sr-only をこの中に収める。外すと、ページの高さに影響する。
      className={buttonVariants({ variant, className: `relative max-sm:px-2 ${EMPHASIS[variant]}` })}
    >
      {String(PULL_LINK_LABEL)}
      <ExternalLink aria-hidden="true" />
      <span className="sr-only">{say('（新しいタブで開きます）', ' (opens in a new tab)')}</span>
    </a>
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
