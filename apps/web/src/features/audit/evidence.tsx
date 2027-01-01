'use client';

import type { AuditView } from '@sacty/contracts/audit';
import { say } from '@/lib/locale';
import { Button } from '@/components/ui/button';
import type { TaskDetailProps } from '../detail';
import { StudyForm, useRecords } from '../resources/records';
import { note } from '../automation/shared';
import { traces, studyNote } from './model';

export function Evidence({
  audit,
  api,
  detail,
  catalog,
  refresh,
  notify,
  select,
}: TaskDetailProps & { audit: AuditView }) {
  const records = useRecords(api, audit.task);
  const items = traces(audit);
  const journal = records.record;
  const entry = journal?.entries[0];
  if (!items.length) return null;
  return (
    <section className="space-y-2">
      <h4 className="font-medium">{say('当時の記録', 'Original records')}</h4>
      <div className="flex flex-wrap gap-2">
        {items.map((item) => {
          const target = detail.task.bundle?.members.find((member) => member.id === item.task)?.target;
          return (
            <Button
              key={item.task + item.ref}
              className="h-auto max-w-full whitespace-normal break-all"
              size="sm"
              variant="outline"
              disabled={records.busy}
              onClick={() => void records.open(item.task, item.ref!)}
            >
              {target ? target + ' · ' : ''}
              {item.ref}
              {item.prior_check && say(' · 前回の納品までに実施', ' · Checked before previous delivery')}
            </Button>
          );
        })}
      </div>
      {records.error && (
        <p role="alert" className="text-destructive">
          {records.error}
        </p>
      )}
      {journal && entry && (
        <div className="space-y-3 rounded-lg border bg-background p-3" key={journal.id + entry.ref}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>{entry.ref}</strong>
            <Button size="sm" variant="ghost" onClick={records.back}>
              {say('記録を閉じる', 'Close record')}
            </Button>
          </div>
          <p className={note}>
            {entry.digest?.slice(0, 12)} {entry.excerpt ? say('抜粋', 'Excerpt') : ''}
          </p>
          <p className="max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.text}</p>
          {journal.study_trial && (
            <StudyForm
              api={api}
              records={records}
              recipients={catalog.recipients}
              notify={notify}
              refresh={refresh}
              select={select}
              journal={journal}
              entry={entry}
              initialNote={studyNote(audit)}
            />
          )}
        </div>
      )}
    </section>
  );
}
