'use client';

import { availableActions, trialWithdrawn } from '@/features/actions/available';
import { ACTION_LABELS, amount, sentences } from '@/features/actions/labels';
import { read, say, text } from '@/lib/locale';
import { correctionPath } from '@/lib/publication';
import { BASES, nameOf } from './labels';
import { behaviorStatus, conclusive, type Fact, list, short, unmetAnswers } from './model';
import { Callout, Code, Facts, Fold, Prose, TextButton, useNavigation } from './parts';
import type { BehaviorView, DetailView, WithdrawalView } from './types';

export const SCOPE_NOTE = text(
  'この依頼は取得範囲を絞っています。範囲の外での利用や影響は未確認です。',
  'This task retrieves only part of the repository. Usage and effects outside that scope are unconfirmed.',
);

export const testEditTitle = (count: number): string =>
  say(
    `失敗ログに出たテスト行を ${count} 件変更しています`,
    `Changed ${amount(count, 'test line')} that appeared in failure logs`,
  );

/** 今の差分で測った操作。以前の候補の比較は返さない。 */
export const measuredRun = ({ current_behavior_id: id, task }: DetailView): BehaviorView | undefined =>
  id === undefined ? undefined : list(task.behavior).find((run) => run.id === id);

/** 検証に成功していても、確かめられていないこと。サーバーが返した記録だけから作る。 */
export function checkNotes(view: DetailView): string[] {
  const failed = list(view.comparisons).filter(({ rows }) => !rows?.length);
  const run = measuredRun(view);
  // 以前の指摘との比較は、専用の注意が詳しく伝える。
  const unclear =
    run && !view.reconsideration && run.status !== 'skipped' && !conclusive(run)
      ? behaviorStatus(run).label
      : '';
  return [
    ...list(view.task.check_notes),
    ...failed.map(({ check }) =>
      say(
        `検証 ${check} の動作は、同じ入力と環境で変更前と比較できていません。`,
        `The behavior in check ${check} could not be compared with the version before the change using the same input and environment.`,
      ),
    ),
    ...(unclear
      ? [
          say(
            `操作の比較は「${unclear}」です。変更前後の動作の違いは確認できていません。`,
            `The operation comparison is “${unclear}”. Differences in behavior before and after the change have not been confirmed.`,
          ),
        ]
      : []),
  ];
}

/**
 * 差分をどこで承認する人にも伝える注意。
 * 送れていない入力のように、この画面を使う本人だけに関わるものは含めない。
 */
export function sharedCautions(view: DetailView): string[] {
  const edits = list(view.test_edits).length;
  const unmet = unmetAnswers(view.task).length;
  return [
    ...(list(view.task.source_paths).length ? [read(SCOPE_NOTE)] : []),
    ...checkNotes(view),
    ...(edits
      ? [
          say(
            `${testEditTitle(edits)}。依頼に沿った変更か、元の失敗と見比べてください。`,
            `${testEditTitle(edits)}. Compare with the original failures to check that these changes follow the request.`,
          ),
        ]
      : []),
    ...(unmet
      ? [
          say(
            `担当が実施できず、人の回答で進めた作業が ${unmet} 件あります。`,
            `Work the agent could not do, continued based on a person’s answer: ${unmet}.`,
          ),
        ]
      : []),
  ];
}

export function Reconsideration({ view }: { view: DetailView }) {
  const r = view.reconsideration;
  if (!r) return null;
  return (
    <Callout
      tone="hold"
      title={say(
        '操作の比較だけでは、以前の指摘の解消を確認できていません',
        'The operation comparison alone does not confirm that the earlier issue is resolved',
      )}
    >
      <Prose>
        {say(
          '値が変わらない、消えた、測定できないなどの理由があります。依頼と照らして、この指摘を「追加修正なし」としてよいか確認してください。',
          'The value may be unchanged, missing, or impossible to measure. Check against the request whether “No further changes” is right for this issue.',
        )}
      </Prose>
      <Facts
        rows={[
          [say('以前の判断', 'Earlier decision'), r.previous],
          [say('当時の比較', 'Comparison at that time'), r.then],
          [say('今回の比較', 'Current comparison'), r.now],
          [say('根拠の原文', 'Original evidence'), r.quote],
          [say('今回の説明', 'Current explanation'), r.reason],
        ]}
      />
    </Callout>
  );
}

function withdrawalFacts(r: WithdrawalView, asksAgain: boolean): Fact[] {
  const rows: Fact[] = [
    [say('問題例', 'Example of the issue'), r.example],
    [say('必要だった結果', 'Required result'), r.expected],
  ];
  if (r.source)
    rows.push([
      say('当時の根拠', 'Basis at that time'),
      [nameOf(BASES, r.basis), r.source].filter(Boolean).join(say('　', ': ')) +
        (r.amended ? say('（その後に条件の訂正あり）', ' (the criteria were corrected afterward)') : ''),
    ]);
  const origin = r.from
    ? say(`判断 ${r.from} の修正 ${r.item ?? ''} → `, `Decision ${r.from}, fix ${r.item ?? ''} → `)
    : '';
  rows.push(
    [say('撤回の理由', 'Reason for withdrawal'), r.reason],
    [
      say('経過', 'History'),
      origin +
        say(
          `判断 ${r.decision} で撤回 · 差分 ${short(r.digest)}`,
          `Withdrawn in decision ${r.decision} · Diff ${short(r.digest)}`,
        ),
    ],
  );
  if (r.rejected)
    rows.push([
      say('現在の扱い', 'Current status'),
      sentences(
        say(
          '人が判断を不採用にしたため、この撤回は無効です。',
          'This withdrawal is void because a person rejected the decision.',
        ),
        asksAgain
          ? say(
              '再開後の判断で改めて確認します。',
              'It will be checked again in the decision after work resumes.',
            )
          : '',
      ),
    ]);
  return rows;
}

