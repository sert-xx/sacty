'use client';

import { useEffect, useRef, useState } from 'react';
import { read, say, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { approvesOnPull, draftLifted, lacksRepair, revisesMerged } from '@/lib/publication';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, useOpened } from './action-form';
import { actionLabel, awaitsUnmet, isManaged, keptQuestion, questionFor } from './available';
import type { DirectionKind } from './contract';
import { DiscardKept, type KeptForm, KeptInput, KeptNotice, writeText } from './kept-input';
import { ACTION_LABELS, LENSES, sentences, short } from './labels';
import { Hint, NOTE_LIMIT, Quote, TextField } from './parts';
import { sendDirection } from './request';
import { DirectionNotes } from './review-notes';
import { unsentFor } from './unsent';

type DirectionDialogProps = ActionDialogProps & { kind: DirectionKind };

export function DirectionDialog({ kind, session }: DirectionDialogProps) {
  return (
    <KeptInput kind={kind} session={session}>
      {(form) => <DirectionForm kind={kind} session={session} {...form} />}
    </KeptInput>
  );
}

export function DirectionForm({ kind, session, kept, onDiscard }: DirectionDialogProps & KeptForm) {
  const opened = useOpened(session);
  const { task } = opened;
  const files = task.candidate?.paths ?? [];
  // 前回の絞り込みは、選べるファイルが残っていなくても隠さずに見せる。
  const canLimit = kind === 'revise' && (kept?.paths !== undefined || files.length > 0);
  // 絞り込みは人が外すまで続く。前の版で書いた文章には、そのとき選んだファイルも、今の版で絞られているファイルも
  // 当てはめない。絞り込みだけを残し、選び直すか制限を外すまで送らせない。
  const outdated = kept !== undefined && kept.revision !== task.revision;
  // 同じ版で書いた文章は、制限を外したことも含めて、書いたときの選択に戻す。
  const prior = (kept && !outdated ? kept.paths : task.revision_paths) ?? [];
  const [note, setNote] = useState(kept?.note ?? '');
  const [limited, setLimited] = useState(canLimit && (kept?.paths !== undefined || prior.length > 0));
  const [selected, setSelected] = useState(() =>
    outdated ? [] : files.filter((path) => prior.includes(path)),
  );
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => noteRef.current?.focus(), []);

  const input = (written: string, limit: boolean, paths: string[]) => ({
    note: written.trim(),
    paths: limit ? paths : undefined,
  });
  const update = (written: string, limit: boolean, paths: string[]) => {
    setNote(written);
    setLimited(limit);
    setSelected(paths);
    writeText(session, opened, kind, {
      ...input(written, limit, paths),
      question: keptQuestion(kind, opened),
    });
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
          store: unsentFor(session.api),
          opened: task,
          live: session.detail.task,
          kind,
          question: keptQuestion(kind, opened),
          input: input(note, limited, selected),
        })
      }
    >
      <KeptNotice kind={kind} kept={kept} revision={task.revision} />
      <DirectionGuide kind={kind} detail={opened} />
      <TextField
        label={question || read(awaitsUnmet(task) ? UNMET_LABEL : NOTE_LABELS[kind])}
        value={note}
        onChange={(value) => update(value, limited, selected)}
        rows={4}
        limit={NOTE_LIMIT}
        required
        inputRef={noteRef}
      />
      <DiscardKept kept={kept} onDiscard={onDiscard} />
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

const NOTE_LABELS: Record<DirectionKind, Text> = {
  revise: text('変更してほしいこと', 'What should change'),
  answer: text('保留した観点への回答', 'Answer to the review areas on hold'),
  replan: text('見直したい理由、先に進めたい作業', 'Why the approach should change, and what to work on first'),
};
const UNMET_LABEL = text(
  '確かめた結果、または不要という判断',
  'What you found, or your decision that it is not needed',
);

