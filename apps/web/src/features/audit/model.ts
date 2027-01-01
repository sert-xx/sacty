import type { Advice, AuditView, Concern, Gap, Trace } from '@sacty/contracts/audit';
import type { Task } from '@/lib/types';
import { read, say, text, type Text } from '@/lib/locale';
import type { FollowUp } from '../create/unfinished';

const label: Record<Concern | Gap, Text> = {
  changed: text(
    '承認・公開した版と納品版が一致していません',
    'The delivered version differs from the approved or published one',
  ),
  unchecked: text(
    '納品版での検証成功を確認できません',
    'No matching successful check for the delivered version',
  ),
  unanswered: text(
    '採用した指摘が最終判断でどう扱われたか不明です',
    'A finding has no confirmed resolution in the final decision',
  ),
  repeated_return: text('同じ差分が繰り返し差し戻されました', 'The same patch was sent back repeatedly'),
  repeated_failure: text('同じ検証エラーが繰り返されました', 'The same check failure recurred'),
  partial_delivery: text('一括依頼の一部だけが適用されました', 'Only part of the bundle was applied'),
  combination: text('対象間の組み合わせ検証に未達があります', 'A check across repositories was not satisfied'),
  incident: text('納品後に問題の報告がありました', 'A problem was reported after delivery'),
  missing_evidence: text('当時の原典を照合できません', 'Could not confirm an original record'),
  partial_feed: text(
    'PR上のやり取りに未取得の範囲があります',
    'Parts of the pull request discussion are unavailable',
  ),
  untracked: text(
    '修正の経緯または総合判断を追跡できません',
    'The history of fixes or the final decision is incomplete',
  ),
  superseded: text('点検前に次の作業が始まりました', 'Further work began before this check'),
  no_merge_record: text('マージ結果を確認できません', 'No confirmed merge result'),
};
const status: Record<Advice['state'], Text> = {
  waiting: text('分析待ち', 'Waiting for analysis'),
  running: text('分析中', 'Analyzing'),
  cleanup: text('分析環境が残っています', 'An analysis environment still needs cleanup'),
  releasing: text('分析環境を回収中', 'Cleaning up analysis environment'),
  received: text('AIによる原因候補と改善案', 'Possible cause and suggested action from AI'),
  unavailable: text(
    '現在の権限・設定や対象版を確認できず分析していません',
    'Analysis is unavailable with the current permissions, settings or version',
  ),
  failed: text('分析結果を取得できませんでした', 'No usable analysis was returned'),
};
export function description(key: Concern | Gap) {
  return read(label[key]);
}
export function analysisLabel(key: Advice['state']) {
  return read(status[key]);
}
export function pending(a: AuditView) {
  return (
    !a.scan || a.advice?.state === 'releasing' || a.advice?.state === 'running' || a.advice?.state === 'waiting'
  );
}
export function headline(a: AuditView) {
  const { scan, advice, reports = [] } = a;
  if (!scan) return say('点検待ち', 'Waiting for checks');
  if (reports.length) return say(`利用者からの報告 ${reports.length}件`, `User reports · ${reports.length}`);
  if (scan.findings.length)
    return advice && pending(a)
      ? analysisLabel(advice.state)
      : say(`気になる点 ${scan.findings.length}件`, `Findings · ${scan.findings.length}`);
  if (scan.gaps.length) return say('確認できない項目あり', 'Some records unavailable');
  return say('記録に異常の兆候なし', 'No warning signs in the records');
}
export function traces(a: AuditView) {
  const entries = new Map<string, Trace>();
  for (const item of [...(a.reports ?? []), ...(a.scan?.findings ?? []), ...(a.scan?.evidence ?? [])]) {
    if (item.ref) entries.set(item.task + '/' + item.ref, item);
  }
  return [...entries.values()];
}
export function studyNote(a: AuditView): string {
  const note = a.reports?.at(-1)?.note ?? a.assessments?.at(-1)?.reason ?? '';
  return Array.from(note.replace(/\s+/gu, ' ').trim()).slice(0, 480).join('');
}
export function followUp(task: Task, a: AuditView): FollowUp {
  const report = a.reports?.at(-1);
  const source = a.task + '@' + a.delivery.revision;
  const title = say('納品後の確認', 'Follow-up') + ' · ' + task.input.title;
  const request = [
    say('元の依頼と納品版', 'Original task and delivery') + ' ' + source,
    ...(a.scan?.findings ?? []).map((f) => description(f.code) + (f.ref ? ' · ' + f.task + ' ' + f.ref : '')),
    report &&
      say('直近の報告', 'Latest report') +
        (report.ref ? ' · ' + report.task + ' ' + report.ref : '') +
        '\n' +
        report.note,
    a.advice?.improvement && say('未確認の改善案', 'Unconfirmed suggestion') + '\n' + a.advice.improvement,
    a.assessments?.at(-1)?.reason,
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    source: source + '/' + a.revision,
    project: task.input.project,
    target: task.bundle ? undefined : task.input.target,
    title: Array.from(title).slice(0, 100).join(''),
    request,
  };
}