/** 不採用を勧められない段階で、撤回が誤りだったときにすること。 */
function correctionAdvice(view: DetailView, path: 'pull' | 'none'): string {
  const { task } = view;
  const { revise } = ACTION_LABELS;
  if (path === 'none')
    return say(
      '撤回が誤りなら、問題例と必要な結果を新しい依頼に書いてください。この依頼では、もう修正を反映できません。',
      'If the withdrawal is wrong, write the example of the issue and the required result in a new task. This task can no longer apply changes.',
    );
  if (trialWithdrawn(task))
    return say(
      `引き継ぎを停止しているため、同じ PR を直せません。直すには、「関連情報」で不採用などの追記を解除し、「成果の引き継ぎ」で再開してから、問題例と必要な結果を「${revise}」に書いてください。不採用を解除すると、撤回は有効に戻ります。`,
      `The same PR cannot be fixed because sharing is stopped. To fix it, clear the rejection or similar notes under “Related information”, resume sharing under “Result sharing”, and then write the example of the issue and the required result in “${revise}”. Clearing the rejection makes the withdrawal take effect again.`,
    );
  return availableActions(view, false).includes('revise')
    ? say(
        `撤回が誤りなら、不採用にせず、問題例と必要な結果を「${revise}」に書いてください。不採用にすると、再開するまで同じ PR を直せません。`,
        `If the withdrawal is wrong, do not reject the decision. Write the example of the issue and the required result in “${revise}”. If you reject it, the same PR cannot be fixed until sharing is resumed.`,
      )
    : say(
        `撤回が誤りで直したいときも、不採用にしないでください。再開するまで同じ PR を直せなくなります。「${revise}」を選べるようになったら、問題例と必要な結果を書いてください。`,
        `Even if the withdrawal is wrong and you want it fixed, do not reject the decision. The same PR could not be fixed until sharing is resumed. When “${revise}” becomes available, write the example of the issue and the required result there.`,
      );
}

// 保存された判断の引用だけを出す。影響を受ける人や範囲を画面側で補わない。
export function Withdrawals({ view }: { view: DetailView }) {
  const { openRecord, openTab } = useNavigation();
  const rows = list(view.withdrawn);
  if (!rows.length) return null;
  const latest = list(view.task.decisions).length;
  const path = correctionPath(view.task);
  // 止めた版の PR を直すには不採用の解除が要り、解除すると撤回は有効に戻る。確認し直すとは伝えない。
  const halted = path === 'pull' && trialWithdrawn(view.task);
  const asksAgain = path !== 'none' && !halted;
  const correctable =
    view.judgment?.verdict === 'pass' && latest > 0 && (halted || rows.some((r) => !r.rejected));
  const item = (r: WithdrawalView, index: number) => (
    <div key={`${r.decision}:${r.from ?? 0}:${r.item ?? index}`} className="border-t border-border pt-3">
      <Facts rows={withdrawalFacts(r, asksAgain)} />
    </div>
  );
  return (
    <Callout
      tone="withdrawn"
      title={say(
        `以前に直すと決めた問題を ${rows.length} 件撤回しています`,
        `Withdrawn after being marked for fixing: ${amount(rows.length, 'issue')}`,
      )}
    >
      <Prose>
        {say(
          '依頼と照らして、撤回の理由を確認してください。',
          'Check the reasons for withdrawal against the request.',
        )}
      </Prose>
      {correctable && path !== 'task' && <Prose>{correctionAdvice(view, path)}</Prose>}
      {correctable && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <TextButton onClick={() => openRecord(`decision-${latest}`)}>
            {say('判断の原文を開く', 'Open the original decision')}
          </TextButton>
          {path === 'task' && (
            <TextButton onClick={() => openTab('resources')}>
              {say(
                '誤りなら「関連情報」で判断を不採用にする',
                'If it is wrong, reject the decision under “Related information”',
              )}
            </TextButton>
          )}
          {halted && (
            <TextButton onClick={() => openTab('resources')}>
              {say('「関連情報」を開く', 'Open “Related information”')}
            </TextButton>
          )}
        </div>
      )}
      {rows.slice(0, 3).map(item)}
      {rows.length > 3 && (
        <Fold summary={say(`残り ${rows.length - 3} 件の撤回`, amount(rows.length - 3, 'more withdrawal'))}>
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
    <Fold
      summary={say(
        `失敗ログに出たテスト行に変更　${edits.length} 件`,
        `Changes to test lines that appeared in failure logs: ${edits.length}`,
      )}
    >
      <Prose>
        {say(
          '元の失敗を開き、意図した変更か確認できます。',
          'You can open the original failure to check whether the change was intended.',
        )}
      </Prose>
      <ul className="space-y-1">
        {edits.map((edit) => {
          const place = (
            <Code>
              {edit.file}:{edit.line}
            </Code>
          );
          return (
            <li key={`${edit.ref}:${edit.file}:${edit.line}`}>
              <TextButton onClick={() => openRecord(edit.ref)}>
                {say(<>{place} の原文</>, <>Original failure at {place}</>)}
              </TextButton>
            </li>
          );
        })}
      </ul>
    </Fold>
  );
}
