'use client';
import { useId, useRef, useState } from 'react';
import type { BundleRequest, TargetWork } from '@sacty/contracts/bundles';
import type { TicketChoice } from '@sacty/contracts/automation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { Api } from '@/lib/api';
import { say, read, type Text } from '@/lib/locale';
import { projectNames, projectLabel, registration } from '@/lib/projects';
import type { ProjectPreview } from '@/lib/types';
import type { NewTaskProps } from '../create';
import { Field } from '../create/fields';
import { useProject } from '../create/use-project';
import { card, note, PickOne, Check, Dismiss, failure } from '../automation/shared';

export function StartBundle({ api, catalog, initialProject, onCreated, onCancel }: NewTaskProps) {
  const names = projectNames(catalog).filter((n) => registration(catalog, n));
  const [name, set] = useState(
    initialProject && names.includes(initialProject) ? initialProject : names.length === 1 ? names[0] : '',
  );
  const lookup = useProject(api, name ?? '', { project: '' });
  return (
    <section className="@container space-y-4">
      <div className={card}>
        <h2 className="text-lg font-semibold">
          {say('複数のリポジトリにまたがる依頼', 'Work across repositories')}
        </h2>
        <p className={note}>
          {say(
            '1件の依頼で各対象を調べ、全体の提案を確認してから実装を始めます。',
            'Review one proposal across the selected repositories before implementation starts.',
          )}
        </p>
        {!names.length ? (
          <p>{say('Git に登録したプロジェクトが必要です。', 'Register a project from Git to begin.')}</p>
        ) : (
          <PickOne label={say('プロジェクト', 'Project')} value={name} onChange={set}>
            <option value="">{say('選択してください', 'Select a project')}</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {projectLabel(catalog, n)}
              </option>
            ))}
          </PickOne>
        )}
        {lookup.loading && <p role="status">{say('対象を確認中…', 'Reading repositories…')}</p>}
        {lookup.error && (
          <p role="alert">
            {lookup.error}{' '}
            <Button size="sm" variant="outline" onClick={lookup.reload}>
              {say('再読込', 'Retry')}
            </Button>
          </p>
        )}
      </div>
      {lookup.preview && name ? (
        <BundleForm
          key={name + lookup.preview.preview}
          preview={lookup.preview}
          project={name}
          api={api}
          select={onCreated}
          onCancel={onCancel}
        />
      ) : (
        <Dismiss onCancel={onCancel} />
      )}
    </section>
  );
}
interface Props {
  api: Api;
  select: (id: string) => void;
  project: string;
  preview: ProjectPreview;
  ticket?: TicketChoice;
  onCancel?: () => void;
}
export function BundleForm({ api, project, preview, ticket, select, onCancel }: Props) {
  const key = useRef<{ text: string; key: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Text | string>();
  const id = useId();
  const [targets, setTargets] = useState<TargetWork[]>([]);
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
  return (
    <form
      className={card}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        const data = new FormData(e.currentTarget);
        const input: BundleRequest = {
          project,
          preview: preview.preview,
          title: ticket?.title ?? String(data.get('title')),
          request: ticket?.key ?? String(data.get('request')),
          targets,
          backend: ticket ? undefined : String(data.get('backend') ?? '') || undefined,
          ticket: ticket?.receipt,
        };
        const text = JSON.stringify(input);
        if (key.current?.text !== text) key.current = { text, key: crypto.randomUUID() };
        setBusy(true);
        setError(undefined);
        void api
          .post<{ id: string }>('/api/bundles', input, { key: key.current.key })
          .then((t) => select(t.id))
          .catch((err) => setError(failure(err)))
          .finally(() => setBusy(false));
      }}
    >
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        {!ticket && (
          <>
            <Field id={id + '-title'} label={say('依頼名', 'Title')}>
              <Input id={id + '-title'} name="title" required maxLength={180} />
            </Field>
            <Field id={id + '-request'} label={say('達成したいこと', 'Desired outcome')}>
              <Textarea id={id + '-request'} name="request" required rows={4} maxLength={16000} />
            </Field>
            {backends.length > 0 && (
              <PickOne name="backend" label={say('実行先', 'Backend')}>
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
                    <p>{fault.message}</p>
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
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {read(error)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Dismiss onCancel={onCancel} />
          <Button type="submit" disabled={missing || !changes.length}>
            {busy ? say('調査を準備中…', 'Preparing…') : say('調査と提案を依頼', 'Request a plan')}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
