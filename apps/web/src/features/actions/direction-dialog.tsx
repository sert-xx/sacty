'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { lookup } from '@/lib/lookup';
import { approvesOnPull } from '@/lib/publication';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, dialogFrame, useOpened } from './action-form';
import { actionLabel, awaitsUnmet, isManaged, openQuestion, questionFor } from './available';
import type { DirectionKind } from './contract';
import { LENSES, short } from './labels';
import { Hint, NOTE_LIMIT, Notice, Quote, TextField } from './parts';
import { sendDirection } from './request';
import { DirectionNotes } from './review-notes';
import { recordAfter, type UnsentInput, unsentFor } from './unsent';

type DirectionDialogProps = ActionDialogProps & { kind: DirectionKind };

// 送信を確認できなかった入力があれば、入力欄より先に扱いを選んでもらう。
export function DirectionDialog({ kind, session }: DirectionDialogProps) {
  const store = unsentFor(session.api);
  const taskId = session.detail.task.id;
  const [kept, setKept] = useState(() => store.get(taskId, kind));
  const [choosing, setChoosing] = useState(kept !== undefined);
  if (!choosing || !kept) return <DirectionForm kind={kind} session={session} kept={kept} />;
  return (
    <UnsentChoice
      kind={kind}
      session={session}
      kept={kept}
      onReuse={() => setChoosing(false)}
      onDiscard={() => {
        store.discard(taskId, kind);
        setKept(undefined);
        setChoosing(false);
      }}
    />
  );
}

function UnsentContext({ kept }: { kept: UnsentInput }) {
  return (
    <>
      <Quote label="入力時の版">r{kept.revision}</Quote>
      {kept.question && <Quote label="入力時の質問">{kept.question}</Quote>}
      {kept.paths && <Quote label="入力時の修正先">{kept.paths.join('、')}</Quote>}
    </>
  );
}

function UnsentChoice({
  kind,
  session,
  kept,
  onReuse,
  onDiscard,
}: DirectionDialogProps & {
  kept: UnsentInput;
  onReuse: () => void;
  onDiscard: () => void;
}) {
  const { detail } = session;
  const next = recordAfter(detail.history, kind, kept);
  return (
    <div className={dialogFrame}>
      <DialogHeader className="pr-8">
        <DialogTitle>前回の入力を確認</DialogTitle>
        <DialogDescription className="wrap-anywhere">{detail.task.input.title}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto leading-relaxed">
        <Notice title="送信を確認できなかった入力があります">
          <p>
            {next
              ? '直後の記録と同じ内容なら受領済みです。破棄しても受領済みの内容は変わりません。'
              : 'この画面ではまだ受領を確認できていません。'}
          </p>
        </Notice>
        <Quote label="前回の入力">{kept.note}</Quote>
        <UnsentContext kept={kept} />
        {next && <Quote label={`直後の記録　r${next.revision}`}>{next.detail}</Quote>}
        <Hint>
          再利用すると入力欄に戻ります。そこで送信するまで何も送りません。選ばずに閉じても入力は残ります。
        </Hint>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={session.close}>
          戻る
        </Button>
        <Button type="button" variant="outline" onClick={onDiscard}>
          破棄する
        </Button>
        <Button type="button" variant="outline" onClick={onReuse}>
          再利用する
        </Button>
      </DialogFooter>
    </div>
  );
}

function DirectionForm({ kind, session, kept }: DirectionDialogProps & { kept?: UnsentInput }) {
  const opened = useOpened(session);
  const { task } = opened;
  const store = unsentFor(session.api);
  const files = task.candidate?.paths ?? [];
  // 前回の絞り込みは、選べるファイルが残っていなくても隠さずに見せる。
  const canLimit = kind === 'revise' && (kept?.paths !== undefined || files.length > 0);
  // 絞り込みは人が外すまで続く。
  const prior = kept?.paths ?? task.revision_paths ?? [];
  const [note, setNote] = useState(kept?.note ?? '');
  const [limited, setLimited] = useState(canLimit && prior.length > 0);
  const [selected, setSelected] = useState(() => files.filter((path) => prior.includes(path)));
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => noteRef.current?.focus(), []);

  const input = (text: string, limit: boolean, paths: string[]) => ({
    note: text.trim(),
    paths: limit ? paths : undefined,
  });
  // 一度送信に失敗した入力は、その後の書き直しも残す。
  const update = (text: string, limit: boolean, paths: string[]) => {
    setNote(text);
    setLimited(limit);
    setSelected(paths);
    store.edit(task.id, kind, input(text, limit, paths));
  };

  const question = questionFor(kind, opened);
  const title = actionLabel(kind, task);
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind={kind}
      title={title}
      keepsInput
      send={() =>
        sendDirection({
          api: session.api,
          store,
          opened: task,
          live: session.detail.task,
          kind,
          question: openQuestion(kind, opened),
          input: input(note, limited, selected),
        })
      }
    >
      {kept && (
        <Notice title="前回の入力を戻しました">
          <p>今の版（r{task.revision}）に合うか確認してください。</p>
          <UnsentContext kept={kept} />
        </Notice>
      )}
      <DirectionGuide kind={kind} detail={opened} />
      <TextField
        label={question || (awaitsUnmet(task) ? '確かめた結果、または不要という判断' : NOTE_LABELS[kind])}
        value={note}
        onChange={(value) => update(value, limited, selected)}
        rows={4}
        limit={NOTE_LIMIT}
        required
        inputRef={noteRef}
      />
      {canLimit && (
        <RevisionFiles
          files={files}
          limited={limited}
          selected={selected}
          onChange={(limit, paths) => update(note, limit, paths)}
        />
      )}
    </ActionForm>
  );
}

