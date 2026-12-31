// 差分の承認先を GitHub の PR にした依頼の、今の状況と次にすることの案内。
// 使える操作はサーバーが示したものだけを使う。開いた PR の状況の言葉は open-pull.ts にある。

import {
  actionLabel,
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
  draftLifted,
  mergedMeanwhile,
  previousMerged,
  type PullPhase,
  pullPhase,
  reviewsPull,
  revisesMerged,
  updatesPull,
  watchFailed,
} from '@/lib/publication';
import { CI_STATES, PULL_STATES, type Tone } from './labels';
import {
  consulting,
  type Fact,
  list,
  type Notice,
  preparing,
  running,
  short,
  type Status,
  taskStatus,
  written,
} from './model';
import { type OpenPull, openPull } from './open-pull';
import { leadsWithReply } from './pull-reply';
import type { DetailView } from './types';

/** 題名の横に出す状況。開いた PR では、その下の案内と同じ理由を示す。 */
export function viewStatus(view: DetailView): Status {
  const { task: t } = view;
  if (revisesMerged(t)) return PULL_STATES.overtaken;
  const open = openPull(view);
  if (!open || trialWithdrawn(t)) return taskStatus(t);
  return isHeld(view) ? { label: '参照元を要確認', tone: 'hold' } : open;
}

