import { useState } from 'react';
import { browserLinks, ticketLink, type ServiceGrant } from '@sacty/contracts/services';
import type { Catalog, NewTaskInput } from '@/lib/types';
import { say } from '@/lib/locale';
import { Button } from '@/components/ui/button';
import type { Plan } from './draft';

export type LinkKind = 'review' | 'ticket';
export interface Suggestion {
  kind: LinkKind;
  url: string;
}
export function suggestions(body: string, catalog: Catalog, project: string) {
  const result: Suggestion[] = [];
  for (const url of browserLinks(body)) {
    if (/^https:\/\/[\w.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\/?(?:[?#].*)?$/i.test(url)) {
      result.push({ kind: 'review', url: url.split(/[?#]/)[0].replace(/\/$/, '') });
    }
  }
  for (const raw of new Set(browserLinks(body))) {
    const item = ticketLink(raw, catalog.ticket_sites ?? [], project);
    if (item) result.push({ kind: 'ticket', url: item.url });
  }
  return result;
}

export function LinkHints({ links, choose }: { links: Suggestion[]; choose: (value: Suggestion) => void }) {
  if (!links.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-muted/60 px-3 py-2 text-sm">
      <span>{say('リンクを見つけました。', 'Link detected.')}</span>
      {Array.from(new Set(links.map((l) => l.kind))).map((kind) => {
        const matches = links.filter((link) => link.kind === kind);
        return (
          <Button
            key={kind}
            type="button"
            variant="link"
            className="h-auto px-0"
            onClick={() => choose({ kind, url: matches.length === 1 ? matches[0].url : '' })}
          >
            {kind === 'review'
              ? say('PR レビューにする', 'Review a PR')
              : say('チケットから取り込む', 'Import from a ticket')}
          </Button>
        );
      })}
    </div>
  );
}

export function useServiceSelection(catalog: Catalog, plan: Plan, enabled: boolean, hasBody: boolean) {
  const [approved, setApproved] = useState<string[]>([]);
  const sites = (catalog.services ?? []).filter((c) => c.project === plan.project);
  const available =
    enabled &&
    catalog.orchestrator &&
    ['ask', 'plan', 'research', 'epic', 'research-epic', 'page'].includes(plan.mode);
  const writable = available && hasBody && plan.mode === 'ask';
  const active = writable ? approved.filter((binding) => sites.some((site) => site.binding === binding)) : [];
  if (active.length !== approved.length) setApproved(active);
  const grants: ServiceGrant[] =
    available && hasBody
      ? sites.map(({ name, binding }) => ({ name, binding, write: active.includes(binding) }))
      : [];
  const authorize = (input: NewTaskInput) => (grants.length ? { ...input, services: grants } : input);
  const summary = grants.map(
    (s) => s.name + ' · ' + (s.write ? say('更新可', 'Writes allowed') : say('参照のみ', 'Read only')),
  );
  const fields = sites.length ? (
    <fieldset className="min-w-0 rounded-lg border p-4 text-sm">
      <legend className="px-1 font-semibold">
        {say('外部サービスの更新を許可する', 'Allow external service updates')}
      </legend>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {writable
          ? say(
              'URL がなくても検索できます。更新を指示したサービスだけ選んでください。許可は今回の依頼のみです。',
              'You can search without a URL. Select only services you want to change for this request.',
            )
          : available && !hasBody
            ? say(
                '依頼文に対象と作業内容を入力してください。URL は不要です。',
                'Describe the target and the task in the request. No URL is needed.',
              )
            : available
              ? say('この種類の依頼では、参照のみできます。', 'This kind of task only allows reading.')
              : say(
                  '手入力の依頼で「依頼文から自動で選ぶ」を選ぶと、更新を許可できます。',
                  'To allow updates, write a request and choose automatic task selection.',
                )}
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {sites.map((c) => (
          <label key={c.binding} className="flex min-w-0 items-start gap-2 wrap-anywhere">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-primary"
              disabled={!writable}
              checked={active.includes(c.binding)}
              onChange={(e) =>
                setApproved(
                  e.target.checked ? [...active, c.binding] : active.filter((entry) => entry !== c.binding),
                )
              }
            />
            <span>
              {c.name}
              <span className="block text-xs text-muted-foreground">{c.url}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        {say(
          '未選択の接続は GET のみ。選択した接続の全体に、作成・変更・削除を許可します。',
          'Unchecked connections allow only GET. Checking a connection permits creation, edits and deletion across that service.',
        )}
      </p>
    </fieldset>
  ) : null;
  return { authorize, summary, fields };
}
