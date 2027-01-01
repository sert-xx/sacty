'use client';

import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { Detail, ExampleComparison, Withdrawal } from '@/lib/types';
import { amount, BASES, short } from './labels';
import { Facts, Notice, Quote } from './parts';

export function ReconsiderationNote({ detail }: { detail: Detail }) {
  const record = detail.reconsideration;
  if (!record) return null;
  return (
    <Notice
      title={say(
        '操作の比較だけでは、以前の指摘の解消を確認できていません',
        'Comparing behavior alone does not confirm that the earlier issue is resolved',
      )}
    >
      <p>
        {say(
          '値が変わらない、消えた、測定できないなどの理由があります。依頼と照らして、この指摘を「追加修正なし」としてよいか確認してください。',
          'The value may be unchanged, missing, or impossible to measure. Check against the request whether it is right to make no further changes for this issue.',
        )}
      </p>
      <Facts
        rows={[
          [say('以前の判断', 'Earlier decision'), record.previous],
          [say('当時の比較', 'Comparison at that time'), record.then],
          [say('今回の比較', 'Current comparison'), record.now],
          [say('根拠の原文', 'Original evidence'), record.quote],
          [say('今回の説明', 'Current explanation'), record.reason],
        ]}
      />
    </Notice>
  );
}

function WithdrawalItem({ row }: { row: Withdrawal }) {
  const origin = row.from
    ? say(`判断 ${row.from} の修正 ${row.item} → `, `Decision ${row.from}, change ${row.item} → `)
    : '';
  const amended = row.amended
    ? say('（その後に条件の訂正あり）', ' (the criteria were corrected afterward)')
    : '';
  const basis = [lookup(BASES, row.basis), row.source].filter(Boolean).join(say('　', ': '));
  return (
    <div className="border-t border-border pt-2">
      <Facts
        rows={[
          [say('問題例', 'Example of the issue'), row.example],
          [say('必要だった結果', 'Required result'), row.expected],
          [say('当時の根拠', 'Basis at that time'), row.source && `${basis}${amended}`],
          [say('撤回の理由', 'Reason for withdrawal'), row.reason],
          [
            say('経過', 'History'),
            say(
              `${origin}判断 ${row.decision} で撤回 · 差分 ${short(row.digest)}`,
              `${origin}Withdrawn in decision ${row.decision} · Changes ${short(row.digest)}`,
            ),
          ],
          [
            say('現在の扱い', 'Current status'),
            row.rejected
              ? say(
                  '人が判断を不採用にしたため、この撤回は無効です。再開後の判断で改めて確認します。',
                  'This withdrawal is void because a person rejected the decision. It will be checked again in the decision after work resumes.',
                )
              : undefined,
          ],
        ]}
      />
    </div>
  );
}

const withdrawalKey = (row: Withdrawal) => `${row.decision}-${row.from ?? 0}-${row.item ?? 0}`;

export function WithdrawalsNote({ detail }: { detail: Detail }) {
  const rows = detail.withdrawn ?? [];
  if (!rows.length) return null;
  // 不採用にできるのは合格の判断だけで、それまでの撤回がすべて無効になる。
  const undoable = detail.judgment?.verdict === 'pass' && rows.some((row) => !row.rejected);
  const number = detail.task.decisions?.length ?? '';
  const rest = rows.slice(3);
  return (
    <Notice
      title={say(
        `以前に直すと決めた問題を ${rows.length} 件撤回しています`,
        `Withdrawn after being marked for fixing: ${amount(rows.length, 'issue')}`,
      )}
    >
      <p>
        {say(
          '依頼と照らして、撤回の理由を確認してください。',
          'Check the reasons for withdrawal against the request.',
        )}
        {undoable &&
          say(
            `誤りなら、「関連情報」の判断履歴で判断 ${number} を不採用にしてください。`,
            ` If they are wrong, reject decision ${number} in the decision history under “Related information”.`,
          )}
      </p>
      {rows.slice(0, 3).map((row) => (
        <WithdrawalItem key={withdrawalKey(row)} row={row} />
      ))}
      {rest.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            {say(`残り ${rest.length} 件の撤回`, amount(rest.length, 'more withdrawal'))}
          </summary>
          <div className="mt-2 grid gap-2">
            {rest.map((row) => (
              <WithdrawalItem key={withdrawalKey(row)} row={row} />
            ))}
          </div>
        </details>
      )}
    </Notice>
  );
}

// 統括の未回答の質問は指示と一緒に担当へ渡る。個別レビューの質問と不採用の理由は渡らない。
export function DirectionNotes({ detail }: { detail: Detail }) {
  const { judgment, decision, task } = detail;
  const number = task.decisions?.length ?? 0;
  const feedback = task.feedback?.filter((entry) => entry.ref === `decision-${number}`).at(-1);
  return (
    <>
      {judgment?.verdict === 'unsure' && (
        <div className="grid gap-1">
          <Quote label={say('確認中の質問', 'Open question')}>{judgment.action}</Quote>
          <p>
            {say(
              'この質問と下の指示を担当に渡します。',
              'This question and your instructions below are passed to the agent.',
            )}
          </p>
        </div>
      )}
      {Boolean(decision.questions?.length) && (
        <p>
          {say(
            '確認中の質問は担当に渡りません。前提も含めて書いてください。',
            'Open questions are not passed to the agent. Include any background it needs.',
          )}
        </p>
      )}
      {feedback?.mode === 'reject' && (
        <div className="grid gap-1">
          <Quote label={say(`判断 ${number} を不採用にした理由`, `Reason for rejecting decision ${number}`)}>
            {feedback.reason}
          </Quote>
          <p>
            {say(
              'この理由は担当に渡りません。踏まえてほしいことを下に書いてください。書いた指示は、この成果を参照する別の依頼にも渡ります。',
              'This reason is not passed to the agent. Write below what it should take into account. Your instructions are also passed to other tasks that reference this result.',
            )}
          </p>
        </div>
      )}
    </>
  );
}

function Reading({ value }: { value: string }) {
  return value === '' ? <em className="text-muted-foreground">{say('空文字', 'Empty string')}</em> : value;
}

export function ChangedExamples({ comparisons }: { comparisons: ExampleComparison[] }) {
  return comparisons.map(({ check, rows = [] }) => {
    const changed = rows.filter((row) => row.before !== row.after);
    if (!changed.length) return null;
    return (
      <details key={check}>
        <summary className="cursor-pointer text-sm">
          {say(
            `検証 ${check} の動作比較　${rows.length} 例中 ${changed.length} 例に変化`,
            `Behavior comparison for check ${check}: ${changed.length} of ${amount(rows.length, 'example')} changed`,
          )}
          <span className="ml-1 text-xs text-muted-foreground">
            {say('比較表は自動判定に使いません', 'This table is not used for automatic decisions')}
          </span>
        </summary>
        <table className="mt-2 w-full table-fixed text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                {say('入力', 'Input')}
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                {say('変更前', 'Before')}
              </th>
              <th scope="col" className="py-1 font-medium">
                {say('候補', 'Candidate')}
              </th>
            </tr>
          </thead>
          <tbody>
            {changed.map((row) => (
              <tr key={row.input} className="border-t border-border align-top wrap-anywhere">
                <th scope="row" className="py-1 pr-2 font-normal">
                  {row.input}
                </th>
                <td className="py-1 pr-2">
                  <Reading value={row.before} />
                </td>
                <td className="py-1">
                  <Reading value={row.after} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    );
  });
}
