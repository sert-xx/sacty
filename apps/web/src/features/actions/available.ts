import { openPull } from '@/features/detail/open-pull';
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

/** 作業環境を決めずに受けた相談の提案。サーバーは承認を示さず、成果を引き継ぐ新しい依頼で開発に進む。 */
export const continuesAnew = ({ actions, task }: Pick<Detail, 'actions' | 'task'>): boolean =>
  task.state === 'proposal' && Boolean(task.definition) && !actions.includes('approve');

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
  const finished = task.state === 'delivered' || continuesAnew(detail) || pullPhase(task) === 'overtaken';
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
  if (syncsPull(name, task)) return SYNC_LABEL;
  if (name === 'publish' && updatesPull(task)) return revisesMerged(task) ? SETTLE_LABEL : UPDATE_LABEL;
  if (name === 'pause' && reviewsPull(task)) return STOP_REVIEW_LABEL;
  return ACTION_LABELS[name === 'revise' && isPlanningQuestion(task) ? 'answer' : name];
}

// 公開の処理中と結果が不明なときの説明は、ほかの方式と同じなので footerNote に任せる。
// 開いた PR の説明は、詳細の案内と同じ見出しを使う。
const PULL_NOTES: Readonly<Record<Exclude<PullPhase, 'open' | 'publishing' | 'unconfirmed'>, string>> = {
  waiting: '検証を終えました。ドラフト PR を自動で作成します',
  failed: 'ドラフト PR を作成できていません',
  overtaken: '前に発行した版がマージ済みです。今回の修正版は反映されていません',
  changed: 'PR が、発行した版と違います',
  closed: 'PR はマージされずに閉じられました',
  merged: '対象の PR のマージを確認しました',
  unknown: 'PR の状態を GitHub で確認してください',
};
const UPDATE_NOTES: typeof PULL_NOTES = {
  ...PULL_NOTES,
  waiting: '検証を終えました。同じドラフト PR を自動で更新します',
  failed: 'ドラフト PR を更新できていません。前に発行した PR は残っています',
};

/** warned は参照元の警告があるか。derived はサーバーが導いた状況。どちらも依頼の記録だけでは分からない。 */
export function footerNote(
  task: Task,
  warned = false,
  derived: Pick<Detail, 'pull_posts' | 'standing'> = {},
): string {
  if (task.page_pending) return '反映後の照合が必要です';
  if (revisesMerged(task)) return PULL_NOTES.overtaken;
  if (['ready', 'approved'].includes(task.state) && trialWithdrawn(task))
    return '納品停止中です。引き継ぎの設定を確認してください';
  if (awaitsUnmet(task)) return '未実施の作業への回答が必要です';
  const issued = task.state === 'published' || reviewsPull(task);
  const stopped = issued && trialWithdrawn(task);
  const reason = stopped ? '。引き継ぎは停止中です' : '';
  if (reviewsPull(task) && ['queued', 'running'].includes(task.state))
    return `発行した版をレビューしています。PR と差分は変わりません${reason}`;
  const failing = watchFailed(task) ? '。PR の自動確認に失敗しています' : '';
  const open = openPull({ pull_posts: derived.pull_posts, standing: derived.standing, task });
  if (open) {
    if (stopped || warned)
      return `この PR はマージしないでください${reason || '。参照元の確認が必要です'}${failing}`;
    return `${open.title}${failing}`;
  }
  const pull = lookup(updatesPull(task) ? UPDATE_NOTES : PULL_NOTES, pullPhase(task) ?? undefined);
  if (pull) return `${pull}${reason}${failing}`;
  switch (task.state) {
    case 'delivered':
      return '成果を保存しました';
    case 'ready':
      return '検証済みの差分を確認してください';
    case 'approved':
      return '差分を承認しました';
    case 'proposal':
      return '提案への判断が必要です';
    case 'blocked':
      return '対応が必要です';
    case 'paused':
      return '処理を一時停止しています';
    case 'canceled':
      return 'この依頼は取り消されました';
    case 'published':
      return latestOutput(task)?.withdrawn
        ? 'PR 作成済みです。引き継ぎは停止中です'
        : 'ドラフト PR を作成済みです';
    case 'publishing':
      return publishUnconfirmed(task)
        ? '公開の結果を確認できていません'
        : 'GitHub に照会しています。3 分たっても終わらない場合は照合できます';
    case 'running':
      return `${lookup(STAGES, task.stage) ?? '処理'}を進めています`;
    case 'queued':
      return '実行待ちです';
    case 'stopping':
      return '処理を停止しています';
    case 'cleaning':
      return '実行環境を片付けています';
    default:
      return '状態を確認してください';
  }
}

