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
import { type Fact, list, type Notice, running } from './model';
import { unconfirmedNotice } from './pull-notice';
import type { DetailView } from './types';

export function attention(view: DetailView): Notice | null {
  const { task: t, judgment: j } = view;
  if (t.state === 'blocked' && t.active)
    return {
      title: '実行環境の終了を確認できません',
      body:
        list(view.history).at(-1)?.detail ||
        '接続先を確認して、片付けを再開してください。処理済みの工程は繰り返しません。',
    };
  // PR で承認する依頼では、pullNotice が承認先と一緒に示す。
  if (['failed', 'overtaken', 'unconfirmed'].includes(pullPhase(t) ?? '')) return null;
  if (publishUnconfirmed(t)) return unconfirmedNotice(view);
  if (continuesAnew(view))
    return {
      title: 'この提案は、新しい依頼で開発に進めます',
      body: `作業環境を決めずに受け付けた相談のため、ここでは承認できません。「${ACTION_LABELS.follow}」を選び、種類が開発になっていることと、作業対象を確認してください。`,
    };
  if (!t.problem || running(t)) return null;
  const { code, message } = t.problem;
  const halted = ['unchanged', 'rework_limit'].includes(code);
  // 作業ごとの理由と残りは、すぐ下の「未実施の作業」に全件を示す。
  if (code === 'unmet' && list(t.unmet?.items).length)
    return {
      title: '必要な作業を実施できないため止めました',
      body: view.actions.includes('answer')
        ? `下の作業を確かめ、「${ACTION_LABELS.answer}」から結果を伝えてください。不要な作業は、不要と答えれば省けます。回答すると、止めた工程から再開します。`
        : '未実施の作業が残っているため、納品や承認には進んでいません。',
      question: true,
    };
  const refusal = lookup(REFUSALS, code);
  if (refusal)
    return {
      title: refusal,
      body: [
        `${message.replace(/。$/, '')}。`,
        view.actions.includes('retry')
          ? `戻った後は「${ACTION_LABELS.retry}」で、受付時に固定した内容から続けられます。`
          : '',
      ].join(''),
    };
  const stopped = lookup(AGENT_STOPS, code);
  if (stopped)
    return {
      title: stopped,
      body: [
        `${message.replace(/。$/, '')}。`,
        view.actions.includes('retry') ? `再開するには「${ACTION_LABELS.retry}」を選びます。` : '',
      ].join(''),
    };
  if (code === 'environment')
    return {
      title: t.stage === 'choose' ? '作業環境を決められません' : '作業環境の確認が必要です',
      body: message,
    };
  if (code === 'planning_question') return { title: '確認したいこと', body: message, question: true };
  if (code === 'needs_check')
    return {
      title: '検証の追加が必要です',
      body: [j?.action, message].filter(Boolean).join(' '),
      evidence: '判断の根拠を見る',
    };
  if (code === 'unsure')
    return j
      ? { title: '確認したいこと', body: j.action, evidence: '判断の根拠を見る', question: true }
      : { title: '判断が必要です', body: message, evidence: '保留した観点を見る', question: true };
  if (halted && j?.verdict === 'change')
    return {
      title: '修正が必要です',
      body: `${j.action} ${message}`,
      evidence: '判断の根拠を見る',
    };
  if (code === 'rework_limit' && t.merge)
    return { title: '分担した変更が競合しました', body: t.repair || message };
  const affected = [...new Set(list(view.decision?.blockers).map((f) => f.criterion))].sort((a, b) => a - b);
  if (halted && affected.length)
    return {
      title: `条件 ${affected.join('、')} に修正が必要です`,
      body: message,
      evidence: '根拠を見る',
    };
  if (halted && list(t.checks).some((check) => check.exit !== 0))
    return { title: '検証に失敗しました', body: message, evidence: '検証ログを見る' };
  return { title: '次の操作を確認してください', body: message };
}

/** 問題がないときに、人が今決めること。決める操作が示されていなければ、決められるようには書かない。 */
export function decisionLead(view: DetailView): (Notice & { held?: true }) | null {
  const { task: t } = view;
  const reason = '引き継ぎの停止か、参照元の警告があります。解消するまで、';
  if (t.state === 'proposal' && !continuesAnew(view)) {
    if (isHeld(view))
      return { title: '今は提案を承認できません', body: `${reason}実装は始めません。`, held: true };
    if (!view.actions.includes('approve')) return null;
    return {
      title: 'この提案で実装を始めるかを決めてください',
      body: `承認するまで、実装は始まりません。${t.brief?.question ? '承認には、下の「確認したいこと」への回答が必要です。' : ''}`,
    };
  }
  if (approvesOnPull(t) || !['ready', 'approved'].includes(t.state)) return null;
  if (isHeld(view))
    return { title: '納品を止めています', body: `${reason}承認と公開はできません。`, held: true };
  if (t.state !== 'ready' || !view.actions.includes('accept')) return null;
  return {
    title: 'この差分を承認するかを決めてください',
    body: '承認しても、PR の作成とマージは始まりません。',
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
      return `提案の内容で実装を始めます。できた差分は、${approvesOnPull(t) ? 'GitHub の PR' : 'この画面'}で改めて確認します。`;
    case 'accept':
      return '今の差分を承認済みにします。PR の作成とマージは始まりません。';
    case 'answer':
      if (awaitsUnmet(t)) return '伝えた結果を使い、止めた工程から再開します。';
      return isManaged(t)
        ? '同じ差分のまま、総合判断だけをやり直します。修正が必要と判断されれば、決めた回数の範囲で直します。'
        : '同じ差分のまま、判断を保留した観点だけを確認し直します。';
    case 'revise':
      if (t.state === 'proposal' || t.stage === 'plan')
        return '伝えた内容で提案を作り直します。実装は始まりません。';
      if (isPlanningQuestion(t)) return '回答を実装担当に渡し、実装を再開します。';
      return [
        '伝えた内容を、実装から直します。差分が変われば、検証からやり直します。',
        t.state === 'approved' ? '今の承認は取り消されます。' : '',
        revisesMerged(t)
          ? '前の版はマージ済みなので、同じ PR には反映できません。'
          : updatesPull(t)
            ? '反映先は、前に発行した同じ PR です。'
            : '',
      ].join('');
    case 'amend':
      return '受け入れ条件を足すか書き換え、新しい条件で確認し直します。変更できる範囲と検証コマンドは変わりません。';
    case 'redirect':
      return '元の依頼に補足を加えて、相談をやり直します。';
    default:
      return '';
  }
}
