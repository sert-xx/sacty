'use client';

import type { ReactNode } from 'react';
import { checkNotes, SCOPE_NOTE, testEditTitle } from '@/features/detail/cautions';
import { nameOf, VERDICTS } from '@/features/detail/labels';
import { exchangeFacts, exchangeNote, revisedText, unmetAnswers } from '@/features/detail/model';
import { TextButton } from '@/features/detail/parts';
import { read, say } from '@/lib/locale';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, type ActionSession, sendFrom, useOpened } from './action-form';
import { ACTION_LABELS, amount, short } from './labels';
import { Facts, Hint, Notice, Quote } from './parts';
import { ReconsiderationNote, WithdrawalsNote } from './review-notes';
import { type UnsentEntry, unsentFor, unsentInputs } from './unsent';

type Leave = ActionSession['leave'];

export function AcceptDialog({ session }: ActionDialogProps) {
  const opened = useOpened(session);
  const { task } = opened;
  const digest = <code>{short(task.candidate?.digest)}</code>;
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="accept"
      title={ACTION_LABELS.accept}
      send={() => sendFrom(session, opened, 'accept')}
    >
      <p>
        {say(<>差分 {digest} を承認します。</>, <>You are approving changes {digest}. </>)}
        {task.github
          ? say(
              'ドラフト PR の作成は承認後に選べます。',
              'After approval, you can choose to create a draft PR.',
            )
          : say(
              '検証済みのパッチは承認後も保存できます。',
              'You can still save the verified patch after approval.',
            )}
      </p>
      <AcceptanceNotes
        detail={opened}
        unsent={unsentInputs(unsentFor(session.api), opened)}
        leave={session.leave}
      />
    </ActionForm>
  );
}

/** 承認の前に知っておくこと。当てはまるものだけを出し、確認のための入力は求めない。 */
export function AcceptanceNotes({
  detail,
  unsent,
  leave,
}: {
  detail: Detail;
  unsent: readonly UnsentEntry[];
  leave: Leave;
}) {
  return (
    <>
      {Boolean(detail.task.source_paths?.length) && <p>{read(SCOPE_NOTE)}</p>}
      <UnsentNote detail={detail} unsent={unsent} />
      <RevisionNote detail={detail} leave={leave} />
      <ReconsiderationNote detail={detail} />
      <WithdrawalsNote detail={detail} />
      <CheckNote detail={detail} leave={leave} />
      <TestEditNote detail={detail} leave={leave} />
      <UnmetNote detail={detail} />
    </>
  );
}

function UnsentNote({ detail, unsent }: { detail: Detail; unsent: readonly UnsentEntry[] }) {
  return unsent.map(({ kind, input }) => (
    <Notice
      key={kind}
      title={say(
        '送信を確認できなかった入力が残っています',
        'There is input that could not be confirmed as sent',
      )}
    >
      <p>
        {detail.actions.includes(kind)
          ? say(
              `承認しても、この入力は送られません。伝えるなら、戻って「${ACTION_LABELS[kind]}」を開き、再利用してください。`,
              `Approving does not send this input. To send it, go back, open “${ACTION_LABELS[kind]}”, and reuse it.`,
            )
          : say(
              `承認しても、この入力は送られません。伝えるなら、戻って「${ACTION_LABELS.revise}」に書いてください。`,
              `Approving does not send this input. To send it, go back and write it in “${ACTION_LABELS.revise}”.`,
            )}
      </p>
      <Quote label={say(`r${input.revision} での入力`, `Written at r${input.revision}`)}>{input.note}</Quote>
    </Notice>
  ));
}

/**
 * 直近の修正依頼から何が変わったか。止まった修正の起点の指摘、変更しなかった理由、
 * 後の報告に替わった最初の返答は、判断の材料になるので開いておく。
 */
