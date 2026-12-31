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
import { ACTION_LABELS, sentences, SYNC_LABEL, UPDATE_LABEL } from '@/features/actions/labels';
import { say } from '@/lib/locale';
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
import type { DetailView, TaskView } from './types';

/** 題名の横に出す状況。開いた PR では、その下の案内と同じ理由を示す。 */
export function viewStatus(view: DetailView): Status {
  const { task: t } = view;
  if (revisesMerged(t)) return PULL_STATES.overtaken;
  const open = openPull(view);
  if (!open || trialWithdrawn(t)) return taskStatus(t);
  return isHeld(view) ? { label: say('参照元を要確認', 'Sources need checking'), tone: 'hold' } : open;
}

/** 対象の差分と、その識別子。英語では、文の途中で the に続けて使う。 */
function versionRef(t: TaskView): string {
  const digest = short(t.candidate?.digest);
  return say(`${versionName(t)} ${digest}`, `${versionName(t)}${digest && ` (${digest})`}`);
}

/** 記録された問題の原文を、後の文へ続ける。言葉は変えない。 */
function problemText({ problem }: TaskView): string {
  if (!problem) return '';
  const { message } = problem;
  return say(`${message.replace(/。$/, '')}。`, /[.!?。]$/.test(message) ? message : `${message}.`);
}

export function unconfirmedNotice(view: DetailView): Notice {
  const { task: t } = view;
  return {
    title: say(
      'GitHub に公開できたかを確認できません',
      'Could not confirm whether the changes were published to GitHub',
    ),
    body: sentences(
      say(
        '公開が届いている可能性があるため、作り直さずに照合します。',
        'They may already have reached GitHub, so this is verified rather than created again.',
      ),
      say(`対象は${versionRef(t)} だけです。`, `Only the ${versionRef(t)} are covered.`),
      say(
        '一致するドラフト PR があればそれを使い、なければ同じ差分から作成します。',
        'If a matching draft PR exists, it is used. Otherwise, one is created from the same changes.',
      ),
      view.actions.includes('reconcile') &&
        say(
          `接続と権限を確認してから「${ACTION_LABELS.reconcile}」を選んでください。`,
          `Check the connection and permissions, then select “${ACTION_LABELS.reconcile}”.`,
        ),
    ),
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

const approvedOn = (): Fact => [
  say('差分の承認先', 'Changes approved on'),
  say('GitHub の PR（この画面では承認しません）', 'The PR on GitHub (not on this screen)'),
];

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
    body: sentences(failing && watchFailedNote(), text.body),
    more: text.more ?? '',
    ...(phase === null && !updating && { ahead: true as const }),
    tone: held || ((failing || halted) && tone !== 'attention') ? 'hold' : tone,
    facts: written([
      [say('対象リポジトリ', 'Repository'), t.github ?? ''],
      approvedOn(),
      // マージに進める段階では、本文に同じ条件を書いている。
      [say('完了の条件', 'Completion condition'), open && open.code !== 'pull_ready' ? completion() : ''],
      [say('マージ先', 'Merge into'), t.branch],
      [
        say('前に発行した版', 'Previously issued version'),
        updating || phase === 'overtaken' ? short(t.pr_previous) : '',
      ],
      [say('発行した版', 'Issued version'), short(t.pr_head)],
    ]),
  };
}

const completion = (): string =>
  say(
    '発行した版のまま、PR が GitHub でマージされたのを確かめること。Approve だけでは完了しません。',
    'Confirming that the PR was merged on GitHub with the issued version unchanged. An Approve alone does not complete this task.',
  );

const watchFailedNote = (): string =>
  say(
    'PR の自動確認に失敗しています。PR の状態、投稿、CI、レビューは最後に確認できた時点のものです。今の状態は GitHub で確かめてください。理由は履歴にあります。',
    'Automatic PR checks are failing. The PR status, comments, CI, and review shown here are from the last successful check. Check the current status on GitHub. The reason is in the history.',
  );

const syncNote = (view: DetailView): string =>
  availableActions(view, false).includes('reconcile')
    ? say(
        `GitHub で操作した後に「${SYNC_LABEL}」を選ぶと、この画面に反映します。`,
        `After you make a change on GitHub, select “${SYNC_LABEL}” to update this screen.`,
      )
    : '';

/** 続きを新しい依頼にするときの、始める場所。 */
const carryOn = (): string =>
  say(
    '続きは、マージ後の基準ブランチで新しい依頼にしてください。',
    'To carry on, create a new task on the base branch as it is after the merge.',
  );