/** 公開する差分の呼び名。PR で承認する依頼では、公開の時点でまだ誰も承認していない。 */
export const versionName = (task: Task): string => (approvesOnPull(task) ? '検証済みの差分' : '承認済みの差分');

// 照合でも、該当する PR がなければ作成に、修正が届いていなければ更新に進む。
// 対象と、行わないことを送る前に示す。
export function publishNote(kind: 'publish' | 'reconcile', task: Task): string {
  const updating = updatesPull(task);
  if (revisesMerged(task))
    return `前に発行した版はマージ済みです。${versionName(task)}が、その PR に入っているかを照合します。入っていなければ、この依頼では反映できないことを記録します。PR の作成、更新、マージは行いません。`;
  if (kind === 'publish') {
    if (updating)
      return '前に発行したドラフト PR に、修正した版を加えます。別の PR の作成とマージは行いません。閉じた PR と、下書きを解除した PR は更新できません。';
    const note = '次のリポジトリに専用ブランチとドラフト PR を作成します。マージは行いません。';
    return approvesOnPull(task) ? `${note}差分の承認は、作成した PR で行います。` : note;
  }
  const scope = updating
    ? `${versionName(task)}だけを、前に発行した PR と照合します。反映済みなら確認だけを行い、前の版のまま開いた下書きなら同じ差分で更新します。別の PR の作成、ほかの人の変更の上書き、マージは行いません。`
    : `${versionName(task)}だけを、次のリポジトリと照合します。一致する専用ブランチとドラフト PR があればそれを使い、なければ同じ差分から作成します。既存の内容の上書きとマージは行いません。`;
  return publishUnconfirmed(task)
    ? scope
    : `公開処理がまだ続いている場合があります。開始から 3 分たっても終わらないときに照合してください。${scope}`;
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
 * 訂正しても作業環境は決まらない。登録したプロジェクトの相談では、届いた提案を承認できるように案内しない。
 * 点検や、成果を引き継いだ開発の提案には作業環境があり、承認できる。
 */
export function redirectNote({ definition, environment, notes_only: notes, study }: Task): string {
  const kept =
    '元の依頼と今回の補足を使ってやり直します。以前の成果は保存され、他の依頼の参照版は変わりません。';
  // 開発の提案を選べない依頼では、開発への進み方を示さない。
  if (notes || study) return kept;
  return definition && !environment
    ? `${kept}この依頼に届く提案は承認できません。開発に進むときは、届いた成果の「${ACTION_LABELS.follow}」を使います。`
    : `${kept}開発は提案の承認後に始まります。`;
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

// 入力がどの質問に向けたものだったか。未送信の入力と一緒に残す。
export function openQuestion(kind: DirectionKind, detail: Detail): string {
  const { task } = detail;
  if (awaitsUnmet(task)) {
    // 一部に答えた後も同じ機能で止まることがあるため、残る作業まで残して見分ける。
    const works = task.unmet?.items.map(({ feature, remaining }) => `「${feature}」${remaining}`) ?? [];
    return `未実施の作業: ${works.join(' / ')}`;
  }
  const question = questionFor(kind, detail);
  if (question) return question;
  return detail.judgment?.verdict === 'unsure' ? detail.judgment.action : '';
}