export function unconfirmedNotice(view: DetailView): Notice {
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

/** body は、開かなくても必ず読める文。more は、続け方ややめ方のように、必要なときに開く文。 */
interface PullText {
  title: string;
  body: string;
  more?: string;
}

export interface PullNotice extends PullText {
  tone: Tone;
  more: string;
  facts: readonly Fact[];
  /** PR も差分もない段階の前触れ。今決めることより先には示さない。 */
  ahead?: true;
}

const APPROVED_ON: Fact = ['差分の承認先', 'GitHub の PR（この画面では承認しません）'];

/** 差分の承認先を PR にした依頼の、承認先と次の操作。差分ができる前から示す。ほかの方式では null。 */
export function pullNotice(view: DetailView): PullNotice | null {
  const { task: t } = view;
  if (!approvesOnPull(t)) return null;
  if (t.state === 'canceled' && t.published_url) return canceledNotice(view);
  if (reviewsPull(t)) return reviewNotice(view);
  const phase = pullPhase(t);
  if (!phase && !headsForPull(view)) return null;
  const updating = updatesPull(t);
  const behind = revisesMerged(t);
  // 納品を止めている間は、自動でも手動でも PR を作れない。
  const held = phase === 'waiting' && isHeld(view);
  // 発行した後に止めた版。マージを確かめた後は、止めていても事実を示す。
  const halted = t.state === 'published' && phase !== 'merged' && isHeld(view);
  const open = halted ? null : openPull(view);
  const text = behind
    ? behindText(view, phase)
    : held
      ? heldText(updating)
      : halted
        ? haltedText(view, phase)
        : open
          ? openText(view, open)
          : updating
            ? updateText(view, phase)
            : pullText(view, phase);
  const failing = watchFailed(t);
  const tone = behind ? 'attention' : (open?.tone ?? (phase ? PULL_STATES[phase].tone : 'idle'));
  return {
    title: text.title,
    body: failing ? `${WATCH_FAILED}${text.body}` : text.body,
    more: text.more ?? '',
    ...(phase === null && !updating && { ahead: true as const }),
    tone: held || ((failing || halted) && tone !== 'attention') ? 'hold' : tone,
    facts: written([
      ['対象リポジトリ', t.github ?? ''],
      APPROVED_ON,
      // マージに進める段階では、本文に同じ条件を書いている。
      ['完了の条件', open && open.code !== 'pull_ready' ? COMPLETION : ''],
      ['マージ先', t.branch],
      ['前に発行した版', updating || phase === 'overtaken' ? short(t.pr_previous) : ''],
      ['発行した版', short(t.pr_head)],
    ]),
  };
}

const COMPLETION =
  '発行した版のまま、PR が GitHub でマージされたのを確かめること。Approve だけでは完了しません。';

const WATCH_FAILED =
  'PR の自動確認に失敗しています。PR の状態、投稿、CI、レビューは最後に確認できた時点のものです。今の状態は GitHub で確かめてください。理由は履歴にあります。';

const syncNote = (view: DetailView): string =>
  availableActions(view, false).includes('reconcile')
    ? `GitHub で操作した後に「${SYNC_LABEL}」を選ぶと、この画面に反映します。`
    : '';

function canceledNotice({ task: t }: DetailView): PullNotice {
  const text: PullText =
    previousMerged(t) || mergedMeanwhile(t)
      ? {
          title: '前に発行した版の PR はマージ済みです',
          body: 'この依頼は取り消しました。今回の修正版は PR に反映されていません。',
        }
      : {
          title: '前に発行した PR は残っています',
          body: 'この依頼は取り消しましたが、PR は閉じていません。不要なら GitHub で閉じてください。',
        };
  return { ...text, more: '', tone: 'hold', facts: written([['前に発行した版', short(t.pr_previous)]]) };
}

/** 発行した版のレビューの途中か、途中で止まった後。 */
function reviewNotice(view: DetailView): PullNotice {
  const { task: t } = view;
  const halted = isHeld(view) ? haltedText(view, 'open') : null;
  const moving = running(t);
  return {
    // 結果は、最後の実行環境を片付ける前に記録される。
    title: ['queued', 'running'].includes(t.state)
      ? '発行した版をレビューしています'
      : moving
        ? '発行した版のレビューの後片付けをしています'
        : '発行した版のレビューが止まっています',
    body: halted
      ? `PR と差分は変わりません。この PR はマージしないでください。${halted.body}`
      : moving
        ? 'PR と差分は変わりません。結果は承認ではなく、人が判断するための材料です。結果が出るまで、マージは待ってください。'
        : 'PR と差分は変わりません。レビューを終えていないので、問題がないとは扱いません。',
    more: halted?.more ?? '',
    tone: moving && !halted ? 'active' : 'hold',
    facts: written([
      ['対象リポジトリ', t.github ?? ''],
      APPROVED_ON,
      ['マージ先', t.branch],
      ['発行した版', short(t.pr_head)],
    ]),
  };
}

/** 開いた PR。状況の説明は表の文を使い、依頼ごとに違うことだけを足す。 */
function openText(view: DetailView, open: OpenPull): PullText {
  const fix = !availableActions(view, false).includes('revise')
    ? ''
    : draftLifted(view.task)
      ? '直すときは、先に GitHub で PR を下書きに戻してください。'
      : `直したいときは「${ACTION_LABELS.revise}」を選ぶと、同じドラフト PR を更新します。終わるまで今の版をマージしないでください。下書きを解除した PR は更新できません。`;
  const { body, more } = (leadsWithReply(view) && open.revised) || { body: open.body, more: '' };
  return {
    title: open.title,
    body: `${body}${openAddition(view, open)}`,
    more: `${more}${fix}${syncNote(view)}`,
  };
}

function openAddition({ standing, task: t }: DetailView, { code }: OpenPull): string {
  if (code === 'pull_fix') {
    if (draftLifted(t)) return '下書きが解除されているため、自動では直しません。';
    return standing?.group === 'active'
      ? '自動の修正が始まるのを待ってください。'
      : '内容を確かめ、直すかを決めてください。';
  }
  if (code !== 'pull_undrafted') return '';
  // 下書きの解除は、レビューや CI が済んだことを示さない。
  const ci = t.pr_feed && (lookup(CI_STATES, t.pr_feed.ci) ?? CI_STATES.unknown).label;
  return [
    ci ? `最後に確認した CI は「${ci}」です。` : '',
    t.pr_review?.head === t.pr_head ? '' : '今の版のレビュー結果はありません。',
  ].join('');
}

function heldText(updating: boolean): PullText {
  const work = updating ? '更新' : '作成';
  return {
    title: `PR の${work}を止めています`,
    body: `引き継ぎの停止か、参照元の警告があります。解消するまで PR は${work}しません。`,
  };
}

/** 発行した版を使えない間の説明。マージも修正も勧めず、続けるための条件と、やめるときの操作を分けて示す。 */
function haltedText(view: DetailView, phase: PullPhase | null): PullText {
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
        ].join(''),
        more: [
          'それまでは、同じ PR の修正も、新しい自動レビューと自動修正も行いません。その後は、下書きのままの PR なら自動の処理も再開します。',
          end,
          syncNote(view),
        ].join(''),
      };
    case 'closed':
      return {
        title: 'PR はマージされずに閉じられました',
        body: `この依頼は完了していません。${reason}${resume}GitHub で PR を開き直します。`,
        more: `この版をやめるときは、PR の操作は要りません。${another}${syncNote(view)}`,
      };
    default:
      return {
        title: phase === 'changed' ? 'PR が、発行した版と違います' : 'PR の状態を確認してください',
        body: [
          `この PR はマージしないでください。マージされても、この依頼の完了とは扱いません。${reason}`,
          danger,
          `${resume}GitHub で PR を発行した版に戻します。`,
        ].join(''),
        more: `${end}${syncNote(view)}`,
      };
  }
}

