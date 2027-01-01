import type { Detail } from '@sacty/contracts/task';
export function sourceLines({ task, source_edit: edit }: Detail) {
  const { origin, jira_report: report } = task;
  const ticket = origin?.ticket;
  return [
    ...(origin?.rule ? ['受付設定 ' + origin.rule] : []),
    ...(origin?.slot !== undefined ? ['定期実行 ' + new Date(origin.slot).toISOString()] : []),
    ...(ticket
      ? [
          'Jira ' + ticket.key + ' ' + ticket.url + ' 報告者 ' + ticket.author,
          '結果通知 ' + (ticket.report ? (report?.status ?? '完了待ち') : 'なし'),
        ]
      : []),
    ...(origin?.shortened
      ? ['チケットは一部省略、または本文に集約しています。元の依頼で条件を確認してください']
      : []),
    ...(edit ? ['依頼元が更新されました。受付時の条件は保持しています', edit.title, edit.request] : []),
    ...(report?.problem ? [report.problem] : []),
    ...(report && report.status !== 'sent'
      ? ['照合・通知のみ: jira-report ' + task.id + ' -rev ' + task.revision]
      : []),
    ...(task.state === 'canceled' && task.input.issue
      ? ['再依頼: issue-retry ' + task.id + ' -rev ' + task.revision]
      : []),
  ];
}
