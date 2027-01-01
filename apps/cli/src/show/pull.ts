/** What a person learns about a change that is decided on GitHub instead of here. */
import { ActionKind, type Detail, type PullRequestStatus, State, type Task } from '@sacty/contracts/task';
import { mergedMeanwhile, overtaken } from '@sacty/domain/task';

import { pullStatus, reviewsPull, row, shortDigest, stoppedTrial, watchFailed } from '../extra/output.js';

const advice: Readonly<Record<PullRequestStatus, string>> = {
  open: 'GitHub で差分を確認し、承認とマージをします。レビューの承認だけでは納品は完了しません。自動ではマージしません。',
  closed: '納品は完了していません。続けるなら、GitHub で PR を開き直してから照合します。',
  changed:
    '納品は完了していません。PR の内容が、検証して発行した版と一致しません。マージ済みでも、発行した版の納品とは扱いません。GitHub で変更を確かめてください。',
  merged: '発行した版がマージされ、納品は完了しました。',
};

interface HeldAdvice {
  now: string;
  /** What leads on once nothing holds the version any more. */
  next: string;
  end: string;
}

const unmerged =
  'この PR はマージしません。GitHub でのマージは止まらないので、マージを防ぐには PR を閉じます。';
const another = '必要な変更は新しい依頼に書きます。この成果は参照元にできません';

/** Replaces the advice above while the version must not be used. A merge needs none, because it is a fact. */
const heldAdvice: Readonly<Record<Exclude<PullRequestStatus, 'merged'>, HeldAdvice>> = {
  open: {
    now: unmerged,
    next: 'revise で直すか、そのまま使うかを人が決めます',
    end: `GitHub で PR を閉じます。${another}`,
  },
  changed: {
    now: `納品は完了していません。PR の内容も、検証して発行した版と一致しません。${unmerged}`,
    next: 'GitHub で PR を発行した版に戻し、照合します',
    end: `GitHub で PR を閉じます。${another}`,
  },
  closed: {
    now: '納品は完了していません。PR はマージされずに閉じられています。',
    next: 'GitHub で PR を開き直し、照合します',
    end: `PR の操作は要りません。${another}`,
  },
};

/**
 * Whether the current version must not be used now: a person has stopped it, or the use of
 * its sources cannot be confirmed. GitHub still permits the merge, so nothing may suggest it.
 */
export function isHeld({ source_warning: warning, task }: Detail): boolean {
  return Boolean(warning) || stoppedTrial(task) !== undefined;
}

/** The task alone does not tell about its sources, but a revision of a published version relies on them. */
export function offeredActions(detail: Detail): readonly ActionKind[] {
  const { actions, task } = detail;
  const halted = task.pr_first === true && task.state === State.published && isHeld(detail);
  return halted ? actions.filter((kind) => kind !== ActionKind.revise) : actions;
}

/**
 * Whether a revision is on its way to the pull request, which still has the version
 * before it. Nobody should merge that one or start another pull request meanwhile.
 */
export function updatesPull(task: Task): boolean {
  const { pr_first: first, pr_previous: previous, state } = task;
  if (first !== true || previous === undefined || overtaken(task) || reviewsPull(task)) return false;
  return state !== State.published && state !== State.canceled;
}

/** Whatever becomes of a revision, the pull request stays. Empty without one on its way. */
export function keptLines(task: Task): string[] {
  if (!updatesPull(task)) return [];
  const advice = mergedMeanwhile(task)
    ? 'PR はマージ済みです。途中の修正は含まれず、再開しても反映できません。続きは新しい依頼にします'
    : '前に発行した PR は残っています。更新が終わるまで、マージや下書きの解除はしません';
  return [row('前に発行した版', shortDigest(task.pr_previous ?? ''), advice)];
}

/** Without this, the last result would look like the present one. The history has the reason. */
function watchLines(task: Task): string[] {
  if (!watchFailed(task)) return [];
  const advice =
    'PR の状態、投稿、CI、レビューは、最後に確認できた時点のものです。今の状態は GitHub で確かめます';
  return [row('PR の自動確認', '失敗', advice), row('  理由', `history ${task.id}`)];
}

/** Named from the start, because nobody is asked again before the draft is written. */
export function methodLines(task: Task): string[] {
  const { github = '', pr_first: first } = task;
  if (first !== true) return [];
  const result = updatesPull(task) ? '同じドラフト PR を更新' : 'ドラフト PR を作成';
  // After the merge of the version before, nothing is written any more.
  const merged = overtaken(task) || mergedMeanwhile(task);
  const plan = merged ? [] : [`検証と内部の判断を通過すると、差分の承認を待たずに${result}`];
  return [
    row('納品方式', 'PR 方式', github, ...plan),
    row('差分の承認先', 'GitHub の PR', '画面と CLI では差分を承認できません'),
  ];
}

/** Whether a person can still approve the published version on GitHub, as far as is known. */
export function awaitsMerge({ pr_first: first, pr_status: status = 'open', state }: Task): boolean {
  return first === true && state === State.published && status === 'open';
}