function RevisionNote({ detail, leave }: { detail: Detail; leave: Leave }) {
  const { exchange, revised, task } = detail;
  if (!revised) return null;
  const past = (
    <TextButton onClick={() => leave((navigation) => navigation.openTab('history'))}>
      {say('承認せずに履歴のやり取りを見る', 'View the exchange in the history without approving')}
    </TextButton>
  );
  const separator = say('、', ', ');
  return (
    <div className="grid gap-1.5">
      <p>{revisedText(revised)}</p>
      {!exchange && past}
      {exchange && (
        <details open={Boolean(exchange.origin || exchange.first) || exchange.latest?.kind !== 'candidate'}>
          <summary className="cursor-pointer">
            {exchange.origin
              ? say('起点と最新の指摘、返答', 'Original and latest change requests, and the reply')
              : say('最新の指摘と返答', 'Latest change request and reply')}
          </summary>
          <div className="mt-2 grid gap-2">
            <Facts
              rows={[
                ...exchangeFacts(
                  exchange,
                  say('採用した返答はありません。', 'No reply was accepted.'),
                  false,
                  task,
                ),
                [say('変わったファイル', 'Changed files'), revised.changed?.join(separator)],
                [say('外れたファイル', 'Files no longer changed'), revised.dropped?.join(separator)],
                // 返答の後に済んだ判断を、返答とは別に示す。返答がなければ、依頼前の判断なので出さない。
                [
                  say('AI の判断', 'AI decision'),
                  exchange.latest &&
                    nameOf(VERDICTS, detail.decision.verdict, say('未判定', 'Not decided yet')),
                ],
              ]}
            />
            <Hint>{exchangeNote(exchange)}</Hint>
            {past}
          </div>
        </details>
      )}
    </div>
  );
}

const SHOWN = 3;

/** 3 件まで開いて示し、残りは件数を添えて畳む。more は、畳んだ残りの見出し。 */
function Items({ more, items }: { more: (count: number) => string; items: readonly ReactNode[] }) {
  const rest = items.slice(SHOWN);
  return (
    <>
      <ul className="grid gap-1.5">{items.slice(0, SHOWN)}</ul>
      {rest.length > 0 && (
        <details>
          <summary className="cursor-pointer">{more(rest.length)}</summary>
          <ul className="mt-2 grid gap-1.5">{rest}</ul>
        </details>
      )}
    </>
  );
}

function CheckNote({ detail, leave }: { detail: Detail; leave: Leave }) {
  const notes = checkNotes(detail);
  if (!notes.length) return null;
  return (
    <Notice title={say(`検証時の注意　${notes.length} 件`, `Verification notes: ${notes.length}`)}>
      <Items
        more={(count) => say(`残り ${count} 件の注意`, amount(count, 'more note'))}
        items={notes.map((note, index) => (
          <li key={index} className="whitespace-pre-wrap wrap-anywhere">
            {note}
          </li>
        ))}
      />
      <TextButton onClick={() => leave((navigation) => navigation.openTab('evidence'))}>
        {say('承認せずに検証の記録を見る', 'View the verification records without approving')}
      </TextButton>
    </Notice>
  );
}

function TestEditNote({ detail, leave }: { detail: Detail; leave: Leave }) {
  const edits = detail.test_edits ?? [];
  if (!edits.length) return null;
  return (
    <Notice title={testEditTitle(edits.length)}>
      <p>
        {say(
          '依頼に沿った変更か、元の失敗と見比べてください。',
          'Compare with the original failures to check that these changes follow the request.',
        )}
      </p>
      <Items
        more={(count) => say(`残り ${count} 件の変更`, amount(count, 'more change'))}
        items={edits.map(({ file, line, ref }) => (
          <li key={`${ref}:${file}:${line}`}>
            <TextButton onClick={() => leave((navigation) => navigation.openRecord(ref))}>
              {say(`${file}:${line} の元の失敗`, `Original failure at ${file}:${line}`)}
            </TextButton>
          </li>
        ))}
      />
    </Notice>
  );
}

/** 答えた人と承認する人は、同じとは限らない。 */
function UnmetNote({ detail }: { detail: Detail }) {
  const rows = unmetAnswers(detail.task);
  if (!rows.length) return null;
  return (
    <details>
      <summary className="cursor-pointer">
        {say(
          `担当が実施できず、人の回答で進めた作業　${rows.length} 件`,
          `Work the agent could not do, continued based on a person’s answer: ${rows.length}`,
        )}
      </summary>
      <div className="mt-2 grid gap-3">
        {rows.map(({ label, answer }, index) => (
          <Facts
            key={index}
            rows={[
              [say('回答', 'Answer'), `${label}${say('　', ': ')}${answer.answer}`],
              [say('未実施の作業', 'Work not done'), answer.question],
            ]}
          />
        ))}
      </div>
    </details>
  );
}