function canceledNotice({ task: t }: DetailView): PullNotice {
  const text: PullText =
    previousMerged(t) || mergedMeanwhile(t)
      ? {
          title: say(
            '前に発行した版の PR はマージ済みです',
            'The PR for the previously issued version has been merged',
          ),
          body: say(
            'この依頼は取り消しました。今回の修正版は PR に反映されていません。',
            'This task was canceled. This revision was not published to the PR.',
          ),
        }
      : {
          title: say('前に発行した PR は残っています', 'The previously issued PR is still there'),
          body: say(
            'この依頼は取り消しましたが、PR は閉じていません。不要なら GitHub で閉じてください。',
            'This task was canceled, but that did not close the PR. If you do not need it, close it on GitHub.',
          ),
        };
  return {
    ...text,
    more: '',
    tone: 'hold',
    facts: written([[say('前に発行した版', 'Previously issued version'), short(t.pr_previous)]]),
  };
}

/** 発行した版のレビューの途中か、途中で止まった後。 */
function reviewNotice(view: DetailView): PullNotice {
  const { task: t } = view;
  const halted = isHeld(view) ? haltedText(view, 'open') : null;
  const moving = running(t);
  return {
    // 結果は、最後の実行環境を片付ける前に記録される。
    title: ['queued', 'running'].includes(t.state)
      ? say('発行した版をレビューしています', 'Reviewing the issued version')
      : moving
        ? say(
            '発行した版のレビューの後片付けをしています',
            'Cleaning up after the review of the issued version',
          )
        : say('発行した版のレビューが止まっています', 'The review of the issued version has stopped'),
    body: sentences(
      say('PR と差分は変わりません。', 'The PR and the changes stay the same.'),
      halted
        ? sentences(say('この PR はマージしないでください。', 'Do not merge this PR.'), halted.body)
        : moving
          ? say(
              '結果は承認ではなく、人が判断するための材料です。結果が出るまで、マージは待ってください。',
              'The result is not an approval. It is there to help a person decide. Do not merge before the result is ready.',
            )
          : say(
              'レビューを終えていないので、問題がないとは扱いません。',
              'The review was not completed, so this does not mean there are no problems.',
            ),
    ),
    more: halted?.more ?? '',
    tone: moving && !halted ? 'active' : 'hold',
    facts: written([
      [say('対象リポジトリ', 'Repository'), t.github ?? ''],
      approvedOn(),
      [say('マージ先', 'Merge into'), t.branch],
      [say('発行した版', 'Issued version'), short(t.pr_head)],
    ]),
  };
}

/** 開いた PR。状況の説明は表の文を使い、依頼ごとに違うことだけを足す。 */
function openText(view: DetailView, open: OpenPull): PullText {
  const fix = !availableActions(view, false).includes('revise')
    ? ''
    : draftLifted(view.task)
      ? say(
          '直すときは、先に GitHub で PR を下書きに戻してください。',
          'To make changes, first convert the PR back to a draft on GitHub.',
        )
      : // GitHub のレビューにも Request changes があるので、英語では Sacty の操作だと書く。
        say(
          `直したいときは「${ACTION_LABELS.revise}」を選ぶと、同じドラフト PR を更新します。終わるまで今の版をマージしないでください。下書きを解除した PR は更新できません。`,
          `If you want something fixed, select “${ACTION_LABELS.revise}” in Sacty to update the same draft PR. Do not merge the current version until that finishes. A PR that is no longer a draft cannot be updated.`,
        );
  const { body, more } = (leadsWithReply(view) && open.revised) || { body: open.body, more: '' };
  return {
    title: open.title,
    body: sentences(body, openAddition(view, open)),
    more: sentences(more, fix, syncNote(view)),
  };
}

function openAddition({ standing, task: t }: DetailView, { code }: OpenPull): string {
  if (code === 'pull_fix') {
    if (draftLifted(t))
      return say(
        '下書きが解除されているため、自動では直しません。',
        'The PR is no longer a draft, so it will not be fixed automatically.',
      );
    return standing?.group === 'active'
      ? say('自動の修正が始まるのを待ってください。', 'Wait for the automatic fix to start.')
      : say(
          '内容を確かめ、直すかを決めてください。',
          'Check the proposed fix, then decide whether to make changes.',
        );
  }
  if (code !== 'pull_undrafted') return '';
  // 下書きの解除は、レビューや CI が済んだことを示さない。
  const ci = t.pr_feed && (lookup(CI_STATES, t.pr_feed.ci) ?? CI_STATES.unknown).label;
  return sentences(
    ci && say(`最後に確認した CI は「${ci}」です。`, `CI was “${ci}” when last checked.`),
    t.pr_review?.head !== t.pr_head &&
      say('今の版のレビュー結果はありません。', 'There is no review result for the current version.'),
  );
}

