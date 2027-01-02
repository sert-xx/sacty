'use client';
import { ticketLink, type TicketSite } from '@sacty/contracts/services';
import { BundleForm } from '../bundles/create';
import type { ProjectPreview } from '@/lib/types';
import { useId, useState } from 'react';
import type { Inbox, TicketChoice, TicketRequest, TicketResult } from '@sacty/contracts/automation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { say } from '@/lib/locale';
import type { Api } from '@/lib/api';
import { Field } from '../create/fields';
import { Check, Dismiss, Line, PickOne, card, note } from './shared';
import type { Where } from './model';
import { formValue } from './model';

export function Connection({ sites, choose = false }: { sites: Inbox['sites']; choose?: boolean }) {
  const [value, set] = useState(choose ? '' : (sites[0]?.name ?? ''));
  const current = sites.find((s) => s.name === value) ?? (choose ? undefined : sites[0]);
  return (
    <>
      <PickOne
        label={say('Jira 接続', 'Jira connection')}
        name="site"
        required
        value={current?.name ?? ''}
        onChange={set}
      >
        {choose && (
          <option value="" disabled>
            {say('接続を選んでください', 'Choose a connection')}
          </option>
        )}
        {sites.map((s) => (
          <option value={s.name} key={s.name}>
            {s.name}
          </option>
        ))}
      </PickOne>
      {current?.report && (
        <Check key={current.name} name="report">
          {say(
            '完了時に同じチケットへ結果とリンクをコメントする。チケットの閲覧者に公開されます。',
            'Comment on the same ticket with the result and link on completion. The comment is visible to ticket readers.',
          )}
        </Check>
      )}
    </>
  );
}
export function NoJira() {
  return (
    <p className={note}>
      {say(
        'このプロジェクトで使える Jira 接続はありません。運用設定の jira に接続名と利用プロジェクトを登録してください。',
        'No Jira connection is available for this project. Configure the site and project under jira in deployment settings.',
      )}
    </p>
  );
}
interface Props {
  api: Api;
  where: Where;
  busy: boolean;
  run: (fn: () => Promise<void>) => void;
  select: (id: string) => void;
  onCancel?: () => void;
  choices: Inbox['choices'];
}
export function JiraForm({
  where,
  api,
  run,
  select,
  busy,
  onCancel,
  services,
  initialUrl,
}: Props & { services?: TicketSite[]; initialUrl?: string }) {
  const [ticket, setTicket] = useState(initialUrl ?? '');
  const link = ticketLink(ticket.trim(), services ?? [], where.project);
  const isUrl = ticket.includes('/');
  const available = link ? where.sites.filter((s) => link.names.includes(s.name)) : where.sites;
  const invalid = isUrl && (!link || !available.length);
  const id = useId();
  const { sites, project, target } = where;
  return (
    <form
      className={card}
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        const data = new FormData(e.currentTarget);
        if (!available.some((s) => s.name === formValue(data, 'site'))) return;
        const input: TicketRequest = {
          site: formValue(data, 'site'),
          project,
          target,
          ticket: link?.id ?? formValue(data, 'ticket'),
          report: data.has('report') || undefined,
        };
        run(async () => {
          const result = await api.post<TicketResult>('/api/jira', input);
          if ('task' in result) select(result.task.id);
        });
      }}
    >
      <h3 className="text-base font-semibold">{say('チケットから依頼を作成', 'Start from a ticket')}</h3>
      <p className={note}>
        {say(
          'まず内容を読み、変更が必要なら提案まで進めます。受付済みのチケットは元の依頼を開きます。',
          'Start with a proposal for changes. Previously imported tickets open the original request.',
        )}
      </p>
      {sites.length ? (
        <fieldset className="min-w-0 space-y-4" disabled={busy}>
          <Field id={id} label={say('キーまたはチケットの URL', 'Ticket key or URL')}>
            <Input
              id={id}
              name="ticket"
              value={ticket}
              onChange={(e) => setTicket(e.target.value)}
              required
              placeholder="SHOP-123"
            />
          </Field>
          {invalid ? (
            <p role="alert">
              {say(
                'この URL は登録済みの Jira チケットに一致しません。',
                'This URL does not match a configured Jira ticket.',
              )}
            </p>
          ) : (
            <Connection
              key={JSON.stringify(link?.names ?? [])}
              sites={available}
              choose={isUrl && available.length > 1}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={invalid}>
              {say('チケットから取り込む', 'Import from a ticket')}
            </Button>
            <Dismiss onCancel={onCancel} />
          </div>
        </fieldset>
      ) : (
        <NoJira />
      )}
    </form>
  );
}

export function ChooseTarget({
  choices,
  select,
  api,
  run,
  busy,
  where: { project },
  preview,
}: Props & { preview?: ProjectPreview }) {
  const [multiple, setMultiple] = useState('');
  const pending = choices.filter((c) => c.project === project);
  if (!pending.length) return null;
  const choose = (ticket: TicketChoice & { site: string }, target: string) => {
    const input: TicketRequest = {
      project,
      site: ticket.site,
      ticket: ticket.key,
      receipt: ticket.receipt,
      target,
    };
    run(async () => {
      const result = await api.post<TicketResult>('/api/jira', input);
      if ('task' in result) select(result.task.id);
    });
  };
  return (
    <section className={card} aria-live="polite">
      <h3 className="font-semibold">{say('変更するリポジトリを選択', 'Choose a repository to change')}</h3>
      {pending.map((choice) => (
        <div className="space-y-2" key={choice.receipt}>
          <div className="wrap-anywhere">
            <a
              href={choice.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-primary underline"
            >
              {choice.key}
            </a>{' '}
            · {choice.title}
          </div>
          <div className="flex flex-wrap gap-2">
            {choice.targets.map((target) => (
              <Button
                key={target}
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => choose(choice, target)}
              >
                {target}
              </Button>
            ))}
            {preview && (
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => setMultiple(choice.receipt)}
              >
                {say('複数リポジトリ', 'Multiple repositories')}
              </Button>
            )}
          </div>
          {multiple === choice.receipt && preview && (
            <BundleForm
              api={api}
              project={project}
              ticket={choice}
              preview={preview}
              select={select}
              onCancel={() => setMultiple('')}
            />
          )}
        </div>
      ))}
    </section>
  );
}
export function JiraFilters({ sites }: Pick<Where, 'sites'>) {
  return (
    <>
      <Connection sites={sites} />
      <Line label={say('Jira プロジェクトキー', 'Jira project key')} name="space" placeholder="SHOP" />
      <Line label={say('ラベル（任意）', 'Label (optional)')} name="label" required={false} />
      <Line
        label={say('追加の JQL 条件（任意）', 'Extra JQL condition (optional)')}
        name="query"
        required={false}
        placeholder={say('例: status = Open', 'e.g. status = Open')}
        hint={say(
          '指定したプロジェクト内で絞り込みます。並び順は自動です。',
          'Filters inside this project. Ordering is automatic.',
        )}
      />
    </>
  );
}
