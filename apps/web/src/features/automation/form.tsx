'use client';
import { useId, useState } from 'react';
import { CalendarDays, Search } from 'lucide-react';
import type { Preview, Registration, RuleView, Subscription } from '@sacty/contracts/automation';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { Api } from '@/lib/api';
import { say, text, type Text } from '@/lib/locale';
import { Field } from '../create/fields';
import { JiraFilters, NoJira } from './jira';
import { Admin, card, Check, columns, dateTime, Dismiss, Line, note, PickOne } from './shared';
import { subscription, type Kind, type Where } from './model';

export interface Recurring {
  request: string;
  title: string;
  mode: string;
}
interface Props {
  recurring?: Recurring;
  where: Where;
  api: Api;
  run: (fn: () => Promise<void>) => void;
  busy: boolean;
  onCancel?: () => void;
  notify: (message: Text | string) => void;
}
function ScheduleFields({ recurring }: { recurring?: Recurring }) {
  const [frequency, setFrequency] = useState('daily');
  const id = useId();
  return (
    <>
      {recurring ? (
        <>
          <input type="hidden" name="request" value={recurring.request} />
          <input type="hidden" name="title" value={recurring.title} />
          <input type="hidden" name="mode" value={recurring.mode} />
        </>
      ) : (
        <>
          <Line
            label={say('依頼のタイトル', 'Request title')}
            name="title"
            placeholder={say('依存ライブラリの変更を調査', 'Review dependency changes')}
          />
          <Field id={id} label={say('毎回の依頼内容', 'Recurring request')}>
            <Textarea id={id} name="request" rows={3} required />
          </Field>
          <PickOne label={say('作業の種類', 'Work type')} name="mode">
            <option value="research">{say('調査', 'Research')}</option>
            <option value="inspect">{say('点検', 'Inspection')}</option>
            <option value="plan">{say('変更の提案', 'Change proposal')}</option>
            <option value="ask">{say('相談', 'Question')}</option>
            <option value="epic">{say('企画', 'Epic')}</option>
          </PickOne>
        </>
      )}
      <div className={columns}>
        <PickOne label={say('繰り返し', 'Repeat')} name="frequency" value={frequency} onChange={setFrequency}>
          <option value="daily">{say('毎日', 'Daily')}</option>
          <option value="weekly">{say('毎週', 'Weekly')}</option>
          <option value="monthly">{say('毎月', 'Monthly')}</option>
        </PickOne>
        {frequency === 'weekly' && (
          <PickOne name="weekday" label={say('曜日', 'Weekday')}>
            {[1, 2, 3, 4, 5, 6, 7].map((day) => (
              <option key={day} value={day}>
                {new Intl.DateTimeFormat(say('ja', 'en'), { weekday: 'long', timeZone: 'UTC' }).format(
                  Date.UTC(2024, 0, day),
                )}
              </option>
            ))}
          </PickOne>
        )}
        {frequency === 'monthly' && (
          <PickOne
            name="day"
            label={say('日にち', 'Day of month')}
            hint={say('指定日がない月は月末に実行します。', 'Short months use the last day.')}
          >
            <option value="last">{say('月末', 'Last day')}</option>
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </PickOne>
        )}
        <Line label={say('開始時刻', 'Start time')} type="time" name="time" initial="09:00" />
        <Line
          label={say('タイムゾーン', 'Time zone')}
          name="zone"
          initial={Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'}
          placeholder="Asia/Tokyo"
        />
      </div>
      <p className={note}>
        {say(
          '実装の承認は行いません。前回の依頼が未完了の場合は見送ります。',
          'Never approves implementation. Skips a run if the previous request is unfinished.',
        )}
      </p>
    </>
  );
}
function GitHubFields() {
  const [kind, set] = useState('issue-label');
  return (
    <>
      <PickOne label={say('受付条件', 'Trigger')} name="event" value={kind} onChange={set}>
        <option value="issue-label">{say('Issue のラベル', 'Issue label')}</option>
        <option value="pr-label">{say('PR のラベル', 'PR label')}</option>
        <option value="review-request">{say('PR のレビュー担当', 'Requested reviewer')}</option>
      </PickOne>
      <Line
        name="match"
        key={kind}
        label={
          kind === 'review-request'
            ? say('レビュー担当のログイン名', 'Reviewer login')
            : say('ラベル名', 'Label')
        }
        placeholder={kind === 'review-request' ? 'review-bot' : say('例: sacty', 'e.g. sacty')}
      />
      {kind !== 'issue-label' && (
        <Check name="post">
          {say(
            'レビューで採用された指摘を PR に自動投稿する（COMMENT のみ）。',
            'Post selected findings automatically to the PR as a COMMENT only.',
          )}
        </Check>
      )}
    </>
  );
}
export function RulesForm({ api, where, run, busy, onCancel, notify, recurring }: Props) {
  const [kind, setKind] = useState<Kind>('schedule');
  const [admin, setAdmin] = useState('');
  const [checked, setDraft] = useState<{ spec: Subscription; info: Preview }>();
  const [past, setPast] = useState<string[]>([]);
  const draft =
    !recurring ||
    (checked?.spec.kind === 'schedule' &&
      checked.spec.project === where.project &&
      checked.spec.target === where.target &&
      checked.spec.request === recurring.request.trim() &&
      checked.spec.title === recurring.title.trim() &&
      checked.spec.mode === recurring.mode)
      ? checked
      : undefined;
  const external = kind !== 'schedule';
  const enabled = (kind !== 'jira' || !!where.sites.length) && (!recurring || !!recurring.request.trim());
  function reset() {
    setDraft(undefined);
    setPast([]);
  }
  function preview(data: FormData) {
    if (!enabled || busy) return;
    const spec = subscription(kind, { project: where.project, target: where.target }, data);
    run(async () => {
      const info = await api.post<Preview>(
        external ? '/api/admin/intake/preview' : '/api/intake/preview',
        spec,
        { admin },
      );
      setDraft({ spec, info });
      setPast([]);
    });
  }
  function save() {
    if (!draft) return;
    const body: Registration = { subscription: draft.spec, preview: draft.info.digest, past };
    run(async () => {
      const rule = await api.post<RuleView>(external ? '/api/admin/intake' : '/api/schedules', body, { admin });
      setAdmin('');
      reset();
      notify(
        rule.paused
          ? text(
              '同じ設定が休止中です。再開は一覧で選べます。',
              'This rule is paused. Resume it from the list.',
            )
          : text('受付の設定を確認しました。', 'Intake settings saved.'),
      );
    });
  }
  return (
    <section className={card}>
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <CalendarDays className="size-4 text-primary" />
        {recurring ? say('定期実行', 'Schedule') : say('受付条件を追加', 'Add a rule')}
      </h3>
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          preview(new FormData(ev.currentTarget));
        }}
        onChange={reset}
      >
        <fieldset className="min-w-0 space-y-4" disabled={busy}>
          {!recurring && (
            <PickOne
              label={say('開始方法', 'Start from')}
              value={kind}
              onChange={(v) => {
                setKind(v as Kind);
                setAdmin('');
              }}
            >
              <option value="schedule">{say('定期実行', 'Schedule')}</option>
              <option value="github">GitHub</option>
              <option value="jira">{say('Jira 検索', 'Jira search')}</option>
            </PickOne>
          )}
          {kind === 'schedule' ? (
            <ScheduleFields recurring={recurring} />
          ) : kind === 'github' ? (
            <GitHubFields />
          ) : enabled ? (
            <JiraFilters sites={where.sites} />
          ) : (
            <NoJira />
          )}
          {external && enabled && (
            <>
              <Line
                name="actors"
                label={
                  kind === 'jira'
                    ? say('信頼する報告者の ID', 'Trusted reporter IDs')
                    : say('信頼する付与者のログイン名', 'Trusted trigger logins')
                }
                hint={
                  kind === 'jira'
                    ? say(
                        'Cloud は accountId、Data Center はユーザーキー。複数はカンマで区切ります。',
                        'Cloud uses accountId. Data Center uses a user key. Separate multiple IDs with commas.',
                      )
                    : say(
                        'ラベルを付ける人またはレビューを依頼する人。複数はカンマで区切ります。',
                        'Who may label an item or request a review. Separate logins with commas.',
                      )
                }
              />
              <Admin value={admin} onChange={setAdmin} />
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={!enabled} type="submit" variant="outline">
              <Search />
              {say('プレビュー', 'Preview')}
            </Button>
            <Dismiss onCancel={onCancel} />
          </div>
        </fieldset>
      </form>
      {draft && (
        <div className="space-y-3 border-t pt-4" aria-live="polite">
          {draft.spec.kind === 'schedule' ? (
            <>
              {recurring && (
                <p className={note}>
                  {say(
                    '予定を休止・再開するには「自動受付の管理」を開きます。',
                    'Open Manage intake to pause or resume this schedule.',
                  )}
                </p>
              )}
              <h4 className="font-medium">
                {say('次の3回', 'Next three runs')} · {draft.spec.calendar.zone}
              </h4>
              <ol className="space-y-1 tabular-nums">
                {draft.info.upcoming.map((t) => (
                  <li key={t}>
                    {dateTime(t, draft.spec.kind === 'schedule' ? draft.spec.calendar.zone : undefined)}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <h4 className="font-medium">
                {say('現在の該当件数', 'Current matches')} · {draft.info.matches.length}
              </h4>
              <p className={note}>
                {say(
                  '初回は選択したものだけ取り込みます。以後は新しく条件を満たした依頼が対象です。',
                  'Only checked items are imported from this list. New matches are processed after activation.',
                )}
              </p>
              <div className="max-h-72 space-y-3 overflow-y-auto">
                {draft.info.matches.map((m) => (
                  <div key={m.fingerprint} className="space-y-1">
                    <Check
                      disabled={busy || !m.eligible}
                      checked={past.includes(m.fingerprint)}
                      onChange={(add) =>
                        setPast((prev) =>
                          add ? [...prev, m.fingerprint] : prev.filter((k) => k !== m.fingerprint),
                        )
                      }
                    >
                      {m.key} · {m.title}
                    </Check>
                    <p className="ml-5 text-xs wrap-anywhere text-muted-foreground">
                      {m.actor || '—'} · {dateTime(m.at)}{' '}
                      {m.reason && say(m.reason, 'Not eligible under this rule.')}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}
          <Button type="button" disabled={busy} onClick={save}>
            {recurring ? say('予定を保存', 'Save schedule') : say('この条件で有効化', 'Activate this rule')}
            {external ? ' · ' + say('過去分 ' + past.length + ' 件', past.length + ' existing') : ''}
          </Button>
        </div>
      )}
    </section>
  );
}
