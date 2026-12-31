'use client';

import { Play } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { Api } from '@/lib/api';
import { projectLabel, projectNames, registration } from '@/lib/projects';
import type { Catalog, Lens, Task } from '@/lib/types';
import {
  backendLabel,
  blank,
  changeProject,
  check,
  type Draft,
  draftNote,
  type FieldName,
  isOutdated,
  keepLost,
  lostChoice,
  messageOf,
  modeLabels,
  modeNote,
  needsNewKey,
  needsReread,
  type Problem,
  projectOf,
  rememberTarget,
  sample,
  scopeNote,
  sendNote,
  settle,
  split,
  surveyPath,
  surveyTarget,
  targetField,
  titleFrom,
  titleOf,
  toInput,
} from './draft';
import { Field, hintId, named, type Option, Section, SelectField } from './fields';
import { ContextPreview, ProjectSurvey } from './preview';
import { MissingOrigin, NoProjects, ProjectBrief, ProjectUpdate } from './project-brief';
import { takesPack, targetPlace } from './registered';
import { SourcePicker, useSources } from './sources';
import { replacement, useProject } from './use-project';

export interface NewTaskProps {
  api: Api;
  catalog: Catalog;
  /** 引き継ぐ成果の版。あるときは、その成果と同じプロジェクトに固定する。 */
  initialRefs: string[];
  onCreated: (id: string) => void;
  onCancel?: () => void;
  notify: (message: string) => void;
  /** catalog を読み直す。 */
  refresh: () => void;
}

const optionalLenses: [Lens, string][] = [
  ['scope', '変更範囲'],
  ['maintenance', '保守性'],
];

export function NewTask(props: NewTaskProps) {
  const listed = projectNames(props.catalog).length > 0;
  // 書いている間に登録がすべてなくなっても、フォームを閉じて入力を捨てない。
  const [started, setStarted] = useState(listed);
  if (listed && !started) setStarted(true);
  return started ? <RequestForm {...props} /> : <NoProjects onCancel={props.onCancel} />;
}

