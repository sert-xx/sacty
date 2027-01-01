'use client';

import { ArrowRight, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { isHeld } from '@/features/actions/available';
import { guidanceNotice } from '@/features/contexts/model';
import { messageOf } from '@/features/resources/model';
import { ApiError, type Api } from '@/lib/api';
import { say, text, type Text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type {
  Catalog,
  Detail,
  DevelopmentPreview,
  DevelopmentRequest,
  DevelopmentResult,
  ProjectPreview,
} from '@/lib/types';
import {
  changedConditions,
  changesForReview,
  previewHint,
  restrictionSummary,
  workConditions,
  workTargets,
} from './development-model';
import { Facts, Hint, Section } from './parts';

interface Props {
  detail: Detail;
  catalog: Catalog;
  api: Api;
  refresh: () => void;
  notify: (message: Text | string) => void;
}

/** This panel belongs to one task revision. A new revision always discards an open confirmation. */
export function DevelopmentPanel({ detail, catalog, api, refresh, notify }: Props) {
  const { task, develop } = detail;
  const { id, revision, input, development } = task;
  const current = development?.conditions;
  const panel = useRef<HTMLDivElement>(null);
  const [project, setProject] = useState<ProjectPreview>();
  const [target, setTarget] = useState(input.target ?? '');
  const [backend, setBackend] = useState(input.backend);
  const [environment, setEnvironment] = useState(input.environment ?? '');
  const [preview, setPreview] = useState<DevelopmentPreview>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    if (!project) return;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'start' });
  }, [project, preview]);
  if (!develop || isHeld(detail)) return null;
  const inspect = develop === 'inspect';
  const choices = project ? workTargets(detail, project) : [];
  const selected = choices.find((choice) => choice.name === target);
  const runs = lookup(project?.target_runs ?? {}, target);
  const run = lookup(runs ?? {}, backend);
  const options =
    selected?.environments.filter((name) => !runs || Boolean(lookup(run?.environments ?? {}, name))) ?? [];
  const canPreview =
    selected &&
    !selected.unavailable &&
    (!runs || !!run?.environments) &&
    (!environment || options.includes(environment));

  async function send(action: 'open' | 'preview' | 'confirm') {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setError(undefined);
    const { signal } = controller;
    try {
      if (action === 'open') {
        const loaded = await api.get<ProjectPreview>(
          `/api/projects/${encodeURIComponent(input.project)}/preview`,
          { signal },
        );
        if (signal.aborted) return;
        setProject(loaded);
        setPreview(undefined);
        const available = workTargets(detail, loaded).filter((choice) => !choice.unavailable);
        if (!input.target) setTarget(available.length === 1 ? available[0].name : '');
        return;
      }
      const confirm = action === 'confirm';
      if (confirm && !preview) return;
      const request: DevelopmentRequest = {
        revision,
        target,
        backend,
        environment: environment || undefined,
        preview: confirm ? preview?.preview : undefined,
      };
      const result = await api.post<DevelopmentResult>(
        `/api/tasks/${encodeURIComponent(id)}/develop`,
        request,
        { signal },
      );
      if (signal.aborted) return;
      if (result.kind === 'preview') {
        setPreview(result);
        return;
      }
      setPreview(undefined);
      setProject(undefined);
      notify(
        inspect
          ? text('点検を依頼しました', 'Inspection queued')
          : result.task.state === 'queued'
            ? text('対象のコードを読み直して提案します', 'A new plan will follow the code review')
            : text(
                '作業条件を確定しました。提案を確認してください',
                'Working conditions saved. Review the plan.',
              ),
      );
      refresh();
    } catch (cause) {
      if (signal.aborted) return;
      setPreview(undefined);
      setError(cause);
      // A reply can be lost after the server has saved the decision. Never repeat the operation here.
      if (action === 'confirm' || (cause instanceof ApiError && cause.status === 409)) {
        setProject(undefined);
        refresh();
      }
    } finally {
      if (!signal.aborted) {
        running.current = null;
        setBusy(false);
      }
    }
  }

  const title = inspect ? say('点検の準備', 'Prepare the inspection') : say('開発の条件', 'Working conditions');
  const picked = preview?.conditions;
  const shown = project ? picked : current;
  const notices = shown?.notices;
  return (
    <Section title={title}>
      <div
        ref={panel}
        role="group"
        aria-label={title}
        tabIndex={-1}
        aria-busy={busy}
        className="scroll-mt-16 space-y-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        {shown?.implementation_stop && (
          <div role="note" className="space-y-1 border-l-2 border-warning pl-3 text-sm wrap-anywhere">
            <p className="font-medium">
              {say('規約のため実装を始められません', 'Project rules prevent implementation')}
            </p>
            <p>{restrictionSummary(shown.implementation_stop)}</p>
            <details>
              <summary className="cursor-pointer text-sm underline underline-offset-4">
                {say('適用した規約と理由を見る', 'Show original diagnostic')}
              </summary>
              <p className="mt-2 text-muted-foreground">{shown.implementation_stop}</p>
            </details>
          </div>
        )}
        {!!notices?.length && (
          <div role="note" className="space-y-1 border-l-2 border-warning pl-3 text-sm wrap-anywhere">
            <p className="font-medium">{say('作業前の注意', 'Before you proceed')}</p>
            {notices.map((notice, index) => (
              <p key={index}>{guidanceNotice(notice)}</p>
            ))}
          </div>
        )}
        {current && !project && <Facts rows={workConditions(current)} />}
        {!project && (
          <>
            {!current && (
              <Hint>
                {inspect
                  ? say(
                      '同じ依頼で点検を実行します。外部への公開はありません。',
                      'Run an inspection on this task. Nothing will be published.',
                    )
                  : say(
                      'この依頼のまま進めます。提案の承認までコードは変更しません。',
                      'Continue here. Code changes wait for your approval of the plan.',
                    )}
              </Hint>
            )}
            <Button
              type="button"
              variant={current ? 'outline' : 'default'}
              disabled={busy}
              onClick={() => void send('open')}
            >
              {current ? (
                <>
                  <RefreshCw />
                  {say('作業条件を再確認', 'Recheck conditions')}
                </>
              ) : (
                <>
                  {say('作業対象と環境を選ぶ', 'Choose repository and environment')}
                  <ArrowRight />
                </>
              )}
            </Button>
          </>
        )}
        {project && !picked && (
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <legend className="mb-2 text-sm font-medium">{say('作業対象', 'Repository')}</legend>
            {choices.length === 0 && (
              <Hint>
                {say(
                  '作業対象がありません。repositories.yaml を確認してください。',
                  'No repositories are available. Check repositories.yaml.',
                )}
              </Hint>
            )}
            {choices.map((choice) => (
              <label
                key={choice.name}
                className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm has-checked:border-primary has-checked:bg-primary/5"
              >
                <input
                  type="radio"
                  name={`work-${id}`}
                  className="mt-1 accent-primary"
                  checked={target === choice.name}
                  disabled={!!choice.unavailable}
                  onChange={() => {
                    setTarget(choice.name);
                    setEnvironment('');
                    setError(undefined);
                  }}
                />
                <span className="min-w-0 space-y-1 wrap-anywhere">
                  <strong className="block">{choice.name}</strong>
                  {choice.repository && <span className="block">{choice.repository}</span>}
                  <span className="block text-muted-foreground">{choice.unavailable || choice.reason}</span>
                </span>
              </label>
            ))}
            {selected && !selected.unavailable && (
              <>
                <div className="grid gap-3 @md:grid-cols-2">
                  <Selection
                    label={say('実行先', 'Backend')}
                    value={backend}
                    items={Object.keys(catalog.backends)}
                    onChange={(value) => {
                      setBackend(value);
                      setEnvironment('');
                      setError(undefined);
                    }}
                  />
                  <Selection
                    label={say('作業環境', 'Environment')}
                    value={environment}
                    items={options}
                    auto
                    onChange={(value) => {
                      setEnvironment(value);
                      setError(undefined);
                    }}
                  />
                </div>
                {run?.problem && <Hint>{run.problem}</Hint>}
                {!options.length && !!runs && !run?.problem && (
                  <Hint>
                    {say(
                      'この実行先で使える環境がありません。',
                      'No environment is available on this backend.',
                    )}
                  </Hint>
                )}
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={!canPreview} onClick={() => void send('preview')}>
                {say('作業条件を確認', 'Preview conditions')}
                <ArrowRight />
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setProject(undefined);
                  setError(undefined);
                }}
              >
                {say('閉じる', 'Close')}
              </Button>
            </div>
          </fieldset>
        )}
        {preview && picked && (
          <>
            {current && (
              <p className="text-sm font-medium">
                {preview.changed.length
                  ? say(
                      `変更点　${changesForReview(preview.changed)}`,
                      `Changed · ${changesForReview(preview.changed)}`,
                    )
                  : say('現在の作業条件と同じです。', 'No conditions have changed.')}
              </p>
            )}
            {current ? (
              <>
                <Facts rows={changedConditions(current, picked)} />
                <details>
                  <summary className="cursor-pointer text-sm font-medium">
                    {say('新しい作業条件をすべて見る', 'Show all proposed conditions')}
                  </summary>
                  <Facts rows={workConditions(picked)} />
                </details>
              </>
            ) : (
              <Facts rows={workConditions(picked)} />
            )}
            {task.brief?.question && (
              <p className="text-sm">
                {say('提案の未決事項', 'Open question')} · {task.brief.question}
              </p>
            )}
            <Hint>{previewHint(preview, task.state === 'blocked')}</Hint>
            <div className="flex flex-wrap gap-2">
              {(!current || preview.changed.length > 0) && (
                <Button type="button" disabled={busy} onClick={() => void send('confirm')}>
                  {inspect
                    ? say('点検を実行', 'Run inspection')
                    : preview.reread
                      ? say('コードを調べて再提案', 'Read code and revise plan')
                      : say('作業条件を確定', 'Confirm conditions')}
                </Button>
              )}
              <Button type="button" disabled={busy} variant="outline" onClick={() => setPreview(undefined)}>
                {say('選び直す', 'Change selection')}
              </Button>
              <Button
                type="button"
                disabled={busy}
                variant="ghost"
                onClick={() => {
                  setProject(undefined);
                  setPreview(undefined);
                }}
              >
                {say('閉じる', 'Close')}
              </Button>
            </div>
          </>
        )}
        {busy && (
          <p role="status" className="text-sm text-muted-foreground">
            {say('最新の条件を確認しています…', 'Checking current conditions…')}
          </p>
        )}
        {error !== undefined && (
          <p role="alert" className="text-sm wrap-anywhere text-destructive">
            {messageOf(error)}
          </p>
        )}
      </div>
    </Section>
  );
}

function Selection({
  label,
  value,
  items,
  onChange,
  auto = false,
}: {
  label: string;
  value: string;
  items: string[];
  onChange: (value: string) => void;
  auto?: boolean;
}) {
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      <span>{label}</span>
      <select
        className="h-9 min-w-0 rounded-lg border border-input bg-background px-2"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {auto && <option value="">{say('自動で選択', 'Choose automatically')}</option>}
        {value && !items.includes(value) && (
          <option disabled value={value}>
            {value} {say('（利用不可）', '(unavailable)')}
          </option>
        )}
        {items.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
