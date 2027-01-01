// 詳細の最初に示す、今の問題、決めること、選んだ後の進み先。
// 使える操作はサーバーが示したものだけを使い、文から選択肢を増やさない。

import {
  actionLabel,
  availableActions,
  awaitsUnmet,
  continuesAnew,
  isHeld,
  isManaged,
  isPlanningQuestion,
} from '@/features/actions/available';
import type { ActionName } from '@/features/actions/contract';
import { ACTION_LABELS } from '@/features/actions/labels';
import { sentence } from '@/features/contexts/requests';
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import {
  approvesOnPull,
  publishUnconfirmed,
  pullPhase,
  reviewsPull,
  revisesMerged,
  updatesPull,
} from '@/lib/publication';
import { AGENT_STOPS, REFUSALS } from './labels';
import { type Fact, joined, list, type Notice, running, sentences } from './model';
import { unconfirmedNotice } from './pull-notice';
import type { DetailView } from './types';

const toDecide = () => say('確認したいこと', 'Question for you');
const basis = () => say('判断の根拠を見る', 'View the basis for the decision');

export function attention(view: DetailView): Notice | null {
  const { task: t, judgment: j } = view;
  if (t.state === 'blocked' && t.active)
    return {
      title: say(
        '実行環境の終了を確認できません',
        'Could not confirm that the runtime environment has stopped',
      ),
      body:
        list(view.history).at(-1)?.detail ||
        say(
          '接続先を確認して、片付けを再開してください。処理済みの工程は繰り返しません。',
          'Check the connection, then resume cleanup. Steps that are already done are not repeated.',
        ),
    };
  // PR で承認する依頼では、pullNotice が承認先と一緒に示す。
  if (['failed', 'overtaken', 'unconfirmed'].includes(pullPhase(t) ?? '')) return null;
  if (publishUnconfirmed(t)) return unconfirmedNotice(view);
  if (continuesAnew(view))
    return {
      title: say('この提案は、新しい依頼で開発に進めます', 'Continue this plan to development in a new task'),
      body: say(
        `作業環境を決めずに受け付けた相談のため、ここでは承認できません。「${ACTION_LABELS.follow}」を選び、種類が開発になっていることと、作業対象を確認してください。`,
        `This consultation was accepted without an environment, so the plan cannot be approved here. Choose “${ACTION_LABELS.follow}”, then check that the type is development and that the repository is correct.`,
      ),
    };
  if (!t.problem || running(t)) return null;
  const { code, message } = t.problem;
  const halted = ['unchanged', 'rework_limit'].includes(code);
  // 作業ごとの理由と残りは、すぐ下の「未実施の作業」に全件を示す。
  if (code === 'unmet' && list(t.unmet?.items).length)
    return {
      title: say('必要な作業を実施できないため止めました', 'Stopped because required work could not be done'),
      body: view.actions.includes('answer')
        ? say(
            `下の作業を確かめ、「${ACTION_LABELS.answer}」から結果を伝えてください。不要な作業は、不要と答えれば省けます。回答すると、止めた工程から再開します。`,
            `Check the work listed below, then report the outcome with “${ACTION_LABELS.answer}”. If some of it is not needed, say so and it will be skipped. After you answer, the task resumes from the step where it stopped.`,
          )
        : say(
            '未実施の作業が残っているため、納品や承認には進んでいません。',
            'Some work has not been done, so the task has not moved on to delivery or approval.',
          ),
      question: true,
    };
  const retries = view.actions.includes('retry');
  const refusal = lookup(REFUSALS, code);
  if (refusal)
    return {
      title: refusal,
      body: sentences(
        sentence(message),
        retries
          ? say(
              `戻った後は「${ACTION_LABELS.retry}」で、受付時に固定した内容から続けられます。`,
              `Once it is restored, use “${ACTION_LABELS.retry}” to continue from what was fixed when the task was accepted.`,
            )
          : '',
      ),
    };
  const stopped = lookup(AGENT_STOPS, code);
  if (stopped)
    return {
      title: stopped,
      body: sentences(
        sentence(message),
        retries
          ? say(
              `再開するには「${ACTION_LABELS.retry}」を選びます。`,
              `To resume, choose “${ACTION_LABELS.retry}”.`,
            )
          : '',
      ),
    };
  if (code === 'environment')
    return {
      title:
        t.stage === 'choose'
          ? say('作業環境を決められません', 'The environment could not be decided')
          : say('作業環境の確認が必要です', 'The environment needs checking'),
      body: message,
    };
  if (code === 'planning_question') return { title: toDecide(), body: message, question: true };
  if (code === 'needs_check')
    return {
      title: say('検証の追加が必要です', 'More checks are needed'),
      body: [j?.action, message].filter(Boolean).join(' '),
      evidence: basis(),
    };
  if (code === 'unsure')
    return j
      ? { title: toDecide(), body: j.action, evidence: basis(), question: true }
      : {
          title: say('判断が必要です', 'Your decision is needed'),
          body: message,
          evidence: say('保留した観点を見る', 'View the perspectives on hold'),
          question: true,
        };
  if (halted && j?.verdict === 'change')
    return {
      title: say('修正が必要です', 'Changes are needed'),
      body: `${j.action} ${message}`,
      evidence: basis(),
    };
  if (code === 'rework_limit' && t.merge)
    return {
      title: say('分担した変更が競合しました', 'Changes from separate parts conflicted'),
      body: t.repair || message,
    };
  const affected = [...new Set(list(view.decision?.blockers).map((f) => f.criterion))].sort((a, b) => a - b);
  if (halted && affected.length) {
    const numbers = joined(affected.map(String));
    return {
      title: say(
        `条件 ${numbers} に修正が必要です`,
        `Changes are needed for ${affected.length === 1 ? 'criterion' : 'criteria'} ${numbers}`,
      ),
      body: message,
      evidence: say('根拠を見る', 'View the evidence'),
    };
  }
  if (halted && list(t.checks).some((check) => check.exit !== 0))
    return {
      title: say('検証に失敗しました', 'Checks failed'),
      body: message,
      evidence: say('検証ログを見る', 'View check logs'),
    };
  return { title: say('次の操作を確認してください', 'Check what to do next'), body: message };
}