/** The result of the last look at the pull request, and what is left to do. */
export function pullLines(detail: Detail): string[] {
  const { task } = detail;
  const { id, pr_first: first, pr_head: head, pr_status: status, problem, revision, state } = task;
  const actions = offeredActions(detail);
  if (overtaken(task)) return overtakenLines(task);
  if (updatesPull(task)) return updateLines(detail);
  if (reviewsPull(task)) return reviewingLines(detail);
  if (first === true && state === State.canceled && task.published_url) {
    if (problem?.code === 'previous_merged' || mergedMeanwhile(task)) {
      return ['前に発行した版の PR はマージ済みです。今回の修正版は反映されていません。'];
    }
    return ['前に発行した PR は閉じずに残っています。不要なら GitHub で閉じます。'];
  }
  if (first === true && state === State.ready && actions.includes(ActionKind.publish)) {
    // Only a failure leaves the draft to a person.
    if (problem === undefined)
      return ['up、serve、work のいずれかが動いていると、ドラフト PR を自動で作成します。'];
    return [row('PR の作成', `publish ${id} -rev ${revision}`, '上の理由を解消してから、もう一度作成します')];
  }
  const result = pullStatus(task);
  if (result === undefined) return [];
  const version = head === undefined ? [] : [`発行した先端 ${shortDigest(head)}`];
  const lines = [row('PR の照合結果', result, ...version)];
  if (status !== 'merged' && isHeld(detail)) lines.push(...heldLines(detail, status));
  else lines.push(advice[status ?? 'open']);
  if (status === 'merged' && stoppedTrial(task) !== undefined) {
    lines.push(
      'この版の引き継ぎは停止中ですが、マージは取り消されません。直す必要があれば、マージ後の基準ブランチで新しい依頼にします。',
    );
  }
  lines.push(...watchLines(task));
  if (status !== 'merged' && actions.includes(ActionKind.reconcile)) {
    lines.push(row('照合', `reconcile ${id} -rev ${revision}`, 'マージなど、PR の今の状態を確かめます'));
  }
  if (actions.includes(ActionKind.revise)) {
    // The request is accepted for one that is no draft any more, and only the update would fail.
    lines.push(
      row('修正', `revise ${id} -rev ${revision} -note '…'`, '同じドラフト PR を更新します'),
      '  終わるまで今の版をマージしません。下書きを解除した PR は更新できません。',
    );
  }
  return lines;
}

/**
 * Why nobody should merge the version, what has to happen before the task can go on, and
 * how to end it instead. Nothing is resumed here, because only a person may decide that.
 */
function heldLines(
  { source_warning: warning, task }: Detail,
  status: Exclude<PullRequestStatus, 'merged'> = 'open',
): string[] {
  const trial = stoppedTrial(task);
  const reasons: string[] = [];
  const steps: string[] = [];
  if (trial !== undefined) {
    const { holds = [] } = trial;
    reasons.push('この版の引き継ぎを停止しています。');
    // Whoever only stopped the version has nothing to clear.
    if (holds.length > 0) {
      steps.push(`不採用などの追記（${holds.join('、')}）を feedback の -mode clear で解除し`);
    }
    steps.push(`sharing ${trial.ref} の -mode resume で引き継ぎを再開し`);
  }
  if (warning) {
    reasons.push('参照元を使えることを確認できていません。');
    steps.push('参照元の警告を解消し');
  }
  // A later service can add a status, which must not look like a pull request to merge.
  const { now, next, end } = heldAdvice[status] ?? heldAdvice.changed;
  const lines = [`${reasons.join('')}${now}`, row('この依頼を続ける', `${steps.join('、')}てから、${next}`)];
  if (status === 'open') {
    lines.push(
      '  それまでは、同じ PR の修正も、新しい自動レビューと自動修正も行いません。その後は、下書きのままの PR なら自動の処理も再開します。',
    );
  }
  return [...lines, row('この版をやめる', end)];
}

/** The pull request takes nothing more, so the only ways on are the patch and another request. */
function overtakenLines({ id, pr_previous: previous = '', revision }: Task): string[] {
  const missing = '今回の修正版は含まれず、承認も納品もされていません';
  return [
    row('マージ済みの版', shortDigest(previous), `前に発行した版です。${missing}`),
    row('修正版の受け取り', `patch ${id}`, '取り消すと、このコマンドでは受け取れません'),
    '  受付時のコミットからの差分で、マージ済みの内容も含みます。そのまま適用せず、足りない変更を確かめます。',
    '続きは、マージ後の基準ブランチで新しい依頼にします。Issue は指定せず、残った変更を書きます。',
    row('この依頼を終える', `cancel ${id} -rev ${revision}`),
  ];
}

/** Both operations only end the review. Without a word about it, `cancel` would seem to give up the request. */
function reviewingLines(detail: Detail): string[] {
  const { actions, task } = detail;
  const { id, revision, state } = task;
  const active = state === State.queued || state === State.running;
  // The outcome is already stored while the environment of the last attempt is removed.
  const step = active
    ? 'をしています'
    : state === State.blocked
      ? 'が止まっています'
      : 'の後片付けをしています';
  const reviewing = `発行した版のレビュー${step}。PR と差分は変わりません。`;
  const lines = isHeld(detail)
    ? [reviewing, ...heldLines(detail)]
    : [`${reviewing}マージは人が GitHub で行います。`];
  if (!actions.includes(ActionKind.pause)) return lines;
  const effect = '依頼と PR はそのまま残ります。cancel でも同じです';
  return [...lines, row('レビューを止める', `pause ${id} -rev ${revision}`, effect)];
}

function updateLines({ actions, task }: Pick<Detail, 'actions' | 'task'>): string[] {
  const { id, problem, revision, state } = task;
  const lines = [...keptLines(task), ...watchLines(task)];
  if (state !== State.ready || !actions.includes(ActionKind.publish) || mergedMeanwhile(task)) return lines;
  if (problem === undefined) {
    return [...lines, 'up、serve、work のいずれかが動いていると、同じドラフト PR を自動で更新します。'];
  }
  return [
    ...lines,
    '別の PR は作りません。先に GitHub で PR の状態を確かめ、閉じたか下書きを解除しただけなら、開いた下書きに戻します。',
    row('PR の更新', `publish ${id} -rev ${revision}`, '上の理由を解消してから、もう一度更新します'),
  ];
}