const NOTE_LABELS: Record<DirectionKind, string> = {
  revise: '変更してほしいこと',
  answer: '保留した観点への回答',
  replan: '見直したい理由、先に進めたい作業',
};

export function DirectionGuide({ kind, detail }: { kind: DirectionKind; detail: Detail }) {
  const { task, decision } = detail;
  if (kind === 'replan')
    return (
      <p>目的と受け入れ条件を保ち、完了した変更を引き継ぎます。承認済みの差分も、統合後に再確認が必要です。</p>
    );
  if (kind === 'revise')
    return (
      <>
        {task.candidate && (
          <p>
            差分 <code>{short(task.candidate.digest)}</code>{' '}
            の修正を依頼します。元の依頼と条件は引き継ぎ、差分が変われば検証からやり直します。
            {task.state === 'approved' && '今の承認は取り消されます。'}
          </p>
        )}
        {approvesOnPull(task) && task.published_url && (
          <p>
            合格すると、同じドラフト PR を更新します。終わるまで、PR
            にある前の版をマージしないでください。下書きを解除した PR は更新できません。
          </p>
        )}
        <DirectionNotes detail={detail} />
      </>
    );
  if (awaitsUnmet(task))
    return (
      <>
        <p>
          回答すると、止めた工程からやり直します。まだ確かめていない作業は、その旨を書いてください。回答が足りなければ、もう一度止めて確認します。
        </p>
        {task.unmet?.items.map(({ feature, reason, remaining }, index) => (
          <Quote key={index} label={`${index + 1}. ${feature}`}>
            {`${remaining}\n必要な理由: ${reason}`}
          </Quote>
        ))}
      </>
    );
  if (isManaged(task))
    return (
      <p>
        同じ差分と観測で総合判断だけをやり直します。変更が必要な場合は設定された修正回数の範囲で対応します。
      </p>
    );
  return (
    <>
      <p>判断を保留した観点だけを再確認します。実装を変える場合は「修正を依頼」を選んでください。</p>
      {decision.questions?.map((name) => (
        <Quote key={name} label={lookup(LENSES, name) ?? name}>
          {task.reviews?.[name]?.opinion.summary}
        </Quote>
      ))}
    </>
  );
}

function RevisionFiles({
  files,
  limited,
  selected,
  onChange,
}: {
  files: string[];
  limited: boolean;
  selected: string[];
  onChange: (limited: boolean, selected: string[]) => void;
}) {
  const toggle = (path: string, checked: boolean) =>
    onChange(
      limited,
      files.filter((file) => (file === path ? checked : selected.includes(file))),
    );
  return (
    <div className="grid gap-2">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="accent-primary"
          checked={limited}
          onChange={(event) => onChange(event.target.checked, selected)}
        />
        修正先をファイル単位で絞る
      </label>
      {limited && (
        <fieldset className="grid gap-1.5 border-l border-border pl-3">
          <legend className="mb-1.5 text-xs text-muted-foreground">変更してよいファイル</legend>
          {files.map((path) => (
            <label key={path} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={selected.includes(path)}
                onChange={(event) => toggle(path, event.target.checked)}
              />
              <span className="font-mono text-xs leading-5 wrap-anywhere">{path}</span>
            </label>
          ))}
          {!files.length && <Hint>今の差分に選べるファイルはありません。</Hint>}
        </fieldset>
      )}
      <Hint>
        選んだファイルだけを再修正します。自動修正にも適用します。制限を外すと依頼時の範囲に戻ります。
      </Hint>
    </div>
  );
}