/** 問題がないときに、人が今決めること。決める操作が示されていなければ、決められるようには書かない。 */
export function decisionLead(view: DetailView): (Notice & { held?: true }) | null {
  const { task: t } = view;
  if (
    t.state === 'proposal' &&
    view.develop &&
    t.development?.conditions.implementation_stop &&
    !isHeld(view)
  ) {
    return {
      title: say('提案は届いています。実装は保留中です', 'The plan is ready. Implementation is on hold.'),
      body: say(
        '規約を見直し、この依頼で作業条件を再確認してください。',
        'Update the project rules, then recheck the working conditions here.',
      ),
    };
  }
  if (view.develop && !t.development && !isHeld(view)) {
    return view.develop === 'inspect'
      ? {
          title: say('点検はまだ実施していません', 'Inspection has not run yet'),
          body: say(
            '対象と環境を確認し、この依頼で登録済みの点検を実行できます。',
            'Choose a repository and environment to run the registered inspection here.',
          ),
        }
      : {
          title: say('開発の条件を確認してください', 'Review the working conditions'),
          body: t.input.target
            ? say(
                '下の提案と作業条件を確認できます。提案を承認するまで実装は始まりません。',
                'Check this plan and the working conditions. Implementation starts only after you approve the plan.',
              )
            : say(
                'この案はコードを読む前のものです。作業対象を選ぶと、コードを調べた上で新しい提案が届きます。',
                'This is a preliminary plan. Choose a repository to get a new plan based on its code.',
              ),
        };
  }
  if (t.state === 'proposal' && !continuesAnew(view)) {
    if (isHeld(view))
      return {
        title: say('今は提案を承認できません', 'The plan cannot be approved now'),
        body: say(
          '引き継ぎの停止か、参照元の警告があります。解消するまで、実装は始めません。',
          'Sharing is stopped, or there is a warning about the sources. Implementation will not start until this is resolved.',
        ),
        held: true,
      };
    if (!view.actions.includes('approve')) return null;
    return {
      title: say(
        'この提案で実装を始めるかを決めてください',
        'Decide whether to start implementation with this plan',
      ),
      body: sentences(
        say('承認するまで、実装は始まりません。', 'Implementation does not start until you approve.'),
        t.brief?.question
          ? say(
              `承認には、下の「${toDecide()}」への回答が必要です。`,
              `To approve, you need to answer “${toDecide()}” below.`,
            )
          : '',
      ),
    };
  }
  if (approvesOnPull(t) || !['ready', 'approved'].includes(t.state)) return null;
  if (isHeld(view))
    return {
      title: say('納品を止めています', 'Delivery is stopped'),
      body: say(
        '引き継ぎの停止か、参照元の警告があります。解消するまで、承認と公開はできません。',
        'Sharing is stopped, or there is a warning about the sources. You cannot approve or publish until this is resolved.',
      ),
      held: true,
    };
  if (t.state !== 'ready' || !view.actions.includes('accept')) return null;
  return {
    title: say('この差分を承認するかを決めてください', 'Decide whether to approve these changes'),
    body: say('承認しても、PR の作成とマージは始まりません。', 'Approving does not create or merge a PR.'),
  };
}

