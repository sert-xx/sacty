'use client';
import { useRef, useState } from 'react';
import type { BundleRequest, TargetWork } from '@sacty/contracts/bundles';
import type { TicketChoice } from '@sacty/contracts/automation';
import { Button } from '@/components/ui/button';
import type { Api } from '@/lib/api';
import { say, read, type Text } from '@/lib/locale';
import type { ProjectPreview } from '@/lib/types';
import { card, note, PickOne, Check, Dismiss, failure } from '../automation/shared';

export interface BundleSubmission {
  begin: (text: string) => string | undefined;
  failed: () => void;
}
interface Props {
  submission?: BundleSubmission;
  shared?: { title: string; request: string; target: string; environment: string; backend: string };
  api: Api;
  select: (id: string) => void;
  project: string;
  preview: ProjectPreview;
  ticket?: TicketChoice;
  onCancel?: () => void;
}
export function BundleForm({ shared, api, project, preview, ticket, select, onCancel, submission }: Props) {
  const key = useRef<{ text: string; key: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Text | string>();

  const [targets, setTargets] = useState<TargetWork[]>(() =>
    shared?.target
      ? [
          {
            target: shared.target,
            role: preview.read_only?.[shared.target] ? 'reference' : 'change',
            environment: shared.environment || undefined,
          },
        ]
      : [],
  );
  const entries = Object.entries(preview.definition.targets);
  const changes = targets.filter((t) => t.role === 'change');
  const tests = Object.entries(preview.definition.combinations ?? {}).filter(([, test]) =>
    test.targets.every((name) => targets.some((t) => t.target === name)),
  );
  const setTargetRole = (target: string, role: string) => {
    const keep = targets
      .filter((t) => t.target !== target)
      .map((t) => (t.after ? { ...t, after: t.after.filter((n) => n !== target) } : t));
    if (role === 'change' || role === 'reference') keep.push({ target, role });
    setTargets(keep);
  };
  const update = (target: string, patch: Partial<TargetWork>) =>
    setTargets(targets.map((t) => (t.target === target ? { ...t, ...patch } : t)));
  const backends = Array.from(
    new Set(Object.values(preview.target_runs ?? {}).flatMap((table) => Object.keys(table))),
  );
  const missing = targets.length > 1 && !tests.some(([, t]) => t.required);
  const incomplete = missing || !changes.length || (!!shared && (!shared.request.trim() || targets.length < 2));
  return (
    <form
      className={card}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || incomplete) return;
        const data = new FormData(e.currentTarget);
        const input: BundleRequest = {
          project,
          preview: preview.preview,
          title: ticket?.title ?? shared?.title ?? '',
          request: ticket?.key ?? shared?.request.trim() ?? '',
          targets,
          backend: ticket ? undefined : String(data.get('backend') ?? '') || undefined,
          ticket: ticket?.receipt,
        };
        const text = JSON.stringify(input);
        if (!submission && key.current?.text !== text) key.current = { text, key: crypto.randomUUID() };
        const requestKey = submission ? submission.begin(text) : key.current?.key;
        if (!requestKey) return;
        setBusy(true);
        setError(undefined);
        void api
          .post<{ id: string }>('/api/bundles', input, { key: requestKey })
          .then((t) => select(t.id))
          .catch((err) => {
            submission?.failed();
            setError(failure(err));
          })
          .finally(() => setBusy(false));
      }}
    >
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        {!ticket && (
          <>
            {backends.length > 0 && (
              <PickOne name="backend" initial={shared?.backend} label={say('実行先', 'Backend')}>
                <option value="">{say('既定の実行先', 'Default backend')}</option>
                {backends.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </PickOne>
            )}
          </>
        )}
        <div>
          <h3 className="font-semibold">{say('対象と役割', 'Repositories and roles')}</h3>
          <p className={note}>
            {say(
              '参照のみの対象は調査に使います。依存先を選ぶと、その対象で検証が通ってから実装します。',
              'References are read only. A dependency must pass verification before this implementation starts.',
            )}
          </p>
        </div>
        <div className="divide-y rounded-lg border">
          {entries.map(([name, repo]) => {
            const item = targets.find((t) => t.target === name);
            const other = changes.filter((t) => t.target !== name);
            const fault = preview.faults?.[name];
            const readOnly = !!preview.read_only?.[name] || (!!ticket && !ticket.targets.includes(name));
            return (
              <div key={name} className="min-w-0 space-y-3 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
                    <strong>{name}</strong>
                    <p className="text-xs text-muted-foreground">{repo.repository}</p>
                  </div>
                  {fault ? (
                    <p>{say(fault.message, 'Unavailable. Check this repository in the project settings.')}</p>
                  ) : (
                    <div
                      className="flex max-w-full flex-wrap gap-1 rounded-lg bg-muted p-1"
                      role="group"
                      aria-label={name}
                    >
                      {(['skip', 'reference', 'change'] as const).map((role) => {
                        const active = (item?.role ?? 'skip') === role;
                        return (
                          <Button
                            key={role}
                            type="button"
                            size="sm"
                            disabled={readOnly && role === 'change'}
                            variant={active ? 'default' : 'ghost'}
                            aria-pressed={active}
                            onClick={() => {
                              if (!active) setTargetRole(name, role);
                            }}
                          >
                            {role === 'skip'
                              ? say('対象外', 'Skip')
                              : role === 'change'
                                ? say('変更', 'Change')
                                : say('参照のみ', 'Reference')}
                          </Button>
                        );
                      })}
                    </div>
                  )}
                </div>
                {item?.role === 'change' && (
                  <div className="grid gap-3 @lg:grid-cols-2">
                    <PickOne
                      label={name + ' · ' + say('作業環境', 'Environment')}
                      value={item.environment ?? ''}
                      onChange={(v) => update(name, { environment: v || undefined })}
                    >
                      <option value="">{say('自動選択', 'Automatic')}</option>
                      {(preview.environments?.[name] ?? []).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </PickOne>
                    {other.length > 0 && (
                      <fieldset className="space-y-2">
                        <legend className="font-medium">{say('先に検証する対象', 'Verify first')}</legend>
                        {other.map(({ target }) => (
                          <Check
                            key={target}
                            checked={item.after?.includes(target) ?? false}
                            name={'after-' + name + '-' + target}
                            onChange={(on) =>
                              update(name, {
                                after: on
                                  ? [...(item.after ?? []), target]
                                  : item.after?.filter((n) => n !== target),
                              })
                            }
                          >
                            {target}
                          </Check>
                        ))}
                      </fieldset>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {targets.length > 1 && (
          <div className="space-y-1 rounded-lg bg-muted/60 p-3">
            <h4 className="font-semibold">{say('組み合わせ検証', 'Combined checks')}</h4>
            {tests.map(([name, t]) => (
              <p className="wrap-anywhere" key={name}>
                {t.required ? say('必須', 'Required') : say('任意', 'Optional')} · {name} ·{' '}
                {t.targets.join(' + ')} · {t.environment}
              </p>
            ))}
            {missing && (
              <p role="alert">
                {say(
                  '選択した対象を結ぶ必須の検証を repositories.yaml の combinations に登録してください。',
                  'Add a required check for these targets under combinations in repositories.yaml.',
                )}
              </p>
            )}
          </div>
        )}
        {targets.length > 1 && (
          <p className="text-sm wrap-anywhere" role="status">
            {say('変更するリポジトリ', 'Repositories to change')} ·{' '}
            {changes.map((t) => t.target).join(', ') || '—'}
          </p>
        )}
        {shared && (
          <p className={note}>
            {say(
              '2件以上を選んでください。全体の提案を承認してから変更を開始します。',
              'Choose at least two repositories. Changes start after you approve the combined plan.',
            )}
          </p>
        )}
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {read(error)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Dismiss onCancel={onCancel} />
          <Button type="submit" disabled={incomplete}>
            {busy ? say('調査を準備中…', 'Preparing…') : say('調査と提案を依頼', 'Request a plan')}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
