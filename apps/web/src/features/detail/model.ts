import {
  availableActions,
  continuesAnew,
  isHeld,
  trialWithdrawn,
  versionName,
} from '@/features/actions/available';
import { ACTION_LABELS, SYNC_LABEL, UPDATE_LABEL } from '@/features/actions/labels';
import { lookup } from '@/lib/lookup';
import {
  approvesOnPull,
  mergedMeanwhile,
  previousMerged,
  publishUnconfirmed,
  type PullPhase,
  pullPhase,
  reviewsPull,
  updatesPull,
  watchFailed,
} from '@/lib/publication';
import type { Report } from '@/lib/types';
import {
  AGENT_STOPS,
  BEHAVIOR_STATES,
  EARLIER_USES,
  LENSES,
  nameOf,
  OBSERVERS,
  OUTPUT_KINDS,
  PULL_STATES,
  REFUSALS,
  SELECTIONS,
  STAGES,
  STATES,
  type Tone,
  TRENDS,
  SAMPLES,
  USES,
  VERDICTS,
} from './labels';
import type {
  AnswerView,
  BehaviorView,
  CheckView,
  CitationView,
  CreatorView,
  DecisionRecordView,
  DetailView,
  EventView,
  ExchangeView,
  JudgmentView,
  List,
  OutputView,
  PreparationView,
  ReportsView,
  ResponseView,
  SampleView,
  TaskView,
} from './types';

export type TabId = 'overview' | 'diff' | 'evidence' | 'history' | 'resources';
export type Fact = readonly [name: string, value: string];
export interface Status {
  label: string;
  tone: Tone;
}

export const list = <T>(value: List<T>): readonly T[] => value ?? [];
export const short = (value: string | undefined): string => (value ?? '').slice(0, 8);
export const managed = (t: TaskView): boolean => Boolean(t.agent_names?.decide);
export const consulting = (t: TaskView): boolean => t.stage === 'respond' || Boolean(t.inspecting);
/** 作業環境と変更前の検証だけを確かめる依頼。実装から先の工程を持たない。 */
export const preparing = (t: TaskView): boolean => t.input.mode === 'prepare';
export const running = (t: TaskView): boolean =>
  ['queued', 'running', 'cleaning', 'stopping', 'publishing'].includes(t.state);

