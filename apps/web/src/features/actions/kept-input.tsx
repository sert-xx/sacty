'use client';

import { Fragment, type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TextButton } from '@/features/detail/parts';
import { read, say, type Text } from '@/lib/locale';
import type { Detail } from '@/lib/types';
import { type ActionSession, dialogFrame } from './action-form';
import { canReopen, canReuseText } from './available';
import type { Target, TextKind } from './contract';
import { sentences } from './labels';
import { Hint, Notice, Quote } from './parts';
import { type ActionFields, sendText } from './request';
import { type DirectionInput, needsChoice, recordAfter, type UnsentInput, unsentFor } from './unsent';

/** 入力欄に渡す、前の入力の扱い。 */
export interface KeptForm {
  // 欄に戻す入力。なければ空の欄から始める。
  kept?: UnsentInput;
  // 扱いを選んで入力欄に移った直後か。押したボタンが消えるので、文章の欄にフォーカスを移す。
  resumed: boolean;
  onDiscard: () => void;
}

interface KeptInputProps {
  kind: TextKind;
  session: ActionSession;
  children: (form: KeptForm) => ReactNode;
}

// 前の入力があれば、入力欄より先に扱いを選んでもらう。同じ版の書きかけだけは、そのまま欄に戻す。
export function KeptInput({ kind, session, children }: KeptInputProps) {
  const { task } = session.detail;
  const store = unsentFor(session.api);
  const [kept, setKept] = useState(() => store.get(task.id, kind));
  const [choosing, setChoosing] = useState(() => kept !== undefined && needsChoice(kept, task.revision));
  const [round, setRound] = useState(0);
  const enter = () => {
    setChoosing(false);
    setRound((count) => count + 1);
  };
  const discard = () => {
    store.discard(task.id, kind);
    // 使えなくなった操作と、確認を挟まずに始まる操作の入力欄は開かない。
    if (!canReopen(kind, session.detail)) {
      session.close();
      return;
    }
    setKept(undefined);
    enter();
  };
  if (choosing && kept)
    return (
      <KeptChoice
        kind={kind}
        session={session}
        kept={kept}
        reusable={canReuseText(kind, session.detail)}
        onReuse={enter}
        onDiscard={discard}
      />
    );
  return <Fragment key={round}>{children({ kept, resumed: round > 0, onDiscard: discard })}</Fragment>;
}

function KeptContext({ kind, kept }: { kind: TextKind; kept: UnsentInput }) {
  const picked = kind === 'amend' || kind === 'redirect';
  return (
    <>
      <Quote label={say('入力時の版', 'Version when written')}>r{kept.revision}</Quote>
      {kept.question && (
        <Quote
          label={
            picked
              ? say('入力時の選択', 'Selection when written')
              : say('入力時の質問', 'Question when written')
          }
        >
          {read(kept.question)}
        </Quote>
      )}
      {kept.paths && (
        <Quote label={say('入力時の修正先', 'Files selected when written')}>
          {kept.paths.join(say('、', ', ')) || say('未選択', 'None')}
        </Quote>
      )}
    </>
  );
}