function RequestForm({ api, catalog, initialRefs, onCreated, onCancel, notify, refresh }: NewTaskProps) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const requestKey = useRef('');
  const sending = useRef(false);
  const [origin, setOrigin] = useState(() => (catalog.orchestrator ? initialRefs : []));
  const [entered, setDraft] = useState(() => blank(origin));
  const [reported, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const orchestrated = Boolean(catalog.orchestrator);
  const child = origin.length > 0;
  const sources = useSources(api, origin[0] ?? '', orchestrated);
  const fixed = child ? sources.project : undefined;
  // 本人が選ぶまでは、引き継ぐ成果に合う種類にしておく。
  const draft: Draft = { ...entered, mode: entered.mode || (child ? sources.mode : '') };
  const project = projectOf(catalog, draft, fixed);
  const missing = project ? '' : (fixed ?? '');
  const entry = registration(catalog, project);
  const look = useProject(api, entry && !entry.fault ? project : '');
  // 確認が進んで古くなったエラーや、変更点の案内と重なるエラーを残さない。
  const note = replacement(reported, look);
  const problem = note === null ? reported : null;
  const held = busy || look.loading;
  const plan = settle(catalog, draft, fixed, look.preview);
  const lost = lostChoice(plan);
  const target = targetField(draft, plan);
  const surveyed = surveyTarget(plan);
  const place = targetPlace(look.preview, plan.registered?.target ?? '');
  const unfit = plan.registered?.unfit ?? '';
  const recipients = sendNote(catalog, plan);
  const drafting = draftNote(catalog, plan);
  const manual = !plan.issue && !plan.preparing;
  const demo = child ? null : sample(catalog);
  const trying = demo !== null && draft.title === demo.title;
  // デモは入力を置き換えるため、何か書いてあるときは出さない。
  const written = Boolean(
    draft.request || draft.title || draft.criteria || draft.issue || draft.paths || draft.refs.length,
  );
  const projects = plan.projects.map((name): Option => [name, projectLabel(catalog, name)]);
  const waiting = sources.loading ? '確認しています…' : '未選択';
  if (!plan.project) projects.unshift(['', child ? waiting : '選んでください']);

  const replace = (next: Draft) => {
    setDraft(next);
    setProblem(null);
  };
  const edit = (change: Partial<Draft>) => replace({ ...draft, ...change });
  const reread = () => {
    setDraft((now) => rememberTarget(now, plan));
    look.reload();
  };

  const fieldId = (name: string) => `${id}-${name}`;
  const errorId = fieldId('error');
  const told = [recipients && 'recipients', drafting && 'drafting'].filter(Boolean).map(fieldId).join(' ');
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

  const release = () => {
    setOrigin([]);
    // 今はない名前を残し、本人が選ぶまで既定のプロジェクトに替えない。
    replace(changeProject(draft, missing));
    // 押したボタンは消え、選択欄は次の描画で使えるようになる。
    window.requestAnimationFrame(() => reveal('project'));
  };

  const submit = async () => {
    if (sending.current) return;
    const found = check(draft, plan);
    // 読み直している間に続けて押されても、受け付けられなかった理由を消さない。
    if (found?.unchecked && look.loading && reported) return;
    setProblem(found);
    if (found) {
      // 確認中は待つだけで、直す欄はない。フォーカスを動かさない。
      if (found.field && !look.loading) reveal(found.field);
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
      setProblem({ message: messageOf(error), outdated: isOutdated(error) });
      // 見た内容と食い違った可能性がある。入力はそのままにして、今の内容だけを読み直す。
      if (needsReread(error)) {
        if (plan.registered) reread();
        else refresh();
      }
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
            label={entry ? 'Issue の URL' : 'Issue 番号'}
            hint={`${plan.github || 'GitHub'} の Issue を読み込みます。「受け入れ条件」の見出しに箇条書きがあれば、条件として扱います。`}
          >
            <Input
              id={fieldId('issue')}
              name="issue"
              inputMode={entry ? 'url' : 'numeric'}
              autoComplete="off"
              className={entry ? undefined : 'max-w-48'}
              value={draft.issue}
              placeholder={entry ? '例: https://github.com/所有者/リポジトリ/issues/42' : '例: 42'}
              onChange={(event) => edit({ issue: event.target.value })}
              {...describe('issue', true)}
            />
          </Field>
        ) : null}
        {/* ダイアログが最初にフォーカスする要素を入力欄にするため、入力欄より後に置く。 */}
        {(plan.github || plan.issue) && !plan.preparing ? (
          <Button
            variant="link"
            size="sm"
            className="-mt-2 px-0"
            onClick={() => edit({ source: plan.issue ? 'manual' : 'issue' })}
          >
            {plan.issue ? '文章で依頼する' : 'GitHub Issue から依頼する'}
          </Button>
        ) : null}

        {/* 選び直す欄と送信ボタンの間を空けないよう、変更点は選択欄より前に置く。 */}
        <ProjectUpdate look={look} lost={lost} />
        <div className="space-y-2">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <SelectField
              id={fieldId('project')}
              name="project"
              label="プロジェクト"
              value={plan.project}
              options={projects}
              disabled={child}
              invalid={problem?.field === 'project'}
              describedBy={problem?.field === 'project' ? errorId : undefined}
              onChange={(name) => replace(changeProject(draft, name))}
            />
            <SelectField
              id={fieldId('mode')}
              name="mode"
              label="種類"
              value={plan.mode}
              options={plan.modes.map((mode) => [mode, modeLabels[mode]])}
              invalid={problem?.field === 'mode'}
              describedBy={
                problem?.field === 'mode' ? `${fieldId('mode-note')} ${errorId}` : fieldId('mode-note')
              }
              onChange={(mode) => edit({ mode })}
            />
            {target ? (
              <SelectField
                id={fieldId('target')}
                name="target"
                label="作業対象"
                value={target.value}
                options={target.options}
                disabled={!look.preview}
                invalid={problem?.field === 'target'}
                describedBy={problem?.field === 'target' ? errorId : undefined}
                // 開発を選べず相談として見せている間に選んだら、見えている種類で依頼する。
                onChange={(name) => edit({ target: name, shown: '', mode: plan.mode })}
              />
            ) : null}
          </div>
          <p id={fieldId('mode-note')} className="text-sm text-muted-foreground">
            {modeNote(plan)}
          </p>
          {place ? (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              作業対象 {plan.registered?.target} · {place}
            </p>
          ) : null}
        </div>
        {missing ? <MissingOrigin project={missing} onRelease={release} /> : null}
        {entry ? (
          <ProjectBrief
            entry={entry}
            look={{ ...look, reload: reread }}
            unfit={unfit}
            onChooseBackend={() => reveal('backend')}
            orchestrated={orchestrated}
          />
        ) : null}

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
        {recipients ? (
          <p id={fieldId('recipients')} className="text-sm wrap-anywhere">
            {recipients}
          </p>
        ) : null}
        {drafting ? (
          <p id={fieldId('drafting')} className="text-sm wrap-anywhere">
            {drafting}
          </p>
        ) : null}
      </fieldset>

      {problem ? (
        <p id={errorId} role="alert" className="text-sm wrap-anywhere text-destructive">
          {problem.message}
        </p>
      ) : note ? (
        <p role="status" className="text-sm wrap-anywhere">
          {note}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {/* 失敗後もキーボードの位置を保つため、disabled ではなく aria-disabled にする。 */}
        <Button
          type="submit"
          size="lg"
          aria-disabled={held}
          aria-describedby={told || undefined}
          className={held ? 'opacity-60' : undefined}
        >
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

        <Section
          title="実行の設定・変更範囲"
          note={
            lost && lost.field !== 'target'
              ? `${lost.label}を選び直してください`
              : unfit
                ? '実行先を選び直してください'
                : pathsNote(draft, plan.notes || plan.preparing)
          }
        >
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {/* 登録したプロジェクトの規約は Git の定義で決まり、ここでは選ばない。 */}
            {plan.contexts.length ? (
              <SelectField
                id={fieldId('context')}
                name="context"
                label="規約"
                value={plan.context}
                options={named(plan.contexts, plan.environments.length ? '作業環境に合わせる' : undefined)}
                onChange={(context) => edit({ context })}
              />
            ) : null}
            {plan.backends.length ? (
              <SelectField
                id={fieldId('backend')}
                name="backend"
                label="実行先"
                value={plan.backend}
                options={keepLost(
                  plan.backend,
                  plan.backends.map((name): Option => {
                    const usable = !look.preview || takesPack(look.preview, name);
                    const label = backendLabel(catalog, name);
                    return [name, usable ? label : `${label}（補助ファイルを渡せません）`];
                  }),
                )}
                invalid={problem?.field === 'backend'}
                describedBy={problem?.field === 'backend' ? errorId : undefined}
                onChange={(backend) => edit({ backend })}
              />
            ) : null}
            {plan.environments.length || plan.environment ? (
              <SelectField
                id={fieldId('environment')}
                name="environment"
                label="作業環境"
                value={plan.environment}
                options={keepLost(
                  plan.environment,
                  named(plan.environments, plan.environments.length ? '自動選択' : '指定しない'),
                )}
                invalid={problem?.field === 'environment'}
                describedBy={problem?.field === 'environment' ? errorId : undefined}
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
                placeholder={
                  (plan.registered?.scope ?? catalog.projects[plan.project]?.allowed_paths)?.join('\n') ||
                  '例: src/stock.mjs'
                }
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
          {surveyed !== null ? (
            <ProjectSurvey
              // 前の対象や実行先の結果を、選び直した後の結果として残さない。
              key={surveyPath(plan.project, surveyed, plan.backend)}
              api={api}
              project={plan.project}
              target={surveyed}
              backend={plan.backend}
              environments={entry !== undefined || plan.environments.length > 0}
            />
          ) : null}
          {plan.project && !entry ? (
            <ContextPreview
              api={api}
              project={plan.project}
              context={plan.context}
              orchestrated={orchestrated}
            />
          ) : null}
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
