import { useState } from 'react';
import {
  browserLinks,
  linkedDocuments,
  type ServiceChoice,
  type ServiceGrant,
} from '@sacty/contracts/services';
import type { Catalog, NewTaskInput } from '@/lib/types';
import { say } from '@/lib/locale';
import { Button } from '@/components/ui/button';
import type { Draft, Plan } from './draft';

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
  for (const item of linkedDocuments(body, catalog.services ?? [], project)) {
    if (item.choice.provider === 'jira') result.push({ kind: 'ticket', url: item.url });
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

export function useServiceSelection(catalog: Catalog, draft: Draft, plan: Plan, enabled: boolean) {
  const [approved, setApproved] = useState<string[]>([]);
  const links =
    enabled &&
    ['ask', 'plan', 'research', 'epic', 'research-epic', 'page'].includes(plan.mode) &&
    catalog.orchestrator
      ? linkedDocuments(draft.request, catalog.services ?? [], plan.project)
      : [];
  const sites = [...new Map(links.map((l) => [l.choice.binding, l.choice])).values()];
  const writable = (c: ServiceChoice) => plan.mode === 'ask' && c.writable;
  const active = approved.filter((binding) => sites.some((c) => writable(c) && c.binding === binding));
  if (active.length !== approved.length) setApproved(active);
  const grants: ServiceGrant[] = sites.map(({ name, binding }) => ({
    name,
    binding,
    write: active.includes(binding),
  }));
  const authorize = (input: NewTaskInput) => (grants.length ? { ...input, services: grants } : input);
  const summary = sites.map(
    (c) =>
      c.name +
      ' · ' +
      (active.includes(c.binding) ? say('作成・変更可', 'Can create and edit') : say('参照のみ', 'Read only')),
  );
  const unknown =
    enabled &&
    catalog.services?.some((s) => s.project === plan.project) &&
    browserLinks(draft.request).some(
      (link) =>
        !linkedDocuments(link, catalog.services ?? [], plan.project).length && !/\/pull\/\d+/.test(link),
    );
  const fields = sites.length ? (
    <fieldset className="min-w-0 rounded-lg bg-muted/60 px-4 py-3 text-sm">
      <legend className="sr-only">{say('外部サービス', 'External services')}</legend>
      <p className="font-semibold">{say('外部サービスの更新を許可する', 'Allow external service updates')}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {say(
          'リンク先の資料を読み、AI に渡します。チェックしたサービスでは、今回の依頼に沿って新規作成や変更もできます。',
          'Linked content is read and sent to AI. Checked services also allow creation and edits for this request.',
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
        {sites.map((c) => (
          <label key={c.binding} className="flex min-w-0 items-center gap-2 wrap-anywhere">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              disabled={!writable(c)}
              checked={active.includes(c.binding)}
              onChange={(e) =>
                setApproved(
                  e.target.checked ? [...active, c.binding] : active.filter((key) => key !== c.binding),
                )
              }
            />
            <span>
              {c.provider === 'jira' ? say('Jira', 'Jira') : say('Confluence', 'Confluence')} · {c.name}
              {!writable(c) && say('（参照のみ）', ' (read only)')}
              <span className="block text-xs text-muted-foreground">{new URL(c.url).host}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  ) : null;
  return {
    authorize,
    summary,
    fields: (
      <>
        {fields}
        {unknown ? (
          <p className="text-xs text-muted-foreground">
            {say(
              '登録に一致しないリンクは、外部サービスの更新許可に使えません。',
              'Unmatched links cannot grant update permission.',
            )}
          </p>
        ) : null}
      </>
    ),
  };
}