function heldText(updating: boolean): PullText {
  return {
    title: updating
      ? say('PR の更新を止めています', 'The PR update is on hold')
      : say('PR の作成を止めています', 'Creating the PR is on hold'),
    body: sentences(
      say(
        '引き継ぎの停止か、参照元の警告があります。',
        'Sharing is stopped, or there is a warning about the sources.',
      ),
      updating
        ? say('解消するまで PR は更新しません。', 'The PR will not be updated until this is resolved.')
        : say('解消するまで PR は作成しません。', 'The PR will not be created until this is resolved.'),
    ),
  };
}

/** 発行した版を使えない間の説明。マージも修正も勧めず、続けるための条件と、やめるときの操作を分けて示す。 */
function haltedText(view: DetailView, phase: PullPhase | null): PullText {
  const { source_warning: warning, task: t } = view;
  const stopped = trialWithdrawn(t);
  const noted = list(list(t.outputs).at(-1)?.holds).length > 0;
  const reason = sentences(
    stopped && say('この版の引き継ぎを停止しています。', 'Sharing of this version is stopped.'),
    warning &&
      say(
        '参照元を使えることを確認できていません。',
        'It could not be confirmed that the sources can be used.',
      ),
  );
  const steps = [
    stopped && noted
      ? say(
          '「関連情報」で不採用などの追記を解除し',
          'clear the rejection or similar notes under “Related information”',
        )
      : '',
    stopped
      ? say(
          '「関連情報」の「成果の引き継ぎ」で再開し',
          'resume sharing in “Result sharing” under “Related information”',
        )
      : '',
    warning
      ? say('「参照元を要確認」に示した問題を解消し', 'resolve the problem shown under “Sources need checking”')
      : '',
  ].filter(Boolean);
  // 満たす条件を先に、続けて行うことを後に書く。
  const resume = (ja: string, en: string): string =>
    say(
      `続けるときは、${steps.join('、')}てから、${ja}`,
      `To continue, first ${new Intl.ListFormat('en').format(steps)}. Then ${en}`,
    );
  const danger = say(
    'GitHub でのマージは止まらないので、マージを防ぐには PR を閉じてください。',
    'This does not block merging on GitHub, so close the PR if you need to prevent a merge.',
  );
  const another = say(
    '必要な変更を新しい依頼に書いてください。この成果は参照元にできません。',
    'Write the changes you need in a new task. This result cannot be used as a source.',
  );
  const end = sentences(
    say('この版をやめるときは、GitHub で PR を閉じ、', 'To stop using this version, close the PR on GitHub.'),
    another,
  );
  switch (phase) {
    case 'open':
      return {
        title: say('この PR はマージしないでください', 'Do not merge this PR'),
        body: sentences(
          reason,
          danger,
          resume(
            `「${ACTION_LABELS.revise}」で直すか、そのまま使うかを決めてください。`,
            `decide whether to fix it with “${ACTION_LABELS.revise}” in Sacty or use it as it is.`,
          ),
        ),
        more: sentences(
          say(
            'それまでは、同じ PR の修正も、新しい自動レビューと自動修正も行いません。その後は、下書きのままの PR なら自動の処理も再開します。',
            'Until then, the same PR will not be fixed, and no new automated review or fix will run. After that, automated processing also resumes if the PR is still a draft.',
          ),
          end,
          syncNote(view),
        ),
      };
    case 'closed':
      return {
        title: say('PR はマージされずに閉じられました', 'The PR was closed without being merged'),
        body: sentences(
          say('この依頼は完了していません。', 'This task is not complete.'),
          reason,
          resume('GitHub で PR を開き直します。', 'reopen the PR on GitHub.'),
        ),
        more: sentences(
          say(
            'この版をやめるときは、PR の操作は要りません。',
            'To stop using this version, you do not need to do anything to the PR.',
          ),
          another,
          syncNote(view),
        ),
      };
    default:
      return {
        title:
          phase === 'changed'
            ? say('PR が、発行した版と違います', 'The PR differs from the issued version')
            : say('PR の状態を確認してください', 'Check the status of the PR'),
        body: sentences(
          say(
            'この PR はマージしないでください。マージされても、この依頼の完了とは扱いません。',
            'Do not merge this PR. Even if it is merged, this task is not treated as complete.',
          ),
          reason,
          danger,
          resume('GitHub で PR を発行した版に戻します。', 'return the PR to the issued version on GitHub.'),
        ),
        more: sentences(end, syncNote(view)),
      };
  }
}