export function DirectionGuide({ kind, detail }: { kind: DirectionKind; detail: Detail }) {
  const { task, decision } = detail;
  if (kind === 'replan')
    return (
      <p>
        {say(
          '目的と受け入れ条件を保ち、完了した変更を引き継ぎます。承認済みの差分も、統合後に再確認が必要です。',
          'The goal and acceptance criteria stay the same, and completed changes are carried over. Changes already approved must also be reviewed again after they are combined.',
        )}
      </p>
    );
  if (kind === 'revise')
    return (
      <>
        {task.candidate && (
          <RevisionScope digest={task.candidate.digest} approved={task.state === 'approved'} />
        )}
        {revisesMerged(task) && (
          <p>
            {say(
              '前に発行した版はマージ済みです。直しても、同じ PR には反映できません。続きは、マージ後の基準ブランチで新しい依頼にしてください。',
              'The previously issued version has been merged. Further changes cannot be applied to the same PR. To continue, create a new task on the base branch after the merge.',
            )}
          </p>
        )}
        {approvesOnPull(task) && task.published_url && !revisesMerged(task) && (
          <p>
            {sentences(
              say(
                '合格すると、同じドラフト PR を更新します。終わるまで、PR にある前の版をマージしないでください。下書きを解除した PR は更新できません。',
                'If the revision passes, the same draft PR is updated. Until then, do not merge the previous version in the PR. A PR that is no longer a draft cannot be updated.',
              ),
              draftLifted(task) &&
                say(
                  '最後の確認では解除されていました。先に GitHub で下書きに戻してください。',
                  'It was no longer a draft when last checked. Convert it back to a draft on GitHub first.',
                ),
            )}
          </p>
        )}
        {lacksRepair(task) && (
          <p>
            {say(
              'PR のレビューが出した修正候補は使わなくなります。必要な内容は、下に書いてください。',
              'The fix proposed by the PR review will no longer be used. Write anything you need from it below.',
            )}
          </p>
        )}
        <DirectionNotes detail={detail} />
      </>
    );
  if (awaitsUnmet(task))
    return (
      <>
        <p>
          {say(
            '回答すると、止めた工程からやり直します。まだ確かめていない作業は、その旨を書いてください。回答が足りなければ、もう一度止めて確認します。',
            'After you answer, work starts again from the step that stopped. If you have not checked something yet, say so. If the answer is not enough, the task stops again to ask.',
          )}
        </p>
        {task.unmet?.items.map(({ feature, reason, remaining }, index) => (
          <Quote key={index} label={`${index + 1}. ${feature}`}>
            {`${remaining}\n${say('必要な理由', 'Why it is needed')}: ${reason}`}
          </Quote>
        ))}
      </>
    );
  if (isManaged(task))
    return (
      <p>
        {say(
          '同じ差分と観測で総合判断だけをやり直します。変更が必要な場合は設定された修正回数の範囲で対応します。',
          'Only the overall decision is made again, using the same changes and observations. If changes are needed, they are made within the configured number of fixes.',
        )}
      </p>
    );
  return (
    <>
      <p>
        {say(
          `判断を保留した観点だけを再確認します。実装を変える場合は「${ACTION_LABELS.revise}」を選んでください。`,
          `Only the review areas on hold are checked again. To change the implementation, choose “${ACTION_LABELS.revise}”.`,
        )}
      </p>
      {decision.questions?.map((name) => (
        <Quote key={name} label={lookup(LENSES, name) ?? name}>
          {task.reviews?.[name]?.opinion.summary}
        </Quote>
      ))}
    </>
  );
}

function RevisionScope({ digest, approved }: { digest: string; approved: boolean }) {
  const version = <code>{short(digest)}</code>;
  return (
    <p>
      {say(<>差分 {version} の修正を依頼します。</>, <>You are requesting a revision of changes {version}. </>)}
      {sentences(
        say(
          '元の依頼と条件は引き継ぎ、差分が変われば検証からやり直します。',
          'The original request and criteria are carried over. If the changes differ, verification starts again.',
        ),
        approved && say('今の承認は取り消されます。', 'The current approval will be revoked.'),
      )}
    </p>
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
        {say('修正先をファイル単位で絞る', 'Limit the revision to specific files')}
      </label>
      {limited && (
        <fieldset className="grid gap-1.5 border-l border-border pl-3">
          <legend className="mb-1.5 text-xs text-muted-foreground">
            {say('変更してよいファイル', 'Files that may be changed')}
          </legend>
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
          {!files.length && (
            <Hint>
              {say(
                '今の差分に選べるファイルはありません。',
                'There are no files to select in the current changes.',
              )}
            </Hint>
          )}
        </fieldset>
      )}
      <Hint>
        {say(
          '選んだファイルだけを再修正します。自動修正にも適用します。制限を外すと依頼時の範囲に戻ります。',
          'Only the selected files are revised. This also applies to automatic fixes. Removing the limit restores the scope set in the request.',
        )}
      </Hint>
    </div>
  );
}
