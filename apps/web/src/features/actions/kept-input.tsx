'use client';

import { Fragment, type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TextButton } from '@/features/detail/parts';
import type { Detail } from '@/lib/types';
import { type ActionSession, dialogFrame } from './action-form';
import { canReopen, canReuseText } from './available';
import type { Target, TextKind } from './contract';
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
      <Quote label="入力時の版">r{kept.revision}</Quote>
      {kept.question && <Quote label={picked ? '入力時の選択' : '入力時の質問'}>{kept.question}</Quote>}
      {kept.paths && <Quote label="入力時の修正先">{kept.paths.join('、') || '未選択'}</Quote>}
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
        <DialogTitle>{kept.draft ? '書きかけの文章を確認' : '前回の入力を確認'}</DialogTitle>
        <DialogDescription className="wrap-anywhere">{detail.task.input.title}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto leading-relaxed">
        {kept.draft ? (
          <Notice title="前の版で書いた文章があります">
            <p>
              まだ送信していません。書いた後に、依頼が r{kept.revision} から r{detail.task.revision}{' '}
              に進みました。今の状況に合うか確認してください。
            </p>
            <TextButton onClick={() => session.leave((navigation) => navigation.openTab('history'))}>
              閉じて履歴を見る
            </TextButton>
          </Notice>
        ) : (
          <Notice title="送信を確認できなかった入力があります">
            <p>
              {next
                ? '直後の記録と同じ内容なら受領済みです。破棄しても受領済みの内容は変わりません。'
                : 'この画面ではまだ受領を確認できていません。'}
            </p>
          </Notice>
        )}
        <Quote label={kept.draft ? '書きかけの文章' : '前回の入力'}>{kept.note}</Quote>
        <KeptContext kind={kind} kept={kept} />
        {next && <Quote label={`直後の記録　r${next.revision}`}>{next.detail}</Quote>}
        <Hint>
          {reusable
            ? '再利用すると入力欄に戻ります。そこで送信するまで何も送りません。選ばずに閉じても入力は残ります。'
            : '今は入力欄を使えません。必要な文章は、破棄するか閉じる前に写してください。'}
        </Hint>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={session.close}>
          戻る
        </Button>
        <Button type="button" variant="outline" onClick={onDiscard}>
          破棄する
        </Button>
        {reusable && (
          <Button type="button" variant="outline" onClick={onReuse}>
            再利用する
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
  if (kept.draft && same)
    return (
      <Notice title="書きかけの文章を戻しました">
        <p>まだ送信していません。続きを書けます。</p>
      </Notice>
    );
  return (
    <Notice title={kept.draft ? '書きかけの文章を戻しました' : '前回の入力を戻しました'}>
      <p>
        今の版（r{revision}）に合うか確認してください。
        {!same && (kept.paths || kept.picks) && '前の版での選択は引き継いでいません。選び直してください。'}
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
      破棄して書き直す
    </Button>
  );
}

/** 画面で書いている内容。question は、何に向けて書いたか。 */
export type Composed = DirectionInput & { question: string };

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
