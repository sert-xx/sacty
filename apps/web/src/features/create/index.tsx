'use client';

import { Play } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { Api } from '@/lib/api';
import type { Catalog, Lens, Task } from '@/lib/types';
import {
  backendLabel,
  blank,
  changeProject,
  check,
  type Draft,
  type FieldName,
  messageOf,
  modeLabels,
  modeNote,
  needsNewKey,
  type Problem,
  sample,
  scopeNote,
  settle,
  split,
  titleFrom,
  titleOf,
  toInput,
} from './draft';
import { Field, hintId, named, Section, SelectField } from './fields';
import { ContextPreview, ProjectSurvey } from './preview';
import { SourcePicker, useSources } from './sources';

export interface NewTaskProps {
  api: Api;
  catalog: Catalog;
  /** 引き継ぐ成果の版。あるときは、その成果と同じプロジェクトに固定する。 */
  initialRefs: string[];
  onCreated: (id: string) => void;
  onCancel?: () => void;
  notify: (message: string) => void;
}

const optionalLenses: [Lens, string][] = [
  ['scope', '変更範囲'],
  ['maintenance', '保守性'],
];

export function NewTask({ api, catalog, initialRefs, onCreated, onCancel, notify }: NewTaskProps) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const requestKey = useRef('');
  const sending = useRef(false);
  const [origin] = useState(() => (catalog.orchestrator ? initialRefs : []));
  const [draft, setDraft] = useState(() => blank(origin));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const orchestrated = Boolean(catalog.orchestrator);
  const child = origin.length > 0;
  const sources = useSources(api, origin[0] ?? '', orchestrated);
  const plan = settle(catalog, draft, child ? sources.project : undefined);
  const manual = !plan.issue && !plan.preparing;
  const demo = child ? null : sample(catalog);
  const trying = demo !== null && draft.title === demo.title;
  // デモは入力を置き換えるため、何か書いてあるときは出さない。
  const written = Boolean(
    draft.request || draft.title || draft.criteria || draft.issue || draft.paths || draft.refs.length,
  );
  const waiting = sources.loading ? '確認しています…' : '未選択';
  const unselected = plan.project ? undefined : waiting;

  const replace = (next: Draft) => {
    setDraft(next);
    setProblem(null);
  };
  const edit = (change: Partial<Draft>) => replace({ ...draft, ...change });

  const fieldId = (name: string) => `${id}-${name}`;
  const errorId = fieldId('error');
  const describe = (name: FieldName, hint: boolean) => ({
    'aria-invalid': problem?.field === name || undefined,
    'aria-describedby':
      [hint ? hintId(fieldId(name)) : '', problem?.field === name ? errorId : ''].filter(Boolean).join(' ') ||
      undefined,
  });

  const reveal = (name: FieldName) => {
    const target = form.current?.querySelector<HTMLElement>(`[name="${name}"]`);
    const closed = target?.closest('details');
    if (closed) closed.open = true;
    target?.focus();
  };

  const submit = async () => {
    if (sending.current) return;
    const found = check(draft, plan);
    setProblem(found);
    if (found) {
      if (found.field) reveal(found.field);
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      requestKey.current ||= crypto.randomUUID();
      const input = toInput(catalog, draft, plan);
      const task = await api.post<Task>('/api/tasks', input, { key: requestKey.current });
      requestKey.current = '';
      setDraft(blank(origin));
      notify('依頼を開きました');
      onCreated(task.id);
    } catch (error) {
      if (needsNewKey(error)) requestKey.current = '';
      setProblem({ message: messageOf(error) });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const criteria = (
    <Field
      id={fieldId('criteria')}
      label={plan.mode === 'quick' ? '受け入れ条件' : '受け入れ条件（任意）'}
      hint="1 行に 1 件、5 件まで。満たすべきことを短い文で書いてください。"
    >
      <Textarea
        id={fieldId('criteria')}
        name="criteria"
        className="min-h-20"
        value={draft.criteria}
        placeholder="例: 在庫より多く出庫した場合は 0 を返す"
        onChange={(event) => edit({ criteria: event.target.value })}
        {...describe('criteria', true)}
      />
    </Field>
  );

  return (
    <form
      ref={form}
      noValidate
      aria-labelledby={fieldId('heading')}
      aria-busy={busy}
      className="w-full min-w-0 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {/* 送信中に書き足した内容は成功時に消えるため、入力を止める。 */}
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <h2 id={fieldId('heading')} className="text-sm">
          {child ? 'この成果から依頼' : '新しい依頼'}
        </h2>

        {manual ? (
          <Field id={fieldId('request')} label="何を実現したいですか">
            <Textarea
              id={fieldId('request')}
              name="request"
              className="max-h-[50dvh] min-h-36 px-3.5 py-3 md:text-base"
              value={draft.request}
              placeholder={
                child
                  ? '例: この調査から改善エピックを作って'
                  : '例: 通知が遅れる条件を調べて。企画メモや前提条件も、そのまま貼り付けられます。'
              }
              onChange={(event) => edit({ request: event.target.value })}
              {...describe('request', false)}
            />
          </Field>
        ) : null}
        {plan.issue ? (
          <Field
            id={fieldId('issue')}
            label="Issue 番号"
            hint={`${plan.github} の Issue を読み込みます。「受け入れ条件」の見出しに箇条書きがあれば、条件として扱います。`}
          >
            <Input
              id={fieldId('issue')}
              name="issue"
              inputMode="numeric"
              autoComplete="off"
              className="max-w-48"
              value={draft.issue}
              placeholder="例: 42"
              onChange={(event) => edit({ issue: event.target.value })}
              {...describe('issue', true)}
            />
          </Field>
        ) : null}
        {/* ダイアログが最初にフォーカスする要素を入力欄にするため、入力欄より後に置く。 */}
        {plan.github && !plan.preparing ? (
          <Button
            variant="link"
            size="sm"
            className="-mt-2 px-0"
            onClick={() => edit({ source: plan.issue ? 'manual' : 'issue' })}
          >
            {plan.issue ? '文章で依頼する' : 'GitHub Issue から依頼する'}
          </Button>
        ) : null}

        <div className="space-y-2">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <SelectField
              id={fieldId('project')}
              name="project"
              label="プロジェクト"
              value={plan.project}
              options={named(plan.projects, unselected)}
              disabled={child}
              invalid={problem?.field === 'project'}
              describedBy={problem?.field === 'project' ? errorId : undefined}
              onChange={(project) => replace(changeProject(draft, project))}
            />
            <SelectField
              id={fieldId('mode')}
              name="mode"
              label="種類"
              value={plan.mode}
              options={plan.modes.map((mode) => [mode, modeLabels[mode]])}
              describedBy={fieldId('mode-note')}
              onChange={(mode) => edit({ mode })}
            />
          </div>
          <p id={fieldId('mode-note')} className="text-sm text-muted-foreground">
            {modeNote(plan)}
          </p>
        </div>

        {orchestrated && !plan.preparing ? (
          <SourcePicker
            sources={sources}
            project={plan.project}
            refs={draft.refs}
            onChange={(refs) => edit({ refs })}
          />
        ) : null}
        {manual && plan.mode === 'quick' ? criteria : null}
        {plan.demo ? (
          <p className="text-sm text-muted-foreground">
            デモ応答を使う実行先です。在庫表示のサンプルだけを対象にします。
          </p>
        ) : null}
      </fieldset>

      {problem ? (
        <p id={errorId} role="alert" className="text-sm wrap-anywhere text-destructive">
          {problem.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {/* 失敗後もキーボードの位置を保つため、disabled ではなく aria-disabled にする。 */}
        <Button type="submit" size="lg" aria-disabled={busy} className={busy ? 'opacity-60' : undefined}>
          {busy ? '登録しています…' : '依頼する'}
        </Button>
        {demo && trying ? (
          <Button variant="ghost" size="lg" disabled={busy} onClick={() => replace(blank())}>
            デモをやめる
          </Button>
        ) : null}
        {demo && !written ? (
          <Button variant="outline" size="lg" disabled={busy} onClick={() => replace(demo)}>
            <Play aria-hidden="true" />
            在庫表示のデモを試す
          </Button>
        ) : null}
        {onCancel ? (
          <Button variant="ghost" size="lg" className="ml-auto" disabled={busy} onClick={onCancel}>
            戻る
          </Button>
        ) : null}
      </div>

      <fieldset disabled={busy} className="min-w-0 border-b border-border">
        {manual ? (
          <Section title={plan.mode === 'quick' ? 'タイトル' : 'タイトル・受け入れ条件'} note={titleOf(draft)}>
            <Field id={fieldId('title')} label="タイトル（任意）" hint="空欄なら、依頼の最初の文から付けます。">
              <Input
                id={fieldId('title')}
                name="title"
                autoComplete="off"
                value={draft.title}
                placeholder={titleFrom(draft.request)}
                onChange={(event) => edit({ title: event.target.value })}
                {...describe('title', true)}
              />
            </Field>
            {plan.mode === 'quick' ? null : criteria}
          </Section>
        ) : null}

        <Section title="実行の設定・変更範囲" note={pathsNote(draft, plan.notes || plan.preparing)}>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <SelectField
              id={fieldId('context')}
              name="context"
              label="規約"
              value={plan.context}
              options={named(plan.contexts, plan.environments.length ? '作業環境に合わせる' : undefined)}
              onChange={(context) => edit({ context })}
            />
            <SelectField
              id={fieldId('backend')}
              name="backend"
              label="実行先"
              value={plan.backend}
              options={plan.backends.map((name) => [name, backendLabel(catalog, name)])}
              onChange={(backend) => edit({ backend })}
            />
            {plan.environments.length ? (
              <SelectField
                id={fieldId('environment')}
                name="environment"
                label="作業環境"
                value={plan.environment}
                options={named(plan.environments, '自動選択')}
                onChange={(environment) => edit({ environment })}
              />
            ) : null}
          </div>
          {plan.notes || plan.preparing ? (
            <p className="text-xs wrap-anywhere text-muted-foreground">{scopeNote(catalog, plan)}</p>
          ) : (
            <Field
              id={fieldId('paths')}
              label="変更可能なパス（任意）"
              hint={`1 行に 1 件。${scopeNote(catalog, plan)}`}
            >
              <Textarea
                id={fieldId('paths')}
                name="paths"
                value={draft.paths}
                placeholder={catalog.projects[plan.project]?.allowed_paths?.join('\n') || '例: src/stock.mjs'}
                onChange={(event) => edit({ paths: event.target.value })}
                {...describe('paths', true)}
              />
            </Field>
          )}
          {orchestrated ? (
            <p className="text-xs text-muted-foreground">
              要件・設計を先に承認する場合は、独立した作業の分担を選べます。検証後は受け入れ条件・委任範囲・既存の動作を別々に観測し、
              {catalog.orchestrator} が指摘をまとめて判断します。
            </p>
          ) : (
            <fieldset className="min-w-0 space-y-1 text-sm">
              <legend className="font-medium">レビュー観点</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" disabled checked readOnly />
                  受け入れ条件（必須）
                </label>
                {optionalLenses.map(([lens, label]) => (
                  <label key={lens} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      name="lens"
                      value={lens}
                      checked={draft.lenses.includes(lens)}
                      onChange={(event) => {
                        const rest = draft.lenses.filter((value) => value !== lens);
                        edit({ lenses: event.target.checked ? [...rest, lens] : rest });
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                追加した観点ごとに、独立したレビューを 1 回行います。
              </p>
            </fieldset>
          )}
          {plan.project && !plan.notes ? (
            <ProjectSurvey
              key={plan.project}
              api={api}
              project={plan.project}
              environments={plan.environments.length > 0}
            />
          ) : null}
          <ContextPreview api={api} project={plan.project} context={plan.context} orchestrated={orchestrated} />
        </Section>
      </fieldset>
    </form>
  );
}

/** 閉じたままでも、範囲を絞っていることが分かるようにする。 */
function pathsNote(draft: Draft, hidden: boolean): string {
  const count = hidden ? 0 : split(draft.paths).length;
  return count ? `変更できるパスを ${count} 件に限定` : '';
}