function KeptChoice({
  kind,
  session,
  kept,
  reusable,
  onReuse,
  onDiscard,
}: {
  kind: TextKind;
  session: ActionSession;
  kept: UnsentInput;
  reusable: boolean;
  onReuse: () => void;
  onDiscard: () => void;
}) {
  const { detail } = session;
  const next = kept.draft ? undefined : recordAfter(detail.history, kind, kept);
  return (
    <div className={dialogFrame}>
      <DialogHeader className="pr-8">
        <DialogTitle>
          {kept.draft
            ? say('書きかけの文章を確認', 'Review your draft')
            : say('前回の入力を確認', 'Review your previous input')}
        </DialogTitle>
        <DialogDescription className="wrap-anywhere">{detail.task.input.title}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto leading-relaxed">
        {kept.draft ? (
          <Notice title={say('前の版で書いた文章があります', 'You have text written for an earlier version')}>
            <p>
              {say(
                `まだ送信していません。書いた後に、依頼が r${kept.revision} から r${detail.task.revision} に進みました。今の状況に合うか確認してください。`,
                `It has not been sent. After you wrote it, the task moved from r${kept.revision} to r${detail.task.revision}. Check that it still fits the current situation.`,
              )}
            </p>
            <TextButton onClick={() => session.leave((navigation) => navigation.openTab('history'))}>
              {say('閉じて履歴を見る', 'Close and view the history')}
            </TextButton>
          </Notice>
        ) : (
          <Notice
            title={say(
              '送信を確認できなかった入力があります',
              'There is input that could not be confirmed as sent',
            )}
          >
            <p>
              {next
                ? say(
                    '直後の記録と同じ内容なら受領済みです。破棄しても受領済みの内容は変わりません。',
                    'If it matches the next record, it was received. Discarding it here does not change what was received.',
                  )
                : say(
                    'この画面ではまだ受領を確認できていません。',
                    'This screen has not yet confirmed that it was received.',
                  )}
            </p>
          </Notice>
        )}
        <Quote
          label={kept.draft ? say('書きかけの文章', 'Your draft') : say('前回の入力', 'Your previous input')}
        >
          {kept.note}
        </Quote>
        <KeptContext kind={kind} kept={kept} />
        {next && (
          <Quote label={say(`直後の記録　r${next.revision}`, `Next record · r${next.revision}`)}>
            {next.detail}
          </Quote>
        )}
        <Hint>
          {reusable
            ? say(
                '再利用すると入力欄に戻ります。そこで送信するまで何も送りません。選ばずに閉じても入力は残ります。',
                'Reusing it puts it back in the input field. Nothing is sent until you submit it there. If you close without choosing, your input is kept.',
              )
            : say(
                '今は入力欄を使えません。必要な文章は、破棄するか閉じる前に写してください。',
                'The input field is not available right now. Copy any text you need before discarding it or closing.',
              )}
        </Hint>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={session.close}>
          {say('戻る', 'Back')}
        </Button>
        <Button type="button" variant="outline" onClick={onDiscard}>
          {say('破棄する', 'Discard')}
        </Button>
        {reusable && (
          <Button type="button" variant="outline" onClick={onReuse}>
            {say('再利用する', 'Reuse')}
          </Button>
        )}
      </DialogFooter>
    </div>
  );
}

/** 欄に戻した文章が、いつ何に向けて書いたものか。 */
export function KeptNotice({ kind, kept, revision }: { kind: TextKind; kept?: UnsentInput; revision: number }) {
  if (!kept) return null;
  const same = kept.revision === revision;
  const title = kept.draft
    ? say('書きかけの文章を戻しました', 'Your draft has been restored')
    : say('前回の入力を戻しました', 'Your previous input has been restored');
  if (kept.draft && same)
    return (
      <Notice title={title}>
        <p>
          {say('まだ送信していません。続きを書けます。', 'It has not been sent. You can continue writing.')}
        </p>
      </Notice>
    );
  const repick = !same && (kept.paths !== undefined || kept.picks !== undefined);
  return (
    <Notice title={title}>
      <p>
        {sentences(
          say(
            `今の版（r${revision}）に合うか確認してください。`,
            `Check that it fits the current version (r${revision}).`,
          ),
          repick &&
            say(
              '前の版での選択は引き継いでいません。選び直してください。',
              'Selections made for the earlier version were not carried over. Select them again.',
            ),
        )}
      </p>
      <KeptContext kind={kind} kept={kept} />
    </Notice>
  );
}

/** 戻した文章を捨てて、空の欄から書き直す。誤って選ばないよう、文章の欄より後ろに置く。 */
export function DiscardKept({ kept, onDiscard }: Pick<KeptForm, 'kept' | 'onDiscard'>) {
  if (!kept) return null;
  return (
    <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={onDiscard}>
      {say('破棄して書き直す', 'Discard and start again')}
    </Button>
  );
}

/** 画面で書いている内容。question は、何に向けて書いたか。 */
export type Composed = DirectionInput & { question: Text | string };

export function writeText(
  { api }: ActionSession,
  { task }: Detail,
  kind: TextKind,
  { note, ...rest }: Composed,
): void {
  unsentFor(api).write(task.id, kind, { ...rest, note: note.trim(), revision: task.revision });
}

export function sendTextFrom(
  { api, detail }: ActionSession,
  opened: Detail,
  kind: TextKind,
  { question, note, ...rest }: Composed,
  fields: ActionFields,
): Promise<Target> {
  return sendText(
    {
      api,
      store: unsentFor(api),
      opened: opened.task,
      live: detail.task,
      kind,
      question,
      input: { ...rest, note: note.trim() },
    },
    fields,
  );
}
