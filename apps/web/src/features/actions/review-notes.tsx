'use client';

import { lookup } from '@/lib/lookup';
import type { Detail, ExampleComparison, Withdrawal } from '@/lib/types';
import { BASES, short } from './labels';
import { Facts, Notice, Quote } from './parts';

export function ReconsiderationNote({ detail }: { detail: Detail }) {
  const record = detail.reconsideration;
  if (!record) return null;
  return (
    <Notice title="操作の比較だけでは、以前の指摘の解消を確認できていません">
      <p>
        値が変わらない、消えた、測定できないなどの理由があります。依頼と照らして、この指摘を「追加修正なし」としてよいか確認してください。
      </p>
      <Facts
        rows={[
          ['以前の判断', record.previous],
          ['当時の比較', record.then],
          ['今回の比較', record.now],
          ['根拠の原文', record.quote],
          ['今回の説明', record.reason],
        ]}
      />
    </Notice>
  );
}

function WithdrawalItem({ row }: { row: Withdrawal }) {
  const origin = row.from ? `判断 ${row.from} の修正 ${row.item} → ` : '';
  const amended = row.amended ? '（その後に条件の訂正あり）' : '';
  return (
    <div className="border-t border-border pt-2">
      <Facts
        rows={[
          ['問題例', row.example],
          ['必要だった結果', row.expected],
          ['当時の根拠', row.source && `${lookup(BASES, row.basis) ?? ''}　${row.source}${amended}`.trim()],
          ['撤回の理由', row.reason],
          ['経過', `${origin}判断 ${row.decision} で撤回 · 差分 ${short(row.digest)}`],
          [
            '現在の扱い',
            row.rejected
              ? '人が判断を不採用にしたため、この撤回は無効です。再開後の判断で改めて確認します。'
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
  const rest = rows.slice(3);
  return (
    <Notice title={`以前に直すと決めた問題を ${rows.length} 件撤回しています`}>
      <p>
        依頼と照らして、撤回の理由を確認してください。
        {undoable &&
          `誤りなら、「関連情報」の判断履歴で判断 ${detail.task.decisions?.length ?? ''} を不採用にしてください。`}
      </p>
      {rows.slice(0, 3).map((row) => (
        <WithdrawalItem key={withdrawalKey(row)} row={row} />
      ))}
      {rest.length > 0 && (
        <details>
          <summary className="cursor-pointer">残り {rest.length} 件の撤回</summary>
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
          <Quote label="確認中の質問">{judgment.action}</Quote>
          <p>この質問と下の指示を担当に渡します。</p>
        </div>
      )}
      {Boolean(decision.questions?.length) && (
        <p>確認中の質問は担当に渡りません。前提も含めて書いてください。</p>
      )}
      {feedback?.mode === 'reject' && (
        <div className="grid gap-1">
          <Quote label={`判断 ${number} を不採用にした理由`}>{feedback.reason}</Quote>
          <p>
            この理由は担当に渡りません。踏まえてほしいことを下に書いてください。書いた指示は、この成果を参照する別の依頼にも渡ります。
          </p>
        </div>
      )}
    </>
  );
}

function Reading({ value }: { value: string }) {
  return value === '' ? <em className="text-muted-foreground">空文字</em> : value;
}

export function ChangedExamples({ comparisons }: { comparisons: ExampleComparison[] }) {
  return comparisons.map(({ check, rows = [] }) => {
    const changed = rows.filter((row) => row.before !== row.after);
    if (!changed.length) return null;
    return (
      <details key={check}>
        <summary className="cursor-pointer text-sm">
          検証 {check} の動作比較　{rows.length} 例中 {changed.length} 例に変化
          <span className="ml-1 text-xs text-muted-foreground">比較表は自動判定に使いません</span>
        </summary>
        <table className="mt-2 w-full table-fixed text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pr-2 font-medium">
                入力
              </th>
              <th scope="col" className="py-1 pr-2 font-medium">
                変更前
              </th>
              <th scope="col" className="py-1 font-medium">
                候補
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
