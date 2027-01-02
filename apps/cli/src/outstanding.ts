import type { Concern, OutstandingTask } from '@sacty/application/outstanding';
import { inspectOutstanding, type OutstandingReport } from '@sacty/bootstrap/start';
import { headBranch } from '@sacty/integrations/github/publish';

import { formatJson, type OutputContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { row, terminalText } from './extra/output.js';
import type { SettingsPlace } from './settings.js';
import { brief, localTime } from './show/labels.js';

/** For each concern. The number always tells how many there are, and the JSON has all of them. */
const maxShown = 50;

interface Section {
  concern: Concern;
  heading: string;
  /** What a person compares, and with which command. One line each. */
  advice: readonly string[];
  traces: (task: OutstandingTask) => string[];
}

const branchTraces = (task: OutstandingTask): string[] => [task.github ?? '-', branchOf(task)];

/** The most urgent ones first. */
const sections: readonly Section[] = [
  {
    concern: 'pull',
    heading: 'PR を作れたか分からない',
    advice: [
      'GitHub で次のブランチとドラフト PR の有無を見てから、reconcile ID -rev N で照合します。PR がなければ作り、修正中なら同じ PR を更新することがあるので、切り戻す前に済ませます',
      '照合が終わるまで、PR のマージ、クローズ、下書きの解除、ブランチの変更をしません。照合の後に approved（PR 方式では ready）へ戻っても、PR が残っていることがあります',
    ],
    traces: branchTraces,
  },
  {
    concern: 'page',
    heading: 'ページに反映できたか分からない',
    advice: [
      '再送せず、公開先で資料版を探します。あれば page-reconcile、どこにもないと確かめたら page-release を使います。指定は show ID に出ます',
    ],
    traces: ({ page }) => (page === undefined ? [] : [page.target, `資料版 ${page.edition}`]),
  },
  {
    concern: 'review',
    heading: 'レビュー投稿の結果が不明',
    advice: ['review-reconcile ID -rev N で既存の投稿を照合します。再投稿はしません'],
    traces: () => [],
  },
  {
    concern: 'append',
    heading: 'PR への追記の結果が不明',
    advice: [
      'GitHub の先端を確認し、確認済みのままの版だけを repair-append ID -rev N -digest 確認済みの値 で照合します。未反映が確定した後は再実行すると追記するため止めます',
    ],
    traces: () => [],
  },
  {
    concern: 'operation',
    heading: '外部更新の結果が不明',
    advice: [
      'blocked は operation-decision ID で action に reconcile と現在の revision を渡し、queued はそのままにします。ほかの依頼や通知を確認後、work -drain で再送せずに照合します',
    ],
    traces: () => [],
  },
  {
    concern: 'service',
    heading: '依頼で許可したサービスへの反映が不明',
    advice: [
      '依頼詳細の「外部サービス」で実行記録と反映先の履歴を照合してください。取り消した依頼も自動再送しません',
    ],
    traces: () => [],
  },
  {
    concern: 'notification',
    heading: 'Jira 通知の結果が不明',
    advice: ['sending または unknown の版だけを jira-report ID -rev N で照合します。-missing は付けません'],
    traces: () => [],
  },
  {
    concern: 'notify',
    heading: 'Jira 通知の送信待ち',
    advice: [
      '受付を休止しても work や serve、poll で送信することがあります。元の依頼とチケットを確認し、通知の扱いを決めます',
    ],
    traces: () => [],
  },
  {
    concern: 'damaged',
    heading: '保存内容を読めない',
    advice: [
      'PR、ページ、コンテナが残っているか、この記録からは分かりません。次の名前のブランチと、公開先、実行先を人が確かめます',
    ],
    traces: ({ id }) => [headBranch({ id, issue: 0 }).replace('issue-0', 'issue-*')],
  },
  {
    concern: 'environment',
    heading: '処理中か、片付けが終わっていない',
    advice: [
      'work -drain は自動受付、PR の投稿、外部更新、Jira 通知も進め得ます。先に受付を休止し、送信待ちの扱いを決めます。running と queued で続けないものは先に pause ID、blocked は先に cleanup ID を使います。止めていない依頼では AI も呼びます',
      'cleaning と stopping には pause を使えません。「片付けた後は queued」の依頼は、片付けに続けて次の工程で AI を呼ぶことがあります。続けないなら、work -drain の間に別のターミナルで show ID を見て、queued か running に変わったら pause ID で止めます',
    ],
    traces: ({ after, backend = '-', containers = [] }) => [
      `実行先 ${backend}`,
      ...containers,
      ...(after === undefined ? [] : [`片付けた後は ${after}`]),
    ],
  },
  {
    concern: 'queued',
    heading: '実行待ち',
    advice: [
      'up、serve、work のいずれかを起動すると AI や外部更新が進みます。続けない通常の依頼は先に pause ID か cancel ID、一括依頼は親の cancel、外部作業は operation-decision で止めます',
    ],
    traces: () => [],
  },
  {
    concern: 'earlier',
    heading: 'PR の作成を始めたが、確定せずに終わった',
    advice: [
      'ブランチや PR が残っていることがあります。公開し直さずに、最後の公開か照合から 10 分以上あけて、閉じた PR も含めて GitHub で確かめます',
      'PR 方式で修正を依頼した後も、ここに出ます。前に発行した PR は残っているので、別の PR は作らず、版を show ID で確かめます',
      '確かめた後も、この一覧には残ります。PR をどう扱ったかは人が控えます',
    ],
    traces: branchTraces,
  },
  {
    concern: 'unchecked',
    heading: '反映が不明なまま照合を終えた',
    advice: [
      'レビューや追記は GitHub、外部更新は接続先で最後の状態を確認し、結果を控えます。新たに送信しません',
    ],
    traces: () => [],
  },
  {
    concern: 'waiting',
    heading: '人の判断待ち',
    advice: [
      'ほかでやり直す依頼は cancel ID、一括依頼は親の cancel、外部作業は operation-decision で取り消します。後で続ける依頼は残します',
      'ready で PR 方式の依頼は、up、serve、work のいずれかを起動するとドラフト PR を自動で作成します。方式は show ID で確かめ、作成しないものは起動する前に cancel ID で止めます',
    ],
    traces: () => [],
  },
];

const unseen = [
  '設定、規約、知識を変える提案の PR と、直接の書き込み。登録した Git の、sacty-v2/ で始まるブランチと feat/issue-*-context-* を GitHub で見ます',
  '実行先に残った作業用のコンテナ。記録になくても残ることがあるので、実行先で sacty-v2- で始まる名前を探します',
  'PR を作るコンテナ。手元の Docker では sacty-v2- の名前が付かないので、docker ps -a --filter volume=/auth で探します。見つからなくても、PR がないとは言えません',
  'ほかの保存先にある依頼',
];
const unseenShared =
  '順番を待っている serve と、この DB を使うほかの CLI。すべてのホストで止まっていることを確かめます';

/**
 * Lists what a person has to settle before the work goes on in another program.
 * It fails while there is any, and also for a journal without a task, which is
 * more often the wrong place than a finished one. A success does not cover what
 * only GitHub can tell. The last line says so, since the record of it never goes away.
 */
export async function checkOutstanding(
  { env, paths }: SettingsPlace,
  { json, signal, write }: OutputContext,
): Promise<void> {
  const report = await inspectOutstanding(paths, signal, env);
  write(json ? formatJson(report) : terminalText(`${outstandingLines(report).join('\n')}\n`));
  if (report.activeRules?.length) {
    throw invalid('自動受付か定期予定が有効です。inbox で確認し、休止後にもう一度実行してください');
  }
  if (report.total === 0) {
    throw invalid(
      'この保存先には依頼が 1 件もないため、終わっていないものがないとは言えません。serve を動かしたときと同じ保存先か確かめてください',
    );
  }
  if (report.unsettled > 0) {
    throw invalid(
      `先に片付ける依頼が ${report.unsettled} 件あります。表示した方法で確かめ、もう一度実行してください`,
    );
  }
}

export function outstandingLines(report: OutstandingReport): string[] {
  const { place, shared, states, tasks, total, unsettled, unverified, updated } = report;
  const damaged = tasks.filter(({ concerns }) => concerns.includes('damaged')).length;
  const counts = Object.entries(states).map(([state, count]) => `${state} ${count}`);
  if (damaged > 0) counts.push(`読めない ${damaged}`);
  const lines = [
    row('確認した保存先', place),
    row('依頼', `${total} 件`, ...(updated === undefined ? [] : [`最後の更新 ${dateOf(updated)}`])),
  ];
  if (counts.length > 0) lines.push(row('内訳', counts.join(' / ')));
  if (report.activeRules?.length) {
    lines.push(
      '',
      row('有効な自動受付・定期予定', report.activeRules.length + ' 件'),
      '  intake-action ID -rev N -action pause で休止します。既存の依頼と通知は別に確認します',
    );
    for (const rule of report.activeRules) lines.push('  ' + row(rule.id, 'r' + rule.revision, rule.kind));
  }
  for (const section of sections) lines.push(...sectionLines(section, tasks));
  if (total > 0 && !report.activeRules?.length && unsettled === 0 && unverified === 0) {
    lines.push(
      '',
      `全 ${total} 件の記録に、結果の分からない公開、処理中、実行待ち、読めないものはありません。次のものは人が確かめます。`,
    );
  }
  const others = shared ? [unseenShared, ...unseen] : unseen;
  lines.push('', 'この確認では分からないもの', ...others.map((text) => `  - ${text}`));
  // At the very end, because the command succeeds if nothing else is open.
  if (unverified > 0) {
    lines.push(
      '',
      `GitHub か外部の接続先での確認が必要な依頼が ${unverified} 件あります。反映の有無は記録から分かりません。確かめるまで、片付いたとは扱わないでください。`,
    );
  }
  return lines;
}

function sectionLines(section: Section, tasks: readonly OutstandingTask[]): string[] {
  const { advice, concern, heading, traces } = section;
  const own = tasks.filter(({ concerns }) => concerns.includes(concern));
  if (own.length === 0) return [];
  const lines = ['', row(heading, `${own.length} 件`), ...advice.map((text) => `  ${text}`)];
  for (const task of own.slice(0, maxShown)) {
    const { id, project, revision, state, title } = task;
    const subject = title === undefined ? [] : [project ?? '-', brief(title)];
    lines.push(`  ${row(id, `r${revision}`, state, ...traces(task), ...subject)}`);
  }
  if (own.length > maxShown) {
    lines.push(`  ほか ${own.length - maxShown} 件。-json check -outstanding で全件を表示します`);
  }
  return lines;
}

function branchOf({ id, issue = 0 }: OutstandingTask): string {
  return headBranch({ id, issue });
}

/** With the year, because an old date is the sign of a journal that nobody uses any more. */
function dateOf(at: number): string {
  return `${new Date(at).getFullYear()}/${localTime(at)}`;
}
