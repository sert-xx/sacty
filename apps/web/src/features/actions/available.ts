import { openPull } from '@/features/detail/open-pull';
import { read, say, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import {
  approvesOnPull,
  publishUnconfirmed,
  type PullPhase,
  pullPhase,
  pullTurn,
  reviewsPull,
  revisesMerged,
  updatesPull,
  watchFailed,
} from '@/lib/publication';
import type { ActionKind, Detail, Task } from '@/lib/types';
import type { ActionName, DirectionKind } from './contract';
import {
  ACTION_LABELS,
  type Intent,
  INTENTS,
  SETTLE_LABEL,
  STAGES,
  STOP_REVIEW_LABEL,
  SYNC_LABEL,
  UPDATE_LABEL,
} from './labels';

const intents = Object.keys(INTENTS) as Intent[];

const latestOutput = (task: Task) => task.outputs?.at(-1);

export const trialWithdrawn = (task: Task): boolean => {
  const latest = latestOutput(task);
  return latest?.kind === 'trial' && Boolean(latest.withdrawn);
};

/**
 * 今の版を使えない間か。人が引き継ぎを止めたか、参照元を使えることを確かめられない。
 * GitHub でのマージは止まらないので、この間はどの画面でもマージを勧めない。
 */
export const isHeld = ({ source_warning, task }: Pick<Detail, 'source_warning' | 'task'>): boolean =>
  trialWithdrawn(task) || Boolean(source_warning);

export const isManaged = (task: Task): boolean => Boolean(task.agent_names?.decide);

export const isPlanningQuestion = (task: Task): boolean => task.problem?.code === 'planning_question';

/** 未実施の作業について、人の回答を待っている。 */
export const awaitsUnmet = (task: Task): boolean =>
  Boolean(task.unmet?.items.length) && !task.active && ['paused', 'blocked'].includes(task.state);

/** 同じ依頼で作業条件を決められない旧サービスにだけ、新規依頼を案内する。 */
export const continuesAnew = ({
  actions,
  task,
  develop,
}: Pick<Detail, 'actions' | 'task' | 'develop'>): boolean =>
  !task.bundle &&
  !task.member &&
  !develop &&
  !task.development &&
  task.state === 'proposal' &&
  Boolean(task.definition) &&
  !actions.includes('approve');

// 状態を変える操作はサーバーが示したものだけを使う。ここでは減らすことはあっても足さない。
// この画面が知らない操作は、確認の内容を示せないので出さない。
export function availableActions(detail: Detail, orchestrator: boolean): ActionName[] {
  const { task } = detail;
  // 発行した版のレビュー中は、取り消しも一時停止と同じくレビューだけを止める。依頼を取り消せるように見せない。
  const stopsOnlyReview = reviewsPull(task) && detail.actions.includes('pause');
  // PR で承認する依頼では、同じ差分をこの画面でも承認できるように見せない。
  const names: ActionName[] = detail.actions.filter(
    (name) =>
      Object.hasOwn(ACTION_LABELS, name) &&
      !(name === 'accept' && approvesOnPull(task)) &&
      !(name === 'cancel' && stopsOnlyReview),
  );
  if (task.candidate && ['ready', 'approved', 'publishing', 'published'].includes(task.state))
    names.push('download');
  const latest = latestOutput(task);
  // 前の版がマージされた PR には修正を反映できないので、続きは新しい依頼になる。
  const finished =
    (task.state === 'delivered' && !detail.develop) || continuesAnew(detail) || pullPhase(task) === 'overtaken';
  if (finished && latest && !latest.withdrawn && orchestrator && !detail.source_warning)
    names.unshift('follow');
  if (!isHeld(detail)) return names;
  const refused = ['accept', 'approve', 'publish', 'download'];
  // 発行した版への修正は、その版を引き継いで始まる。サーバーは、参照元の警告を操作の一覧に反映しない。
  if (approvesOnPull(task) && task.state === 'published') refused.push('revise');
  return names.filter((name) => !refused.includes(name));
}

/**
 * 状態を変える操作を今もフッターから選べて、選ぶと内容を確かめる画面が開くか。
 * 開いている間に、選べなくなることも、選ぶとすぐに始まる操作に変わることもある。
 */
export const canReopen = (kind: ActionKind, detail: Detail): boolean =>
  availableActions(detail, false).includes(kind) && opensDialog(kind, detail.task);

/** 書いた文章を、開き直した画面の入力欄に戻せるか。質問がなくなった提案の承認には、文章の欄がない。 */
export const canReuseText = (kind: ActionKind, detail: Detail): boolean =>
  canReopen(kind, detail) && (kind !== 'approve' || Boolean(questionFor('approve', detail)));

/** 引き継ぐ先が開発に決まっているか。ほかの成果は、次の進め方を新しい依頼で選ぶ。 */
export const followMode = (detail: Pick<Detail, 'actions' | 'task'>): 'plan' | undefined =>
  continuesAnew(detail) || pullPhase(detail.task) === 'overtaken' ? 'plan' : undefined;

export interface ActionLayout {
  primary?: ActionName;
  secondary: ActionName[];
  // 目立たせない操作。条件と進め方の変更、取り消し、PR で承認する依頼の補助。
  minor: ActionName[];
}

/** PR で承認する依頼で、待てば進むか、確かめ直すだけの操作。人に求めている操作に見せない。 */
function assistsPull(name: ActionName, phase: PullPhase | null): boolean {
  if (phase === null) return false;
  if (name === 'publish') return phase === 'waiting';
  if (name === 'reconcile') return phase !== 'unconfirmed';
  return name === 'download' && phase !== 'overtaken';
}

/** 前の版がマージ済みでも勧めてよい操作。作業を続けても同じ PR には反映できないので、片付けと照合だけにする。 */
const SETTLING: readonly ActionName[] = ['cleanup', 'publish', 'reconcile'];

export function arrangeActions(names: ActionName[], task: Task): ActionLayout {
  const phase = pullPhase(task);
  const minor = names.filter(
    (name) => ['amend', 'replan', 'cancel'].includes(name) || assistsPull(name, phase),
  );
  const main = names.filter((name) => !minor.includes(name));
  // 一時停止と、PR で承認する依頼の修正や保存は、選べるだけで、次に行うことではない。
  const optional: ActionName[] = phase === null ? ['pause'] : ['pause', 'revise', 'download'];
  const behind = revisesMerged(task);
  const choices = main.filter((name) => !optional.includes(name) && (!behind || SETTLING.includes(name)));
  const primary = choices.find((name) => name !== 'revise') ?? choices[0];
  return { primary, secondary: main.filter((name) => name !== primary), minor };
}

/**
 * PR を開くリンクの見せ方。人が GitHub で確かめる番のときだけ主操作にし、
 * 使えない版、違う版、閉じた PR、自動の処理や CI を待つ間は、開けるだけにする。
 */
export function pullEntry(
  detail: Pick<Detail, 'pull_posts' | 'source_warning' | 'standing' | 'task'>,
): 'default' | 'outline' | null {
  const { task } = detail;
  const issued = task.state === 'published' || pullPhase(task) === 'overtaken';
  if (!approvesOnPull(task) || !task.published_url || !issued) return null;
  const waits = isHeld(detail) || openPull(detail)?.code === 'ci_pending';
  return pullTurn(task) === 'person' && !waits ? 'default' : 'outline';
}

/** 発行した PR の今の状態を読むだけの照合。何も作らないので、送る前の確認を挟まない。 */
export const syncsPull = (name: ActionName, task: Task): boolean =>
  name === 'reconcile' && task.state === 'published' && approvesOnPull(task);

export function actionLabel(name: ActionName, task: Task): string {
  if (syncsPull(name, task)) return String(SYNC_LABEL);
  if (name === 'publish' && updatesPull(task)) return String(revisesMerged(task) ? SETTLE_LABEL : UPDATE_LABEL);
  if (name === 'pause' && reviewsPull(task)) return String(STOP_REVIEW_LABEL);
  return ACTION_LABELS[name === 'revise' && isPlanningQuestion(task) ? 'answer' : name];
}

// 公開の処理中と結果が不明なときの説明は、ほかの方式と同じなので footerNote に任せる。
// 開いた PR の説明は、詳細の案内と同じ見出しを使う。
const PULL_NOTES: Readonly<Record<Exclude<PullPhase, 'open' | 'publishing' | 'unconfirmed'>, Text>> = {
  waiting: text(
    '検証を終えました。ドラフト PR を自動で作成します',
    'Verification is complete. A draft PR will be created automatically',
  ),
  failed: text('ドラフト PR を作成できていません', 'The draft PR has not been created'),
  overtaken: text(
    '前に発行した版がマージ済みです。今回の修正版は反映されていません',
    'The previously issued version has been merged. This revision is not included',
  ),
  changed: text('PR が、発行した版と違います', 'The PR differs from the issued version'),
  closed: text('PR はマージされずに閉じられました', 'The PR was closed without being merged'),
  merged: text('対象の PR のマージを確認しました', 'Confirmed that the PR was merged'),
  unknown: text('PR の状態を GitHub で確認してください', 'Check the PR status on GitHub'),
};
const UPDATE_NOTES: typeof PULL_NOTES = {
  ...PULL_NOTES,
  waiting: text(
    '検証を終えました。同じドラフト PR を自動で更新します',
    'Verification is complete. The same draft PR will be updated automatically',
  ),
  failed: text(
    'ドラフト PR を更新できていません。前に発行した PR は残っています',
    'The draft PR has not been updated. The previously issued PR is still there',
  ),
};

/** 操作の欄では、文をつなぎ、最後の句点を付けない。 */
const joined = (...notes: string[]): string => notes.filter(Boolean).join(say('。', '. '));

/** warned は参照元の警告があるか。derived はサーバーが導いた状況。どちらも依頼の記録だけでは分からない。 */
export function footerNote(
  task: Task,
  warned = false,
  derived: Pick<Detail, 'pull_posts' | 'standing'> = {},
): string {
  if (task.page_pending) return say('反映後の照合が必要です', 'The page must be verified after it is updated');
  if (revisesMerged(task)) return read(PULL_NOTES.overtaken);
  if (['ready', 'approved'].includes(task.state) && trialWithdrawn(task))
    return say(
      '納品停止中です。引き継ぎの設定を確認してください',
      'Delivery is stopped. Check the sharing settings',
    );
  if (awaitsUnmet(task))
    return say('未実施の作業への回答が必要です', 'Your answer is needed about work that was not done');
  const issued = task.state === 'published' || reviewsPull(task);
  const stopped = issued && trialWithdrawn(task);
  const reason = stopped ? say('引き継ぎは停止中です', 'Sharing is stopped') : '';
  if (reviewsPull(task) && ['queued', 'running'].includes(task.state))
    return joined(
      say('発行した版をレビューしています', 'Reviewing the issued version'),
      say('PR と差分は変わりません', 'The PR and the changes stay the same'),
      reason,
    );
  const failing = watchFailed(task)
    ? say('PR の自動確認に失敗しています', 'Automatic PR checks are failing')
    : '';
  const open = openPull({ pull_posts: derived.pull_posts, standing: derived.standing, task });
  if (open) {
    if (stopped || warned)
      return joined(
        say('この PR はマージしないでください', 'Do not merge this PR'),
        reason || say('参照元の確認が必要です', 'Its sources need to be checked'),
        failing,
      );
    return joined(open.title, failing);
  }
  const pull = lookup(updatesPull(task) ? UPDATE_NOTES : PULL_NOTES, pullPhase(task) ?? undefined);
  if (pull) return joined(read(pull), reason, failing);
  return stateNote(task);
}

function stateNote(task: Task): string {
  if (task.bundle && task.state === 'proposal')
    return say('概要で全体の提案を確認してください', 'Review the combined plan under Overview');
  if (task.member && task.state === 'proposal')
    return say(
      '全体の依頼で承認と作業順を確認できます',
      'Check the approval and work order on the parent task',
    );
  if (task.bundle && task.state === 'coordinating')
    return say('対象別の状況と組み合わせ検証を確認できます', 'Check each repository and the combined tests');
  switch (task.state) {
    case 'delivered':
      return say('成果を保存しました', 'The result has been saved');
    case 'ready':
      return say('検証済みの差分を確認してください', 'Review the verified changes');
    case 'approved':
      return say('差分を承認しました', 'Changes approved');
    case 'proposal':
      return say('提案への判断が必要です', 'The plan needs your decision');
    case 'blocked':
      return say('対応が必要です', 'This task needs attention');
    case 'paused':
      return say('処理を一時停止しています', 'Work is paused');
    case 'canceled':
      return say('この依頼は取り消されました', 'This task was canceled');
    case 'published':
      return latestOutput(task)?.withdrawn
        ? say('PR 作成済みです。引き継ぎは停止中です', 'PR created. Sharing is stopped')
        : say('ドラフト PR を作成済みです', 'Draft PR created');
    case 'publishing':
      return publishUnconfirmed(task)
        ? say('公開の結果を確認できていません', 'The result of publishing has not been confirmed')
        : say(
            'GitHub に照会しています。3 分たっても終わらない場合は照合できます',
            'Checking with GitHub. If this takes more than 3 minutes, you can verify the publication',
          );
    case 'running': {
      const stage = lookup(STAGES, task.stage);
      return say(`${stage ?? '処理'}を進めています`, stage ? `${stage} is in progress` : 'Work is in progress');
    }
    case 'queued':
      return say('実行待ちです', 'Waiting to run');
    case 'stopping':
      return say('処理を停止しています', 'Stopping');
    case 'cleaning':
      return say('実行環境を片付けています', 'Cleaning up the runtime environment');
    default:
      return say('状態を確認してください', 'Check the task status');
  }
}

/**
 * 公開する差分の呼び名。PR で承認する依頼では、公開の時点でまだ誰も承認していない。
 * 英語では、文の途中で the に続けて使う。
 */
export const versionName = (task: Task): string =>
  approvesOnPull(task) ? say('検証済みの差分', 'verified changes') : say('承認済みの差分', 'approved changes');

// 照合でも、該当する PR がなければ作成に、修正が届いていなければ更新に進む。
// 対象と、行わないことを送る前に示す。
export function publishNote(kind: 'publish' | 'reconcile', task: Task): string {
  const updating = updatesPull(task);
  const version = versionName(task);
  if (revisesMerged(task))
    return say(
      `前に発行した版はマージ済みです。${version}が、その PR に入っているかを照合します。入っていなければ、この依頼では反映できないことを記録します。PR の作成、更新、マージは行いません。`,
      `The previously issued version has been merged. This checks whether the ${version} are included in that PR. If they are not, it records that this task cannot apply them. It does not create, update, or merge a PR.`,
    );
  if (kind === 'publish') {
    if (updating)
      return say(
        '前に発行したドラフト PR に、修正した版を加えます。別の PR の作成とマージは行いません。閉じた PR と、下書きを解除した PR は更新できません。',
        'This adds the revised version to the previously issued draft PR. It does not create another PR or merge. A PR that is closed or no longer a draft cannot be updated.',
      );
    const note = say(
      '次のリポジトリに専用ブランチとドラフト PR を作成します。マージは行いません。',
      'This creates a dedicated branch and a draft PR in the repository below. It does not merge.',
    );
    return approvesOnPull(task)
      ? say(
          `${note}差分の承認は、作成した PR で行います。`,
          `${note} You approve the changes later, on that PR.`,
        )
      : note;
  }
  const scope = updating
    ? say(
        `${version}だけを、前に発行した PR と照合します。反映済みなら確認だけを行い、前の版のまま開いた下書きなら同じ差分で更新します。別の PR の作成、ほかの人の変更の上書き、マージは行いません。`,
        `This compares only the ${version} with the previously issued PR. If they are already there, it only confirms that. If the PR is still an open draft of the previous version, it is updated with the same changes. It does not create another PR, overwrite changes made by others, or merge.`,
      )
    : say(
        `${version}だけを、次のリポジトリと照合します。一致する専用ブランチとドラフト PR があればそれを使い、なければ同じ差分から作成します。既存の内容の上書きとマージは行いません。`,
        `This compares only the ${version} with the repository below. If a matching dedicated branch and draft PR exist, they are used. Otherwise, they are created from the same changes. It does not overwrite existing content or merge.`,
      );
  return publishUnconfirmed(task)
    ? scope
    : say(
        `公開処理がまだ続いている場合があります。開始から 3 分たっても終わらないときに照合してください。${scope}`,
        `Publishing may still be in progress. Use this only if it has not finished 3 minutes after it started. ${scope}`,
      );
}

// 補足を添えられる再試行だけ、送る前にダイアログを開く。
export function canGuideRetry(task: Task): boolean {
  const code = task.problem?.code ?? '';
  // 作業環境の選択は、依頼についての補足があれば決まることがある。
  if (task.stage === 'choose' && code === 'environment') return true;
  return task.stage !== 'verify' && ['turn_limit', 'invalid_output', 'timeout', 'output_limit'].includes(code);
}

export function opensDialog(name: ActionKind, task: Task): boolean {
  if (name === 'retry') return canGuideRetry(task);
  if (syncsPull(name, task)) return false;
  return !['pause', 'resume', 'cleanup', 'recheck'].includes(name);
}

// 条件の訂正と同時に実装を頼めるのは、検証済みの差分があり、未着手の修正指示がないとき。
export function canRequestWithAmend(task: Task): boolean {
  return (
    Boolean(task.checked) &&
    task.checked === task.candidate?.digest &&
    !task.work_order &&
    !(['implement', 'replan'].includes(task.stage) && task.guidance)
  );
}

export function redirectModes(task: Task): { modes: Intent[]; initial: Intent } {
  const modes: Intent[] = task.study
    ? ['research']
    : intents.filter((mode) => !(task.notes_only && mode === 'plan'));
  const wanted = task.preference || (task.brief ? 'plan' : latestOutput(task)?.kind);
  return { modes, initial: modes.find((mode) => mode === wanted) ?? modes[0] ?? 'ask' };
}

/**
 * 訂正だけでは作業環境は決まらない。提案を受け取ってから条件を確認する。
 */
export function redirectNote({ definition, environment, notes_only: notes, study }: Task): string {
  const kept = say(
    '元の依頼と今回の補足を使ってやり直します。以前の成果は保存され、他の依頼の参照版は変わりません。',
    'The task starts over using the original request and this note. Earlier results are kept, and the versions referenced by other tasks do not change.',
  );
  // 開発の提案を選べない依頼では、開発への進み方を示さない。
  if (notes || study) return kept;
  return definition && !environment
    ? say(
        `${kept}開発の提案が届いたら、作業対象と環境を確認してから承認します。`,
        `${kept} If you receive a development plan, check the repository and environment before approval.`,
      )
    : say(`${kept}開発は提案の承認後に始まります。`, `${kept} Development starts after you approve the plan.`);
}

// 入力欄の見出しにする質問。
export function questionFor(kind: DirectionKind | 'approve', detail: Detail): string {
  const { task, judgment } = detail;
  if (kind === 'approve') return task.brief?.question ?? '';
  // 未実施の作業への回答に、以前の総合判断の質問を見出しとして付けない。
  if (kind === 'answer') return awaitsUnmet(task) ? '' : (judgment?.action ?? '');
  if (kind === 'revise' && isPlanningQuestion(task)) return task.problem?.message ?? '';
  return '';
}

// 入力がどの質問に向けたものだったか。未送信の入力と一緒に残す。質問は原文のまま、画面が付ける言葉は対訳で返す。
export function keptQuestion(kind: DirectionKind, detail: Detail): Text | string {
  const { task } = detail;
  if (awaitsUnmet(task)) {
    // 一部に答えた後も同じ機能で止まることがあるため、残る作業まで残して見分ける。
    const items = task.unmet?.items ?? [];
    return text(
      `未実施の作業: ${items.map(({ feature, remaining }) => `「${feature}」${remaining}`).join(' / ')}`,
      `Work not done: ${items.map(({ feature, remaining }) => `“${feature}” ${remaining}`).join(' / ')}`,
    );
  }
  const question = questionFor(kind, detail);
  if (question) return question;
  return detail.judgment?.verdict === 'unsure' ? detail.judgment.action : '';
}

/** keptQuestion を、その時の言語で読んだもの。 */
export const openQuestion = (kind: DirectionKind, detail: Detail): string => read(keptQuestion(kind, detail));