/** 修正の途中で、前の版のマージを確かめた後の説明。使える操作は変わらないが、この PR には反映できない。 */
function behindText(view: DetailView, phase: PullPhase | null): PullText {
  const { task: t } = view;
  const check = availableActions(view, false).find((name) => name === 'reconcile' || name === 'publish');
  return {
    title: say(
      '修正の途中で、前の版がマージされました',
      'The previous version was merged while the revision was in progress',
    ),
    body: sentences(
      phase === 'failed' && problemText(t),
      say(
        '途中の修正は、マージされた PR に含まれず、承認も納品もされていません。続けても、この PR には反映できません。',
        'The unfinished revision is not in the merged PR, and it has not been approved or delivered. Even if you continue, it cannot be published to this PR.',
      ),
      check &&
        say(
          `公開の結果は「${actionLabel(check, t)}」で確かめられます。`,
          `You can check the result of publishing with “${actionLabel(check, t)}”.`,
        ),
      carryOn(),
    ),
  };
}

const keptPull = (): string =>
  say(
    '前に発行した PR は残っています。更新が終わるまで、マージや下書きの解除はしないでください。',
    'The previously issued PR is still there. Do not merge it or mark it as ready for review until the update finishes.',
  );

/** 発行済みの PR を更新する途中の説明。別の PR を作るように見せず、前の版のマージを避けてもらう。 */
function updateText(view: DetailView, phase: PullPhase | null): PullText {
  const { task: t } = view;
  const offered = availableActions(view, false);
  switch (phase) {
    case 'waiting':
      return {
        title: say('同じドラフト PR を自動で更新します', 'The same draft PR will be updated automatically'),
        body: sentences(
          say(
            '検証と内部の判断に合格しました。',
            'The revision passed verification and the internal decision.',
          ),
          keptPull(),
          offered.includes('publish') &&
            say(
              `始まらないときは「${UPDATE_LABEL}」を選んでください。`,
              `If the update does not start, select “${UPDATE_LABEL}”.`,
            ),
        ),
      };
    case 'failed':
      return {
        title: say('ドラフト PR を更新できていません', 'The draft PR has not been updated'),
        body: sentences(
          problemText(t),
          say(
            '前に発行した PR は残っています。別の PR は作りません。まず GitHub で PR の状態を確かめてください。',
            'The previously issued PR is still there. Another PR will not be created. First, check the status of the PR on GitHub.',
          ),
          offered.includes('publish') &&
            say(
              `閉じたか下書きを解除しただけなら、開いた下書きに戻すと「${UPDATE_LABEL}」で再試行できます。`,
              `If it was only closed or marked as ready for review, make it an open draft again, and you can retry with “${UPDATE_LABEL}”.`,
            ),
        ),
      };
    case 'publishing':
      return {
        title: say('ドラフト PR を更新しています', 'Updating the draft PR'),
        body: sentences(
          say(`${versionRef(t)} を反映しています。`, `Publishing the ${versionRef(t)} to the PR.`),
          keptPull(),
        ),
      };
    case 'unconfirmed':
      return {
        title: say('PR を更新できたかを確認できません', 'Could not confirm whether the PR was updated'),
        body: sentences(
          say(
            `修正が届いている可能性があるため、別の PR は作らずに照合します。対象は${versionRef(t)} だけです。`,
            `The revision may already have reached GitHub, so this is verified without creating another PR. Only the ${versionRef(t)} are covered.`,
          ),
          keptPull(),
          offered.includes('reconcile') &&
            say(
              `PR の状態と、接続、権限を確認してから「${ACTION_LABELS.reconcile}」を選んでください。`,
              `Check the PR status, the connection, and permissions, then select “${ACTION_LABELS.reconcile}”.`,
            ),
        ),
        more: say(
          '照合では、反映済みなら確認だけを行い、前の版のまま開いた下書きなら同じ差分で更新します。',
          'If the revision is already in the PR, this only confirms that. If the PR is still an open draft of the previous version, it is updated with the same changes.',
        ),
      };
    default:
      return {
        title: say('修正した版で、同じドラフト PR を更新します', 'The revision will go to the same draft PR'),
        body: sentences(
          say(
            '検証と内部の判断に合格すると、自動で更新します。',
            'The PR is updated automatically once the revision passes verification and the internal decision.',
          ),
          keptPull(),
        ),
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
        title: say('差分の承認は GitHub の PR で行います', 'The changes are approved in the PR on GitHub'),
        body: sentences(
          offered.includes('approve') &&
            say(
              `「${ACTION_LABELS.approve}」は実装を始めるための承認で、差分の承認とは別です。`,
              `“${ACTION_LABELS.approve}” only allows implementation to start. It is separate from approving the changes.`,
            ),
          say(
            '検証と内部の判断に合格すると、ドラフト PR を自動で作成します。',
            'A draft PR is created automatically once the changes pass verification and the internal decision.',
          ),
        ),
      };
    case 'waiting':
      return {
        title: say('ドラフト PR を自動で作成します', 'A draft PR will be created automatically'),
        body: sentences(
          say(
            '検証と内部の判断に合格しました。この画面で差分を承認する必要はありません。',
            'The changes passed verification and the internal decision. You do not need to approve them on this screen.',
          ),
          offered.includes('publish') &&
            say(
              `始まらないときは「${ACTION_LABELS.publish}」を選んでください。`,
              `If this does not start, select “${ACTION_LABELS.publish}”.`,
            ),
        ),
      };
    case 'failed':
      return {
        title: say('ドラフト PR を作成できていません', 'The draft PR has not been created'),
        body: sentences(
          problemText(t),
          offered.includes('publish') &&
            say(
              `「${ACTION_LABELS.publish}」で再試行できます。`,
              `You can retry with “${ACTION_LABELS.publish}”.`,
            ),
        ),
      };
    case 'overtaken':
      return {
        title: say(
          '修正を反映する前に、前の版がマージされました',
          'The previous version was merged before the revision was published',
        ),
        body: sentences(
          say(
            `今回の修正版（${versionRef(t)}）はマージされた PR に含まれず、承認も納品もされていません。この依頼では、修正と公開を続けられません。`,
            `The ${versionRef(t)} in this revision are not in the merged PR, and they have not been approved or delivered. This task cannot continue with fixes or publishing.`,
          ),
          carryOn(),
        ),
        more: sentences(
          say(
            '新しい依頼では Issue を指定せず、残った変更を書きます。',
            'In the new task, describe the remaining changes without specifying an Issue.',
          ),
          offered.includes('download') &&
            say(
              `修正版は「${ACTION_LABELS.download}」で受け取れます。受付時のコミットからの差分で、マージ済みの内容も含むため、そのまま適用せずに足りない変更を確かめてください。`,
              `You can get the revision with “${ACTION_LABELS.download}”. It is a diff from the commit at the time the task was accepted, and it includes content that is already merged. Do not apply it as it is. Check which changes are missing.`,
            ),
        ),
      };
    case 'publishing':
      return {
        title: say('ドラフト PR を作成しています', 'Creating the draft PR'),
        body: say(
          `${versionRef(t)} を公開先と照合しています。終わると、PR を開けます。`,
          `Comparing the ${versionRef(t)} with the repository they are published to. You can open the PR once this finishes.`,
        ),
      };
    case 'unconfirmed':
      return unconfirmedNotice(view);
    case 'changed':
      return {
        title: say('PR が、発行した版と違います', 'The PR differs from the issued version'),
        body: sentences(
          say(
            'この PR がマージされても、この依頼の完了とは扱いません。発行した後の変更を GitHub で確かめてください。',
            'Even if this PR is merged, this task is not treated as complete. Check on GitHub what changed after the version was issued.',
          ),
          sync,
        ),
      };
    case 'closed':
      return {
        title: say('PR はマージされずに閉じられました', 'The PR was closed without being merged'),
        body: sentences(
          say(
            'この依頼は完了していません。続けるときは、GitHub で PR を開き直してください。やめるときは、PR の操作は要りません。',
            'This task is not complete. To continue, reopen the PR on GitHub. To stop here, you do not need to do anything to the PR.',
          ),
          sync,
        ),
      };
    case 'merged':
      return {
        title: say('対象の PR がマージされました', 'The PR was merged'),
        body: sentences(
          say(
            '発行した版のマージを確認しました。この依頼は完了です。',
            'It was confirmed that the issued version was merged. This task is complete.',
          ),
          trialWithdrawn(t) &&
            say(
              'この版の引き継ぎは停止中ですが、マージは取り消されません。直す必要があれば、マージ後の基準ブランチで新しい依頼にしてください。',
              'Sharing of this version is stopped, but that does not undo the merge. If something needs fixing, create a new task on the base branch as it is after the merge.',
            ),
        ),
      };
    default:
      return {
        title: say('PR の状態を確認してください', 'Check the status of the PR'),
        body: sentences(
          say(
            'この画面では判別できない状態です。GitHub で PR を開いて確かめてください。',
            'This screen cannot interpret this status. Open the PR on GitHub and check it.',
          ),
          sync,
        ),
      };
  }
}