export function stamp(time: number): string {
  return new Date(time).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const editionOf = (ref: string): string => ref.split('@')[1] ?? '';
export const refLabel = (ref: string): string => `${short(ref)} · r${editionOf(ref)}`;

// サーバーが返す URL でも、開いてよい形だけをリンクにする。
export function githubLink(url: string | undefined): string | null {
  // 末尾は、PR の中の投稿の場所だけを認める。
  const allowed =
    /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/(?:(?:issues|pull)\/[0-9]+|pull\/[0-9]+#(?:issuecomment-|pullrequestreview-|discussion_r)[0-9]+)$/i;
  return url && allowed.test(url) ? url : null;
}

// 表示名は重なることがあるので、ログインした本人にだけ、変わらない識別子の先頭を添える。
export const personName = ({ id, name, source }: CreatorView): string =>
  source === 'oidc' ? `${name || id}（${short(id)}）` : name || id;

export const creatorLabel = (creator: CreatorView | undefined): string =>
  creator?.name || creator?.id ? `作成者 ${personName(creator)}` : '作成者の記録なし';

/** 履歴の出来事を操作した人。操作ではない出来事には付けず、記録がない操作を作成者で補わない。 */
export function operatorLabel({ by }: Pick<EventView, 'by'>): string | null {
  if (by === undefined) return null;
  return by === null ? '操作した人の記録なし' : `操作した人 ${personName(by)}`;
}

export interface EventText {
  text: string;
  /** 実装担当の AI が書いた説明。システムの記録と分けて示す。 */
  report?: string;
}

// 差分を変えない返答の記録には、保存した時点の予定も入っている。
// 確認が済んだ後に読むと、これから判断をやり直すように見えるため、画面では予定を除く。
const UNCHANGED: Readonly<Record<string, RegExp>> = {
  revise_unchanged:
    /^(差分は同じです。)記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「([\s\S]*)」$/,
  amend_unchanged: /^(差分は同じです。)訂正後の条件で確認します。([\s\S]*)$/,
};

/** 出来事を後から読むための文。保存した記録は変えない。決まった形でない文は、そのまま返す。 */
export function eventText({ detail, kind }: Pick<EventView, 'detail' | 'kind'>): EventText {
  const unchanged = lookup(UNCHANGED, kind)?.exec(detail);
  if (unchanged) return { text: unchanged[1], report: unchanged[2] };
  const names = ['review', 'unsure'].includes(kind) ? LENSES : OBSERVERS;
  return { text: detail.replace(/^[a-z]+(?= · )/, (lens) => nameOf(names, lens, lens)) };
}

// 名前が同じでも同じ人とは限らないので、作成者と同じかどうかは識別子だけで決める。
export function issueAuthorLabel({
  created_by: creator,
  issue_author: author,
}: Pick<TaskView, 'created_by' | 'issue_author'>): string | null {
  if (!author?.name) return null;
  if (creator?.source === author.source && creator.id === author.id) return null;
  return `Issue の著者 ${author.name}`;
}

export function taskStatus(t: TaskView): Status {
  if (['ready', 'approved'].includes(t.state) && trialWithdrawn(t))
    return { label: '納品停止中', tone: 'hold' };
  const phase = pullPhase(t);
  // 確認待ちのままだと、止めた版のマージを促して見える。クローズやマージは、起きた事実を優先して示す。
  if (phase === 'open' && trialWithdrawn(t)) return { label: '引き継ぎ停止中', tone: 'hold' };
  if (phase) return PULL_STATES[phase];
  if (reviewsPull(t) && ['queued', 'running'].includes(t.state))
    return { label: 'PR をレビュー中', tone: 'active' };
  if (publishUnconfirmed(t)) return { label: '公開の結果が未確認', tone: 'attention' };
  return lookup(STATES, t.state) ?? { label: t.state, tone: 'idle' };
}

export interface Tab {
  id: TabId;
  label: string;
  count?: number;
  disabled?: boolean;
}

export function tabsFor(view: DetailView): Tab[] {
  const { task: t } = view;
  const tail: Tab[] = [
    { id: 'history', label: '履歴' },
    { id: 'resources', label: '関連情報' },
  ];
  if (consulting(t) || preparing(t))
    return [{ id: 'overview', label: view.artifact ? '成果' : '概要' }, ...tail];
  return [
    { id: 'overview', label: '概要' },
    {
      id: 'diff',
      label: '変更差分',
      count: t.candidate ? list(t.candidate.paths).length : undefined,
      disabled: !t.candidate,
    },
    { id: 'evidence', label: managed(t) ? '検証・判断' : '検証・レビュー' },
    ...tail,
  ];
}

export interface Step {
  id: string;
  label: string;
  status: 'done' | 'current' | 'todo';
  state: string;
}

/** 準備だけの依頼で得たものと、行わないこと。 */
export function preparationNote({ environment }: TaskView): string {
  const baseline = environment?.baseline;
  const result = !baseline
    ? '変更前の検証の結果は、まだありません。'
    : baseline.passed
      ? '作業環境を用意し、変更前の検証に合格しました。'
      : '作業環境を用意しました。変更前の検証には失敗があります。';
  return `${result}コードの実装と、変更後の検証や判断は、この依頼では行いません。`;
}

/** 変更前の検証も、工程の値は変更後と同じ verify になる。実装を終えたように見せないために分ける。 */
const checkingBase = (t: TaskView): boolean =>
  t.stage === 'verify' && !t.candidate && Boolean(t.environment?.checking);

/** 開発の進み具合。準備だけの依頼と相談には、ここに並べる工程がない。 */
export function pipeline(t: TaskView): Step[] {
  const stage = checkingBase(t) ? 'baseline' : t.stage;
  // 相談の担当がいれば、作業環境を選んだ後は実装ではなく相談に進む。
  const order =
    stage === 'choose' && t.agent_names?.respond
      ? ['respond']
      : ['implement', 'verify', ...(managed(t) ? ['observe', 'decide'] : ['review']), 'receive'];
  if (stage === 'replan' || stage === 'baseline') order.unshift(stage);
  if (t.brief || stage === 'plan') order.unshift('plan');
  if (stage === 'choose') order.unshift('choose');
  // 発行した後のレビューも工程の値は発行前と同じなので、検証や判断をやり直しているように見せない。
  const receiving = ['ready', 'approved', 'publishing', 'published'].includes(t.state) || reviewsPull(t);
  const pull = approvesOnPull(t);
  // PR で承認する依頼は、PR を作っただけでは終わらない。
  const finished = pull ? pullPhase(t) === 'merged' : ['approved', 'published'].includes(t.state);
  const current = receiving ? order.length - 1 : order.indexOf(stage);
  return order.map((id, index) => {
    const status = index < current || finished ? 'done' : index === current ? 'current' : 'todo';
    return {
      id,
      label: pull && id === 'receive' ? 'PR で承認' : nameOf(STAGES, id, id),
      status,
      state: status === 'done' ? '完了' : status === 'todo' ? '未着手' : taskStatus(t).label,
    };
  });
}

export interface Notice {
  title: string;
  body: string;
  evidence?: string;
}

function unconfirmedNotice(view: DetailView): Notice {
  const { task: t } = view;
  return {
    title: 'GitHub に公開できたかを確認できません',
    body: [
      '公開が届いている可能性があるため、作り直さずに照合します。',
      `対象は${versionName(t)} ${short(t.candidate?.digest)} だけです。`,
      '一致するドラフト PR があればそれを使い、なければ同じ差分から作成します。',
      view.actions.includes('reconcile')
        ? `接続と権限を確認してから「${ACTION_LABELS.reconcile}」を選んでください。`
        : '',
    ].join(''),
  };
}

export interface PullNotice extends Notice {
  tone: Tone;
  facts: readonly Fact[];
}

/** 差分の承認先を PR にした依頼の、承認先と次の操作。差分ができる前から示す。ほかの方式では null。 */
export function pullNotice(view: DetailView): PullNotice | null {
  const { task: t } = view;
  if (!approvesOnPull(t)) return null;
  const phase = pullPhase(t);
  if (t.state === 'canceled' && t.published_url)
    return {
      ...(previousMerged(t) || mergedMeanwhile(t)
        ? {
            title: '前に発行した版の PR はマージ済みです',
            body: 'この依頼は取り消しました。今回の修正版は PR に反映されていません。',
          }
        : {
            title: '前に発行した PR は残っています',
            body: 'この依頼は取り消しましたが、PR は閉じていません。不要なら GitHub で閉じてください。',
          }),
      tone: 'hold',
      facts: written([['前に発行した版', short(t.pr_previous)]]),
    };
  if (reviewsPull(t))
    return {
      // 結果は、最後の実行環境を片付ける前に記録される。
      title: ['queued', 'running'].includes(t.state)
        ? '発行した版をレビューしています'
        : running(t)
          ? '発行した版のレビューの後片付けをしています'
          : '発行した版のレビューが止まっています',
      body: isHeld(view)
        ? `PR と差分は変わりません。この PR はマージしないでください。${haltedText(view, 'open').body}`
        : 'PR と差分は変わりません。レビューの結果は承認ではなく、マージは人が GitHub で行います。',
      tone: running(t) && !isHeld(view) ? 'active' : 'hold',
      facts: written([
        ['対象リポジトリ', t.github ?? ''],
        ['差分の承認先', 'GitHub の PR（この画面では承認しません）'],
        ['マージ先', t.branch],
        ['発行した版', short(t.pr_head)],
      ]),
    };
  if (!phase && !headsForPull(view)) return null;
  const updating = updatesPull(t);
  // 納品を止めている間は、自動でも手動でも PR を作れない。
  const held = phase === 'waiting' && isHeld(view);
  // 発行した後に止めた版。マージを確かめた後は、止めていても事実を示す。
  const halted = t.state === 'published' && phase !== 'merged' && isHeld(view);
  const work = updating ? '更新' : '作成';
  const behind = updating && mergedMeanwhile(t);
  const text = behind
    ? behindText(view, phase)
    : held
      ? {
          title: `PR の${work}を止めています`,
          body: `引き継ぎの停止か、参照元の警告があります。解消するまで PR は${work}しません。`,
        }
      : halted
        ? haltedText(view, phase)
        : updating
          ? updateText(view, phase)
          : pullText(view, phase);
  const failing = watchFailed(t);
  const tone = behind ? 'attention' : phase ? PULL_STATES[phase].tone : 'idle';
  return {
    title: text.title,
    body: failing ? `${WATCH_FAILED}${text.body}` : text.body,
    tone: held || ((failing || halted) && tone !== 'attention') ? 'hold' : tone,
    facts: written([
      ['対象リポジトリ', t.github ?? ''],
      ['差分の承認先', 'GitHub の PR（この画面では承認しません）'],
      ['マージ先', t.branch],
      ['前に発行した版', updating || phase === 'overtaken' ? short(t.pr_previous) : ''],
      ['発行した版', short(t.pr_head)],
    ]),
  };
}

const WATCH_FAILED =
  'PR の自動確認に失敗しています。PR の状態、投稿、CI、レビューは最後に確認できた時点のものです。今の状態は GitHub で確かめてください。理由は履歴にあります。';

const syncNote = (view: DetailView): string =>
  availableActions(view, false).includes('reconcile')
    ? `GitHub で操作した後に「${SYNC_LABEL}」を選ぶと、この画面に反映します。`
    : '';

/** 発行した版を使えない間の説明。マージも修正も勧めず、続けるための条件と、やめるときの操作を分けて示す。 */
function haltedText(view: DetailView, phase: PullPhase | null): Notice {
  const { source_warning: warning, task: t } = view;
  const stopped = trialWithdrawn(t);
  const noted = list(list(t.outputs).at(-1)?.holds).length > 0;
  const reason = [
    stopped ? 'この版の引き継ぎを停止しています。' : '',
    warning ? '参照元を使えることを確認できていません。' : '',
  ].join('');
  const steps = [
    stopped && noted ? '「関連情報」で不採用などの追記を解除し' : '',
    stopped ? '「関連情報」の「成果の引き継ぎ」で再開し' : '',
    warning ? '「参照元を要確認」に示した問題を解消し' : '',
  ].filter(Boolean);
  const resume = `続けるときは、${steps.join('、')}てから、`;
  const danger = 'GitHub でのマージは止まらないので、マージを防ぐには PR を閉じてください。';
  const another = '必要な変更を新しい依頼に書いてください。この成果は参照元にできません。';
  const end = `この版をやめるときは、GitHub で PR を閉じ、${another}`;
  switch (phase) {
    case 'open':
      return {
        title: 'この PR はマージしないでください',
        body: [
          reason,
          danger,
          `${resume}「${ACTION_LABELS.revise}」で直すか、そのまま使うかを決めてください。`,
          'それまでは、同じ PR の修正も、新しい自動レビューと自動修正も行いません。その後は、下書きのままの PR なら自動の処理も再開します。',
          end,
          syncNote(view),
        ].join(''),
      };
    case 'closed':
      return {
        title: 'PR はマージされずに閉じられました',
        body: [
          `この依頼は完了していません。${reason}`,
          `${resume}GitHub で PR を開き直します。`,
          `この版をやめるときは、PR の操作は要りません。${another}`,
          syncNote(view),
        ].join(''),
      };
    default:
      return {
        title: phase === 'changed' ? 'PR が、発行した版と違います' : 'PR の状態を確認してください',
        body: [
          `この PR はマージしないでください。マージされても、この依頼の完了とは扱いません。${reason}`,
          danger,
          `${resume}GitHub で PR を発行した版に戻します。`,
          end,
          syncNote(view),
        ].join(''),
      };
  }
}

/** 修正の途中で、前の版のマージを確かめた後の説明。使える操作は変わらないが、この PR には反映できない。 */
function behindText(view: DetailView, phase: PullPhase | null): Notice {
  const { problem } = view.task;
  return {
    title: '修正の途中で、前の版がマージされました',
    body: [
      phase === 'failed' && problem ? `${problem.message.replace(/。$/, '')}。` : '',
      '途中の修正は、マージされた PR に含まれず、承認も納品もされていません。再開しても、この PR には反映できません。',
      availableActions(view, false).includes('reconcile')
        ? `公開の結果は「${ACTION_LABELS.reconcile}」で確かめられます。`
        : '',
      '続きは、マージ後の基準ブランチで新しい依頼にしてください。',
    ].join(''),
  };
}

const KEPT_PULL = '前に発行した PR は残っています。更新が終わるまで、マージや下書きの解除はしないでください。';

/** 発行済みの PR を更新する途中の説明。別の PR を作るように見せず、前の版のマージを避けてもらう。 */
function updateText(view: DetailView, phase: PullPhase | null): Notice {
  const { task: t } = view;
  const offered = availableActions(view, false);
  const version = `${versionName(t)} ${short(t.candidate?.digest)}`;
  switch (phase) {
    case 'waiting':
      return {
        title: '同じドラフト PR を自動で更新します',
        body: [
          `検証と内部の判断に合格しました。${KEPT_PULL}`,
          offered.includes('publish') ? `始まらないときは「${UPDATE_LABEL}」を選んでください。` : '',
        ].join(''),
      };
    case 'failed':
      return {
        title: 'ドラフト PR を更新できていません',
        body: [
          t.problem ? `${t.problem.message.replace(/。$/, '')}。` : '',
          '前に発行した PR は残っています。別の PR は作りません。まず GitHub で PR の状態を確かめてください。',
          offered.includes('publish')
            ? `閉じたか下書きを解除しただけなら、開いた下書きに戻すと「${UPDATE_LABEL}」で再試行できます。`
            : '',
        ].join(''),
      };
    case 'publishing':
      return { title: 'ドラフト PR を更新しています', body: `${version} を反映しています。${KEPT_PULL}` };
    case 'unconfirmed':
      return {
        title: 'PR を更新できたかを確認できません',
        body: [
          `修正が届いている可能性があるため、別の PR は作らずに照合します。対象は${version} だけです。`,
          '反映済みなら確認だけを行い、前の版のまま開いた下書きなら同じ差分で更新します。',
          KEPT_PULL,
          offered.includes('reconcile')
            ? `PR の状態と、接続、権限を確認してから「${ACTION_LABELS.reconcile}」を選んでください。`
            : '',
        ].join(''),
      };
    default:
      return {
        title: '修正した版で、同じドラフト PR を更新します',
        body: `検証と内部の判断に合格すると、自動で更新します。${KEPT_PULL}`,
      };
  }
}

/** これから差分を作る依頼か。調査や準備だけで終わる依頼に、PR ができるとは伝えない。 */
function headsForPull(view: DetailView): boolean {
  const { task: t } = view;
  if (['canceled', 'delivered'].includes(t.state) || preparing(t) || continuesAnew(view)) return false;
  return !consulting(t) || t.state === 'proposal';
}

function pullText(view: DetailView, phase: PullPhase | null): Notice {
  const { task: t } = view;
  const offered = availableActions(view, false);
  const sync = syncNote(view);
  // 下書きを解除した PR でも依頼は受け付けられ、更新で失敗する。先に伝える。
  const fix = offered.includes('revise')
    ? `直したいときは「${ACTION_LABELS.revise}」を選ぶと、同じドラフト PR を更新します。終わるまで今の版をマージしないでください。下書きを解除した PR は更新できません。`
    : '';
  switch (phase) {
    case null:
      return {
        title: '差分の承認は GitHub の PR で行います',
        body: [
          offered.includes('approve')
            ? `「${ACTION_LABELS.approve}」は実装を始めるための承認で、差分の承認とは別です。`
            : '',
          '検証と内部の判断に合格すると、ドラフト PR を自動で作成します。',
        ].join(''),
      };
    case 'waiting':
      return {
        title: 'ドラフト PR を自動で作成します',
        body: [
          '検証と内部の判断に合格しました。この画面で差分を承認する必要はありません。',
          offered.includes('publish') ? `始まらないときは「${ACTION_LABELS.publish}」を選んでください。` : '',
        ].join(''),
      };
    case 'failed':
      return {
        title: 'ドラフト PR を作成できていません',
        body: [
          t.problem ? `${t.problem.message.replace(/。$/, '')}。` : '',
          offered.includes('publish') ? `「${ACTION_LABELS.publish}」で再試行できます。` : '',
        ].join(''),
      };
    case 'overtaken':
      return {
        title: '修正を反映する前に、前の版がマージされました',
        body: [
          `今回の修正版（${versionName(t)} ${short(t.candidate?.digest)}）はマージされた PR に含まれず、承認も納品もされていません。この依頼では、修正と公開を続けられません。`,
          offered.includes('download')
            ? `修正版は「${ACTION_LABELS.download}」で受け取れます。受付時のコミットからの差分で、マージ済みの内容も含むため、そのまま適用せずに足りない変更を確かめてください。`
            : '',
          '続きは、マージ後の基準ブランチで新しい依頼にしてください。Issue は指定せず、残った変更を書きます。',
        ].join(''),
      };
    case 'publishing':
      return {
        title: 'ドラフト PR を作成しています',
        body: `${versionName(t)} ${short(t.candidate?.digest)} を公開先と照合しています。終わると、ここに PR へのリンクを表示します。`,
      };
    case 'unconfirmed':
      return unconfirmedNotice(view);
    case 'open':
      return {
        title: 'GitHub の PR で差分を確認してください',
        body: `レビューと CI の結果を確かめ、PR をマージすると完了です。Approve だけでは完了になりません。自動ではマージしません。${fix}${sync}`,
      };
    case 'changed':
      return {
        title: 'PR が、発行した版と違います',
        body: `この PR がマージされても、この依頼の完了とは扱いません。発行した後の変更を GitHub で確かめてください。${sync}`,
      };
    case 'closed':
      return {
        title: 'PR はマージされずに閉じられました',
        body: `この依頼は完了していません。続けるときは、GitHub で PR を開き直してください。${sync}`,
      };
    case 'merged':
      return {
        title: '対象の PR がマージされました',
        body: [
          '発行した版のマージを確認しました。この依頼は完了です。',
          trialWithdrawn(t)
            ? 'この版の引き継ぎは停止中ですが、マージは取り消されません。直す必要があれば、マージ後の基準ブランチで新しい依頼にしてください。'
            : '',
        ].join(''),
      };
    case 'unknown':
      return {
        title: 'PR の状態を確認してください',
        body: `この画面では判別できない状態です。GitHub で PR を開いて確かめてください。${sync}`,
      };
  }
}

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
  if (code === 'planning_question') return { title: '確認したいこと', body: message };
  if (code === 'needs_check')
    return {
      title: '検証の追加が必要です',
      body: [j?.action, message].filter(Boolean).join(' '),
      evidence: '判断の根拠を見る',
    };
  if (code === 'unsure')
    return j
      ? { title: '確認したいこと', body: j.action, evidence: '判断の根拠を見る' }
      : { title: '判断が必要です', body: message, evidence: '保留した観点を見る' };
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

/** 指摘した人。記録がなければ、作成者で補わない。 */
const askerName = ({ by }: EventView): string => (by ? personName(by) : by === null ? '記録なし' : '');

/** 起点があるときは指摘が 2 件並ぶので、それぞれの文に、指摘した人を添える。 */
function requestText(request: EventView): string {
  const asker = askerName(request);
  return `r${request.revision}${asker && `　指摘した人 ${asker}`}　${request.detail}`;
}

/** 指摘と返答。どの記録を示すかはサーバーが CLI と共通の規則で選ぶので、画面では選び直さない。 */
export function exchangeFacts(exchange: ExchangeView, unanswered: string): Fact[] {
  const { asked, between, first, latest, origin } = exchange;
  const { text, report }: EventText = latest ? eventText(latest) : { text: unanswered };
  const rows: Fact[] = origin
    ? [
        ['起点の指摘', requestText(origin)],
        ['間の指摘', between ? `${between} 件。履歴で読めます。` : ''],
        ['最新の指摘', requestText(asked)],
      ]
    : [
        ['指摘した人', askerName(asked)],
        ['最新の指摘', `r${asked.revision}　${asked.detail}`],
      ];
  if (first && latest) {
    const early = eventText(first);
    const explained = early.report ? `「${early.report}」` : '';
    rows.push(
      ['最初の返答', `r${first.revision}（途中版での返答）　${early.text}${explained}`],
      ['最新の報告', `r${latest.revision}　${text}`],
    );
  } else rows.push(['今回の返答', text]);
  return written([...rows, ['実装担当の説明', report ? `「${report}」` : '']]);
}

/** 発言の記録を、確定した条件や採否と取り違えないための説明。 */
export function exchangeNote({ first, origin }: ExchangeView): string {
  return [
    '指摘と返答は、その時の発言です。採否や確定した条件を示すものではありません。',
    origin
      ? '起点の指摘の修正が止まり、最新の指摘で続けました。変わったファイルは最新の指摘の後の分だけなので、起点の指摘は差分全体で確かめてください。'
      : '',
    first ? '最初の返答の後にも報告があります。今の版でも同じかは、差分で確かめてください。' : '',
  ].join('');
}

// 質問がないときに付く見出し。「修正指示」は以前の記録に残っている。
const HEADINGS = ['修正の依頼', '修正指示'];

export function followUpFacts(view: DetailView): Fact[] {
  const { exchange, task: t, revised } = view;
  if (!exchange) return [];
  const { asked, latest } = exchange;
  const answers = managed(t) ? Object.values(t.answers ?? {}) : [];
  const given = answers.find((a) => a.revision === asked.revision && !HEADINGS.includes(a.question));
  const rows: Fact[] = [
    ['指摘時の質問', given?.question ?? ''],
    ...exchangeFacts(exchange, '採用した返答はまだありません。下の報告と検証は依頼時の版のものです。'),
    ['確認範囲', revised?.summary ?? ''],
    ['変わったファイル', list(revised?.changed).join('、')],
    ['外れたファイル', list(revised?.dropped).join('、')],
    // 返答がない間、残っている判定は依頼前の版のもの。
    ['AI の判断', nameOf(VERDICTS, latest ? view.decision?.verdict : 'pending', '未判定')],
  ];
  return rows.filter(([, value]) => value !== '');
}

export interface AnswerRow {
  label: string;
  answer: AnswerView;
}

const settlesUnmet = (name: string): boolean => name.startsWith('unmet-');
const atRevision = ({ revision }: AnswerView): string => (revision ? ` · r${revision}` : '');

function sortedAnswers(t: TaskView): [name: string, answer: AnswerView][] {
  return Object.entries(t.answers ?? {}).sort(([, a], [, b]) => (a.revision ?? 0) - (b.revision ?? 0));
}

/** 判断への回答と補足。未実施の作業への回答は問いが違うので、unmetAnswers に分ける。 */
export function answerRows(t: TaskView): AnswerRow[] {
  return sortedAnswers(t)
    .filter(([name]) => !settlesUnmet(name))
    .map(([name, answer]) => ({
      label:
        (name === 'plan'
          ? '提案の承認時'
          : name.startsWith('direction-')
            ? '補足・修正指示'
            : nameOf(LENSES, name, '判断への回答')) + atRevision(answer),
      answer,
    }));
}

/** 担当が実施できなかった作業に、人が答えた記録。古い順。 */
export function unmetAnswers(t: TaskView): AnswerRow[] {
  return sortedAnswers(t)
    .filter(([name]) => settlesUnmet(name))
    .map(([, answer], index) => ({ label: `${index + 1} 回目${atRevision(answer)}`, answer }));
}

const written = (rows: Fact[]): Fact[] => rows.filter(([, value]) => value !== '');

/** 後から Git や設定が変わっても、この依頼が使い続ける版。記録がないものは、固定したと書かない。 */
export function fixedFacts(t: TaskView): Fact[] {
  const { base_image: image, definition } = t;
  if (!definition && !image) return [];
  const target = t.input.target
    ? `${t.input.target} · ${t.branch} · ${short(t.base)}`
    : '作業先なし（コードを取得しません）';
  return written([
    ['プロジェクトの定義', definition ? `${definition.url} · ${short(definition.commit)}` : ''],
    ['作業対象', definition ? target : ''],
    ['基本の作業環境', image?.reference ?? '固定した記録はありません'],
  ]);
}

export function selectionMethod({ chosen_by_orchestrator: chosen, method }: PreparationView): string {
  return nameOf(SELECTIONS, method ?? (chosen ? 'agent' : undefined));
}

/** 候補を比べたときに分かっていたこと。選ばなかった理由と、不明なまま残した点を分ける。 */
export function selectionFacts({ name, survey }: PreparationView): Fact[] {
  const needs = list(survey?.needs).map(
    ({ source, tool, version }) => `${[tool, version].filter(Boolean).join(' ')}（${source}）`,
  );
  return written([
    ['候補', name ? '' : list(survey?.candidates).join('、')],
    ['必要な道具', needs.join('\n')],
    ...Object.entries(survey?.missing ?? {}).map(([key, why]): Fact => [`${key} を外した理由`, why.join('\n')]),
    ...Object.entries(survey?.unknown ?? {}).map(([key, why]): Fact => [`${key} の不明点`, why.join('\n')]),
  ]);
}

export function checkStatus(t: TaskView): Status & { text: string } {
  const checks = list(t.checks);
  const failed = checks.filter((check) => check.exit !== 0).length;
  const first = checks[0];
  if (!first) return { label: '未実施', tone: 'idle', text: '検証はまだ実行していません' };
  const text = checks.length === 1 ? list(first.command).join(' ') : `${checks.length} 件のコマンドを実行`;
  if (failed)
    return {
      label: '失敗',
      tone: 'attention',
      text: checks.length === 1 ? text : `${checks.length} 件中 ${failed} 件が失敗`,
    };
  return t.candidate && t.checked === t.candidate.digest
    ? { label: '成功', tone: 'good', text }
    : { label: '未確定', tone: 'hold', text: '今の差分に対する結果か確認できません' };
}

export function testFiles(check: CheckView): string {
  if (check.exit !== 0) return '';
  const passed = check.test_selection?.count ?? 0;
  const skipped = check.test_selection?.skipped ?? 0;
  const totals = passed + skipped > 0 ? `テストファイル 合格 ${passed} スキップ ${skipped}` : '';
  return totals && passed === list(check.test_selection?.files).length
    ? totals
    : [totals, 'この出力からテストファイルの一覧は比較できません。'].filter(Boolean).join('\n');
}

// 検査対象や操作の比較も reports に入るため、必須の観点だけを数える。
export function observations(t: TaskView): { received: number; total: number } {
  const lenses = Object.keys(OBSERVERS);
  return { received: lenses.filter((lens) => t.reports?.[lens]).length, total: lenses.length };
}

export function judgmentWait(t: TaskView): string {
  if (t.measuring) return '操作の比較後に判断します';
  const received = Object.keys(t.reports ?? {}).length;
  if (t.stage === 'verify' && (received > 0 || [t.active, ...list(t.peers)].some((a) => a?.verify_id)))
    return 'コードの観測と機械検証を進めています。判定は検証後です';
  if (t.stage === 'observe') return '同じ版の観測を待っています';
  if (t.stage === 'decide') return '報告を照合しています';
  return '検証の成功後に観測します';
}

function totals(rows: readonly ResponseView[], names: Readonly<Record<string, string>>): string {
  return Object.entries(names)
    .map(([use, name]) => ({ name, count: rows.filter((r) => r.use === use).length }))
    .filter(({ count }) => count > 0)
    .map(({ name, count }) => `${name} ${count} 件`)
    .join('、');
}

export function findingSummary(j: JudgmentView | undefined, wait: string): string {
  if (!j) return wait;
  const answered = list(j.responses).filter((r) => r.ref !== 'comparison-1' || r.use !== 'dismiss');
  const earlier = answered.filter((r) => r.ref.startsWith('earlier-'));
  const current = answered.filter((r) => !r.ref.startsWith('earlier-'));
  const findings = current.length
    ? totals(current, USES)
    : list(j.corrections).length
      ? '統括が修正点を発見'
      : '指摘なし';
  return earlier.length ? `${findings}。以前の問題　${totals(earlier, EARLIER_USES)}` : findings;
}

export interface SignalRow extends Status {
  ref: string;
  fact: string;
  place: string;
  details: readonly Fact[];
  settled: boolean;
}
export interface ReportGroup {
  lens: string;
  label: string;
  received: boolean;
  summary: string;
  rows: readonly SignalRow[];
}

const USE_TONES: Readonly<Record<ResponseView['use'], Tone>> = {
  fix: 'attention',
  ask: 'hold',
  keep: 'good',
  dismiss: 'idle',
};
const REPORTS: Readonly<Record<Report['lens'], string>> = {
  ...OBSERVERS,
  verification: '検査対象の比較',
  comparison: '操作の比較',
  earlier: '以前の問題の再確認',
};

// 報告は判定ではない。採否は、その報告に対する統括の回答だけから示す。
export function reportGroups(
  reports: ReportsView | null | undefined,
  judgment: JudgmentView | undefined,
  current: boolean,
): ReportGroup[] {
  const replies = new Map(list(judgment?.responses).map((r) => [r.ref, r]));
  return Object.entries(REPORTS).flatMap(([lens, label]) => {
    const report = reports?.[lens];
    // 現在の操作の比較は専用の欄に出す。
    if ((!report && !Object.hasOwn(OBSERVERS, lens)) || (current && lens === 'comparison')) return [];
    const earlier = lens === 'earlier';
    const rows = Object.entries(report?.signals ?? {}).map(([ref, signal]): SignalRow => {
      const reply = replies.get(ref);
      const dismissed = reply?.use === 'dismiss';
      const place = earlier
        ? `${signal.file.replace(/^decision-/, '判断 ').replace(/^pull-/, '公開後レビュー ')} の修正 ${signal.line}`
        : signal.file
          ? `${signal.file}:${signal.line}`
          : '';
      const details: Fact[] = [
        [earlier ? '必要だった結果' : '影響', signal.impact],
        [earlier ? '当時の記録' : '未確認', signal.uncertainty],
        ['判断の理由', reply?.reason ?? ''],
      ];
      return {
        ref,
        fact: signal.fact,
        place,
        details: details.filter(([, value]) => value),
        label:
          lens === 'comparison' && dismissed
            ? '追加修正なし'
            : nameOf(earlier ? EARLIER_USES : USES, reply?.use, '未判断'),
        tone: earlier && dismissed ? 'withdrawn' : (lookup(USE_TONES, reply?.use) ?? 'idle'),
        // 撤回した問題は人の確認が要るため、解消と判断したものとは分けて開いておく。
        settled: earlier ? reply?.use === 'keep' : dismissed,
      };
    });
    return [
      {
        lens,
        label,
        received: Boolean(report),
        summary: report?.summary ?? '観測を待っています',
        rows,
      },
    ];
  });
}

export function behaviorStatus(b: BehaviorView): Status {
  return lookup(BEHAVIOR_STATES, b.status) ?? { label: '未完了', tone: 'idle' };
}
export const conclusive = (b: BehaviorView): boolean => b.status === 'same' || b.status === 'different';

export function sampleText(sample: SampleView | undefined): string {
  if (!sample) return '未測定';
  return sample.status === 'ok' ? (sample.value ?? '') : nameOf(SAMPLES, sample.status, '不明');
}

export function currentOperation(view: DetailView): (Status & { text: string }) | null {
  const { measuring, behavior } = view.task;
  if (measuring)
    return {
      label: '未完了',
      tone: 'idle',
      text: !measuring.input
        ? '比較する操作を検討中です'
        : measuring.before
          ? '候補の結果を確認中です'
          : '原版の結果を確認中です',
    };
  const current = list(behavior).find((b) => b.id === view.current_behavior_id);
  if (!current) return null;
  const reason = list(view.judgment?.responses).find((r) => r.ref === 'comparison-1')?.reason;
  return {
    ...behaviorStatus(current),
    text: [nameOf(TRENDS, current.trend), reason || current.summary].filter(Boolean).join('。'),
  };
}

// 番号は保存順。記録の参照 decision-N と一致させる。
export function pastDecisions(view: DetailView): { number: number; record: DecisionRecordView }[] {
  const past = list(view.task.decisions).map((record, index) => ({ number: index + 1, record }));
  if (view.judgment) past.pop();
  return past.reverse();
}

export function outputRows(t: TaskView): { output: OutputView; kind: string; latest: boolean }[] {
  const outputs = list(t.outputs);
  return outputs
    .map((output, index) => ({
      output,
      kind: nameOf(OUTPUT_KINDS, output.kind, '成果'),
      latest: index === outputs.length - 1,
    }))
    .reverse();
}

// 根拠の @1 は、記録された対応表を優先し、ない旧記録だけ参照順で引く。
export function citedRef(
  source: { cited?: Readonly<Record<string, string>>; from?: List<string> },
  citation: CitationView,
): string | undefined {
  if (citation.ref) return citation.ref;
  if (!/^@\d+$/.test(citation.source)) return undefined;
  return source.cited?.[citation.source] || list(source.from)[Number(citation.source.slice(1)) - 1];
}
