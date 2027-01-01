import { currentRisk, riskText } from '@sacty/domain/reviews/risk';
import type { Check } from '@sacty/contracts/job';
import { ControllerReport } from '@sacty/contracts/policy';
import type { DecisionRecord, Response } from '@sacty/contracts/policy';
import type { Candidate, Task } from '@sacty/contracts/task';
import { amendmentRevision, applyAmendments, short } from '@sacty/domain/policy';

/** The decision that the application confirmed as current, for the readers of a pull request. */
export interface Ruling {
  record: DecisionRecord;
  /** The number of problems that were adopted and later withdrawn. */
  withdrawals: number;
  /** The outcome of a comparison in one sentence. Never the input or a measured value. */
  comparison?: string;
}

const replacements: Readonly<Record<string, string>> = {
  '@': '＠',
  '#': '＃',
  '&': '＆',
  '<': '＜',
  '>': '＞',
  '`': 'ʼ',
  '[': '［',
  ']': '］',
  '!': '！',
  '|': '｜',
  '\r': ' ',
  '\n': ' ',
};

/** Separates a label from the text that follows it. */
const gap = '\u3000';

/** Keeps text from notifying a person, closing an issue or adding markup. */
export function plain(text: string): string {
  return (
    text
      .replace(/[@#&<>`[\]!|\r\n]/g, (character) => replacements[character] ?? ' ')
      // The address of an issue works like its number.
      .replace(/:\/\//g, '：//')
  );
}

/** GitHub does not interpret the content of a code span. It only must not end early. */
function code(text: string): string {
  return `\`${text.replace(/`/g, 'ʼ').replace(/[\r\n]/g, ' ')}\``;
}

export function orchestrated(task: Task): boolean {
  return (task.agent_names.decide ?? '') !== '';
}

function reviewLabel(task: Task): string {
  if (orchestrated(task)) return task.demo ? 'デモの総合判断' : 'AI の総合判断';
  return task.demo ? 'デモのレビュー' : 'AI レビュー';
}

/** Describes the change and its evidence. Private records are only counted or referred to. */
export function pullRequestBody(task: Task, candidate: Candidate, ruling: Ruling | undefined): string {
  const { input, amendments } = task;
  const parts: string[] = [];
  if (task.demo) {
    parts.push(
      '> 動作確認用の合成サンプルです。実装とレビューはデモ応答を使い、テストと差分検査は実際に実行しました。',
    );
  }
  // Both stay true after a revision and after the merge. People can add to the text of a
  // pull request, so no publisher edits it later, and it has to say which version it means.
  if (task.member)
    parts.push(
      '> この PR は複数リポジトリにまたがる変更の一部です。単体の検証だけではマージできません。Sacty の親依頼 ' +
        code(task.member.parent) +
        ' で、現在の組み合わせ検証と適用順を確認してから判断してください。',
    );
  if (task.pr_first === true) {
    parts.push(
      '> この PR は、人が差分を承認する前に作成しました。内容を確認し、承認する場合だけマージしてください。レビューの Approve やクローズは、納品の承認になりません。この依頼の修正以外でブランチの内容を変えると別の版になり、マージしても納品済みになりません。',
      `> **この説明は、最初のコミットの版（差分 ${code(candidate.digest.slice(0, 12))}）だけのものです。** 修正した版は同じ PR にコミットとして加わりますが、この説明は書き換えません。2 件目以降のコミットがある場合は、下の条件、検証、判断を今の版の根拠にしないでください。今の版は画面か CLI の ${code(`show ${task.id}`)} で確認できます。`,
    );
  }
  parts.push('## 変更内容', plain(input.title));
  if (input.issue) parts.push(`関連 Issue #${input.issue}`);
  parts.push('## 受け入れ条件');
  const revision = amendmentRevision(amendments);
  if (revision > 0) parts.push(`条件の訂正（r${revision}）を反映しています。`);
  const criteria = applyAmendments(amendments, task.brief?.criteria ?? input.criteria ?? []);
  parts.push(...list(criteria.map(plain)));
  parts.push('## 検証コマンド', ...checkLines(task.checks ?? [], task.id));
  const risk = currentRisk(task, candidate);
  if (risk) parts.push('## 影響と未確認範囲', ...riskText(risk).split('\n').map(plain));
  parts.push(`## ${reviewLabel(task)}`);
  if (ruling !== undefined) parts.push(...rulingLines(ruling, task.id));
  else {
    parts.push(
      ...list(input.lenses.map((lens) => `${lens} · ${plain(task.reviews?.[lens]?.opinion.summary ?? '')}`)),
    );
  }
  // The author wrote this before the verification, so it is not a result.
  if (candidate.summary !== '' && candidate.summary !== input.title) {
    parts.push(...details('実装担当のメモ（検証前）', [plain(candidate.summary)]));
  }
  const { digest, paths, added, deleted } = candidate;
  parts.push(
    `基準 ${code(task.base.slice(0, 12))} ・ 差分 ${code(digest.slice(0, 12))} ・ ${paths.length} ファイル（+${added} / −${deleted}）`,
  );
  return `${parts.join('\n\n')}\n`;
}

/** One block, so that no blank line separates the items. */
function list(lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [lines.map((line) => `- ${line}`).join('\n')];
}

function details(summary: string, content: readonly string[]): string[] {
  return [`<details><summary>${summary}</summary>`, ...content, '</details>'];
}

function checkLines(checks: readonly Check[], id: string): string[] {
  let shortened = false;
  const lines = checks.map(({ command, exit }) => {
    let name = command.join(' ');
    // A program inside an argument belongs in the log of the task.
    if (!short(name, 120)) {
      name = `${command[0] ?? ''} …`;
      shortened = true;
    }
    return `${code(name)} · 終了コード ${exit}`;
  });
  const parts = list(lines);
  if (shortened) parts.push(`省略した引数と実行結果は CLI の ${code(`logs ${id}`)} で確認できます。`);
  return parts;
}

function rulingLines({ record, withdrawals, comparison }: Ruling, id: string): string[] {
  const { judgment } = record;
  const parts: string[] = [];
  if ((judgment.reconsider ?? '') !== '') {
    parts.push(
      '> 操作の比較だけでは、以前の指摘の解消を確認できていません。この指摘を「追加修正なし」としてよいか、マージ前に依頼と照らして確認してください。',
    );
  }
  const decisions = code(`decisions ${id}`);
  // The reason of a withdrawal can quote private material.
  if (withdrawals > 0) {
    parts.push(
      `> 以前に直すと決めた問題を ${withdrawals} 件撤回しています。マージ前に CLI の ${decisions} で確認してください。`,
    );
  }
  if (comparison !== undefined) {
    parts.push(
      `操作の比較${gap}${plain(comparison)} この比較の対象は提案した入力に限ります。詳細は CLI の ${decisions} で確認できます。`,
    );
  }
  parts.push(plain(judgment.action), '基盤が実行を記録したコマンドは上の検証欄に記載しています。');

  const earlier = judgment.responses.filter((response) => lensOf(response) === ControllerReport.earlier);
  const kept = earlier.filter(({ use }) => use === 'keep').length;
  if (kept > 0) parts.push(`以前に直すと決めた問題のうち ${kept} 件は、この版で解消と判断しました。`);
  const others = judgment.responses.filter((response) => !earlier.includes(response));
  if (others.length > 0) {
    const lines = others.map((response) => responseLine(response, record));
    parts.push(...details(`観測に対する判断と理由（${others.length} 件）`, list(lines)));
  }
  return parts;
}

function lensOf({ ref }: Response): string {
  return ref.split('-', 1)[0] ?? '';
}

function responseLine(response: Response, { reports }: DecisionRecord): string {
  const lens = lensOf(response);
  const reason = plain(response.reason);
  // The measured values stay in the records of the task.
  if (lens === ControllerReport.comparison) return `操作の比較${gap}${reason}`;
  const signal = reports[lens]?.signals[response.ref];
  if (signal === undefined) return reason;
  return `${code(`${signal.file}:${signal.line}`)} ${plain(signal.fact)}${gap}${reason}`;
}