/** 選べる判断を、選んだ後にどこへ進むかで見分けられるようにする。示された操作だけを、同じ名前で並べる。 */
export function outcomes(view: DetailView): Fact[] {
  const { task: t } = view;
  const waiting = ['proposal', 'ready', 'approved', 'blocked', 'paused'].includes(t.state);
  // 発行した PR と、自動で PR に進む間の進め方は、PR の欄が示す。
  if (!waiting || pullPhase(t) !== null || reviewsPull(t)) return [];
  const names: readonly ActionName[] = ['approve', 'accept', 'answer', 'revise', 'amend', 'redirect'];
  const offered = availableActions(view, false);
  return names
    .filter((name) => offered.includes(name))
    .map((name): Fact => [actionLabel(name, t), destination(name, view)]);
}

function destination(name: ActionName, { task: t }: DetailView): string {
  switch (name) {
    case 'approve':
      return approvesOnPull(t)
        ? say(
            '提案の内容で実装を始めます。できた差分は、GitHub の PR で改めて確認します。',
            'Implementation starts with this plan. You then review the resulting changes separately, on the GitHub PR.',
          )
        : say(
            '提案の内容で実装を始めます。できた差分は、この画面で改めて確認します。',
            'Implementation starts with this plan. You then review the resulting changes separately, on this page.',
          );
    case 'accept':
      return say(
        '今の差分を承認済みにします。PR の作成とマージは始まりません。',
        'Marks the current changes as approved. This does not create or merge a PR.',
      );
    case 'answer':
      if (awaitsUnmet(t))
        return say(
          '伝えた結果を使い、止めた工程から再開します。',
          'The task resumes from the step where it stopped, using the outcome you report.',
        );
      return isManaged(t)
        ? say(
            '同じ差分のまま、総合判断だけをやり直します。修正が必要と判断されれば、決めた回数の範囲で直します。',
            'Only the overall decision is made again, with the same changes. If it finds that a fix is needed, the fix is made within the set number of attempts.',
          )
        : say(
            '同じ差分のまま、判断を保留した観点だけを確認し直します。',
            'Only the perspectives on hold are checked again, with the same changes.',
          );
    case 'revise':
      if (t.state === 'proposal' || t.stage === 'plan')
        return say(
          '伝えた内容で提案を作り直します。実装は始まりません。',
          'The plan is reworked based on what you write. Implementation does not start.',
        );
      if (isPlanningQuestion(t))
        return say(
          '回答を実装担当に渡し、実装を再開します。',
          'Your answer goes to the implementing agent, and implementation resumes.',
        );
      return sentences(
        say(
          '伝えた内容を、実装から直します。差分が変われば、検証からやり直します。',
          'Work goes back to implementation to make the changes you describe. If the diff changes, verification runs again.',
        ),
        t.state === 'approved' ? say('今の承認は取り消されます。', 'The current approval is revoked.') : '',
        revisesMerged(t)
          ? say(
              '前の版はマージ済みなので、同じ PR には反映できません。',
              'The previous version has been merged, so the same PR cannot be updated.',
            )
          : updatesPull(t)
            ? say(
                '反映先は、前に発行した同じ PR です。',
                'The update goes to the same PR that was issued earlier.',
              )
            : '',
      );
    case 'amend':
      return say(
        '受け入れ条件を足すか書き換え、新しい条件で確認し直します。変更できる範囲と検証コマンドは変わりません。',
        'You add or rewrite acceptance criteria, and the work is checked again against them. The files that may change and the check commands stay the same.',
      );
    case 'redirect':
      return say(
        '元の依頼に補足を加えて、相談をやり直します。',
        'The consultation starts over, with your note added to the original request.',
      );
    default:
      return '';
  }
}
