'use client';

import type { ReactNode } from 'react';
import { nameOf, VERDICTS } from '@/features/detail/labels';
import { behaviorStatus, conclusive, exchangeFacts, exchangeNote, unmetAnswers } from '@/features/detail/model';
import { TextButton } from '@/features/detail/parts';
import type { Detail } from '@/lib/types';
import { type ActionDialogProps, ActionForm, type ActionSession, sendFrom, useOpened } from './action-form';
import { ACTION_LABELS, short } from './labels';
import { Facts, Hint, Notice, Quote } from './parts';
import { ReconsiderationNote, WithdrawalsNote } from './review-notes';
import { type UnsentEntry, unsentFor, unsentInputs } from './unsent';

type Leave = ActionSession['leave'];

export function AcceptDialog({ session }: ActionDialogProps) {
  const opened = useOpened(session);
  const { task } = opened;
  return (
    <ActionForm
      session={session}
      opened={opened}
      kind="accept"
      title={ACTION_LABELS.accept}
      send={() => sendFrom(session, opened, 'accept')}
    >
      <p>
        差分 <code>{short(task.candidate?.digest)}</code> を承認します。
        {task.github ? 'ドラフト PR の作成は承認後に選べます。' : '検証済みのパッチは承認後も保存できます。'}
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
      {Boolean(detail.task.source_paths?.length) && (
        <p>この依頼は取得範囲を絞っています。範囲の外での利用や影響は未確認です。</p>
      )}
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
    <Notice key={kind} title="送信を確認できなかった入力が残っています">
      <p>
        承認しても、この入力は送られません。伝えるなら、戻って
        {detail.actions.includes(kind)
          ? `「${ACTION_LABELS[kind]}」を開き、再利用してください。`
          : `「${ACTION_LABELS.revise}」に書いてください。`}
      </p>
      <Quote label={`r${input.revision} での入力`}>{input.note}</Quote>
    </Notice>
  ));
}

/**
 * 直近の修正依頼から何が変わったか。止まった修正の起点の指摘、変更しなかった理由、
 * 後の報告に替わった最初の返答は、判断の材料になるので開いておく。
 */
function RevisionNote({ detail, leave }: { detail: Detail; leave: Leave }) {
  const { exchange, revised } = detail;
  if (!revised) return null;
  const past = (
    <TextButton onClick={() => leave((navigation) => navigation.openTab('history'))}>
      承認せずに履歴のやり取りを見る
    </TextButton>
  );
  return (
    <div className="grid gap-1.5">
      <p>{revised.summary}</p>
      {!exchange && past}
      {exchange && (
        <details open={Boolean(exchange.origin || exchange.first) || exchange.latest?.kind !== 'candidate'}>
          <summary className="cursor-pointer">
            {exchange.origin ? '起点と最新の指摘、返答' : '最新の指摘と返答'}
          </summary>
          <div className="mt-2 grid gap-2">
            <Facts
              rows={[
                ...exchangeFacts(exchange, '採用した返答はありません。'),
                ['変わったファイル', revised.changed?.join('、')],
                ['外れたファイル', revised.dropped?.join('、')],
                // 返答の後に済んだ判断を、返答とは別に示す。返答がなければ、依頼前の判断なので出さない。
                ['AI の判断', exchange.latest && nameOf(VERDICTS, detail.decision.verdict, '未判定')],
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

/** 3 件まで開いて示し、残りは件数を添えて畳む。 */
function Items({ name, items }: { name: string; items: readonly ReactNode[] }) {
  const rest = items.slice(SHOWN);
  return (
    <>
      <ul className="grid gap-1.5">{items.slice(0, SHOWN)}</ul>
      {rest.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            残り {rest.length} 件の{name}
          </summary>
          <ul className="mt-2 grid gap-1.5">{rest}</ul>
        </details>
      )}
    </>
  );
}

/** 検証に成功していても、確かめられていないこと。サーバーが返した記録だけから作る。 */
function checkNotes({ task, comparisons = [], current_behavior_id: id, reconsideration }: Detail): string[] {
  const failed = comparisons.filter(({ rows }) => !rows?.length);
  const run = id === undefined ? undefined : task.behavior?.find((known) => known.id === id);
  // 以前の指摘との比較は、専用の注意が詳しく伝える。
  const unclear =
    run && !reconsideration && run.status !== 'skipped' && !conclusive(run) ? behaviorStatus(run).label : '';
  return [
    ...(task.check_notes ?? []),
    ...failed.map(({ check }) => `検証 ${check} の動作は、同じ入力と環境で変更前と比較できていません。`),
    ...(unclear ? [`操作の比較は「${unclear}」です。変更前後の動作の違いは確認できていません。`] : []),
  ];
}

function CheckNote({ detail, leave }: { detail: Detail; leave: Leave }) {
  const notes = checkNotes(detail);
  if (!notes.length) return null;
  return (
    <Notice title={`検証時の注意　${notes.length} 件`}>
      <Items
        name="注意"
        items={notes.map((note, index) => (
          <li key={`${index}:${note}`} className="whitespace-pre-wrap wrap-anywhere">
            {note}
          </li>
        ))}
      />
      <TextButton onClick={() => leave((navigation) => navigation.openTab('evidence'))}>
        承認せずに検証の記録を見る
      </TextButton>
    </Notice>
  );
}

function TestEditNote({ detail, leave }: { detail: Detail; leave: Leave }) {
  const edits = detail.test_edits ?? [];
  if (!edits.length) return null;
  return (
    <Notice title={`失敗ログに出たテスト行を ${edits.length} 件変更しています`}>
      <p>依頼に沿った変更か、元の失敗と見比べてください。</p>
      <Items
        name="変更"
        items={edits.map(({ file, line, ref }) => (
          <li key={`${ref}:${file}:${line}`}>
            <TextButton onClick={() => leave((navigation) => navigation.openRecord(ref))}>
              {file}:{line} の元の失敗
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
      <summary className="cursor-pointer">担当が実施できず、人の回答で進めた作業　{rows.length} 件</summary>
      <div className="mt-2 grid gap-3">
        {rows.map(({ label, answer }) => (
          <Facts
            key={label}
            rows={[
              ['回答', `${label}　${answer.answer}`],
              ['未実施の作業', answer.question],
            ]}
          />
        ))}
      </div>
    </details>
  );
}
