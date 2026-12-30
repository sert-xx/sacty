'use client';

import { BASES, nameOf } from './labels';
import { type Fact, list, short } from './model';
import { Callout, Code, Facts, Fold, Prose, TextButton, useNavigation } from './parts';
import type { DetailView, WithdrawalView } from './types';

export function Reconsideration({ view }: { view: DetailView }) {
  const r = view.reconsideration;
  if (!r) return null;
  return (
    <Callout tone="hold" title="操作の比較だけでは、以前の指摘の解消を確認できていません">
      <Prose>
        値が変わらない、消えた、測定できないなどの理由があります。依頼と照らして、この指摘を「追加修正なし」としてよいか確認してください。
      </Prose>
      <Facts
        rows={[
          ['以前の判断', r.previous],
          ['当時の比較', r.then],
          ['今回の比較', r.now],
          ['根拠の原文', r.quote],
          ['今回の説明', r.reason],
        ]}
      />
    </Callout>
  );
}

function withdrawalFacts(r: WithdrawalView): Fact[] {
  const rows: Fact[] = [
    ['問題例', r.example],
    ['必要だった結果', r.expected],
  ];
  if (r.source)
    rows.push([
      '当時の根拠',
      [nameOf(BASES, r.basis), r.source].filter(Boolean).join('　') +
        (r.amended ? '（その後に条件の訂正あり）' : ''),
    ]);
  rows.push(
    ['撤回の理由', r.reason],
    [
      '経過',
      (r.from ? `判断 ${r.from} の修正 ${r.item ?? ''} → ` : '') +
        `判断 ${r.decision} で撤回 · 差分 ${short(r.digest)}`,
    ],
  );
  if (r.rejected)
    rows.push([
      '現在の扱い',
      '人が判断を不採用にしたため、この撤回は無効です。再開後の判断で改めて確認します。',
    ]);
  return rows;
}

// 保存された判断の引用だけを出す。影響を受ける人や範囲を画面側で補わない。
export function Withdrawals({ view }: { view: DetailView }) {
  const { openRecord, openTab } = useNavigation();
  const rows = list(view.withdrawn);
  if (!rows.length) return null;
  const latest = list(view.task.decisions).length;
  const rejectable = view.judgment?.verdict === 'pass' && latest > 0 && rows.some((r) => !r.rejected);
  const item = (r: WithdrawalView, index: number) => (
    <div key={`${r.decision}:${r.from ?? 0}:${r.item ?? index}`} className="border-t border-border pt-3">
      <Facts rows={withdrawalFacts(r)} />
    </div>
  );
  return (
    <Callout tone="withdrawn" title={`以前に直すと決めた問題を ${rows.length} 件撤回しています`}>
      <Prose>依頼と照らして、撤回の理由を確認してください。</Prose>
      {rejectable && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <TextButton onClick={() => openRecord(`decision-${latest}`)}>判断の原文を開く</TextButton>
          <TextButton onClick={() => openTab('resources')}>誤りなら「関連情報」で判断を不採用にする</TextButton>
        </div>
      )}
      {rows.slice(0, 3).map(item)}
      {rows.length > 3 && (
        <Fold summary={`残り ${rows.length - 3} 件の撤回`}>
          {rows.slice(3).map((r, index) => item(r, index + 3))}
        </Fold>
      )}
    </Callout>
  );
}

export function TestEdits({ view }: { view: DetailView }) {
  const { openRecord } = useNavigation();
  const edits = list(view.test_edits);
  if (!edits.length) return null;
  return (
    <Fold summary={`失敗ログに出たテスト行に変更　${edits.length} 件`}>
      <Prose>元の失敗を開き、意図した変更か確認できます。</Prose>
      <ul className="space-y-1">
        {edits.map((edit) => (
          <li key={`${edit.ref}:${edit.file}:${edit.line}`}>
            <TextButton onClick={() => openRecord(edit.ref)}>
              <Code>
                {edit.file}:{edit.line}
              </Code>{' '}
              の原文
            </TextButton>
          </li>
        ))}
      </ul>
    </Fold>
  );
}