/** 修正の途中で、前の版のマージを確かめた後の説明。使える操作は変わらないが、この PR には反映できない。 */
function behindText(view: DetailView, phase: PullPhase | null): PullText {
  const { task: t } = view;
  const check = availableActions(view, false).find((name) => name === 'reconcile' || name === 'publish');
  return {
    title: '修正の途中で、前の版がマージされました',
    body: [
      phase === 'failed' && t.problem ? `${t.problem.message.replace(/。$/, '')}。` : '',
      '途中の修正は、マージされた PR に含まれず、承認も納品もされていません。続けても、この PR には反映できません。',
      check ? `公開の結果は「${actionLabel(check, t)}」で確かめられます。` : '',
      '続きは、マージ後の基準ブランチで新しい依頼にしてください。',
    ].join(''),
  };
}

const KEPT_PULL = '前に発行した PR は残っています。更新が終わるまで、マージや下書きの解除はしないでください。';

/** 発行済みの PR を更新する途中の説明。別の PR を作るように見せず、前の版のマージを避けてもらう。 */
function updateText(view: DetailView, phase: PullPhase | null): PullText {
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
          KEPT_PULL,
          offered.includes('reconcile')
            ? `PR の状態と、接続、権限を確認してから「${ACTION_LABELS.reconcile}」を選んでください。`
            : '',
        ].join(''),
        more: '照合では、反映済みなら確認だけを行い、前の版のまま開いた下書きなら同じ差分で更新します。',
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

/** 初めて PR を作るまでと、PR が開いていないときの説明。 */
function pullText(view: DetailView, phase: PullPhase | null): PullText {
  const { task: t } = view;
  const offered = availableActions(view, false);
  const sync = syncNote(view);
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
          '続きは、マージ後の基準ブランチで新しい依頼にしてください。',
        ].join(''),
        more: [
          '新しい依頼では Issue を指定せず、残った変更を書きます。',
          offered.includes('download')
            ? `修正版は「${ACTION_LABELS.download}」で受け取れます。受付時のコミットからの差分で、マージ済みの内容も含むため、そのまま適用せずに足りない変更を確かめてください。`
            : '',
        ].join(''),
      };
    case 'publishing':
      return {
        title: 'ドラフト PR を作成しています',
        body: `${versionName(t)} ${short(t.candidate?.digest)} を公開先と照合しています。終わると、PR を開けます。`,
      };
    case 'unconfirmed':
      return unconfirmedNotice(view);
    case 'changed':
      return {
        title: 'PR が、発行した版と違います',
        body: `この PR がマージされても、この依頼の完了とは扱いません。発行した後の変更を GitHub で確かめてください。${sync}`,
      };
    case 'closed':
      return {
        title: 'PR はマージされずに閉じられました',
        body: `この依頼は完了していません。続けるときは、GitHub で PR を開き直してください。やめるときは、PR の操作は要りません。${sync}`,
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
    default:
      return {
        title: 'PR の状態を確認してください',
        body: `この画面では判別できない状態です。GitHub で PR を開いて確かめてください。${sync}`,
      };
  }
}
