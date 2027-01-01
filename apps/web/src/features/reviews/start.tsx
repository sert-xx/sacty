'use client';
import { GitPullRequest } from 'lucide-react';
import { useState, useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { say, text, read, type Text } from '@/lib/locale';
import { projectLabel, projectNames, registration } from '@/lib/projects';
import type { Task } from '@/lib/types';
import type { RepositoryHealth } from '@sacty/contracts/reviews';
import type { NewTaskProps } from '../create';
import { Field, selectClass } from '../create/fields';
import { useProject } from '../create/use-project';

export function StartReview({ api, catalog, initialProject, onCreated, onCancel, notify }: NewTaskProps) {
  const names = projectNames(catalog);
  const id = useId();
  const [project, setProject] = useState(
    initialProject && names.includes(initialProject) ? initialProject : names.length === 1 ? names[0] : '',
  );
  const [url, setUrl] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<RepositoryHealth>();
  const [failure, setFailure] = useState<Text | string>();
  const registered = registration(catalog, project);
  const look = useProject(api, registered ? project : '', { project: '' });
  const targets = Object.keys(look.preview?.definition.targets ?? {});
  const selected = targets.length === 1 ? targets[0] : target;
  const valid = !!project && !busy && (!registered || !!look.preview);
  function clear() {
    setHealth(undefined);
    setFailure(undefined);
  }
  async function request(test: boolean) {
    if (!valid) return;
    setBusy(true);
    clear();
    try {
      if (test) {
        const extra = selected ? '?target=' + encodeURIComponent(selected) : '';
        setHealth(
          await api.get<RepositoryHealth>('/api/projects/' + encodeURIComponent(project) + '/github' + extra),
        );
        return;
      }
      const task = await api.post<Task>('/api/reviews', {
        project,
        target: selected || undefined,
        url: url.trim(),
        preview: look.preview?.preview,
      });
      notify(
        task.external_review
          ? text('レビュー履歴を開きます。', 'Opening the review history.')
          : text('この PR を作成した依頼を開きます。', 'Opening the request that created this PR.'),
      );
      onCreated(task.id);
    } catch (error) {
      setFailure(
        error instanceof ApiError
          ? error.text
          : text('接続と登録内容を確認してください。', 'Check your connection and project settings.'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="max-w-2xl space-y-5 rounded-xl border bg-card p-5 text-sm shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void request(false);
      }}
    >
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <GitPullRequest className="size-5 text-primary" />
        {say('プルリクエストを確認', 'Review a pull request')}
      </h2>
      <p className="text-muted-foreground">
        {say(
          '登録済みのリポジトリで差分と議論を読みます。投稿や修正は結果を確認してから選べます。履歴がある場合は同じ依頼を開きます。',
          'Read the changes and discussion in a configured repository. Choose what to post or fix after reviewing the results. Existing requests reopen in place.',
        )}
      </p>
      <Field id={id + 'p'} label={say('プロジェクト', 'Project')}>
        <select
          className={selectClass}
          id={id + 'p'}
          disabled={busy}
          required
          value={project}
          onChange={(e) => {
            setProject(e.target.value);
            setTarget('');
            clear();
          }}
        >
          <option value="">{say('選択してください', 'Select a project')}</option>
          {names.map((name) => (
            <option key={name} value={name}>
              {projectLabel(catalog, name)}
            </option>
          ))}
        </select>
      </Field>
      {look.loading && <p role="status">{say('対象を確認中…', 'Reading repositories…')}</p>}
      {look.error && (
        <p role="alert">
          {look.error}{' '}
          <Button type="button" variant="outline" size="sm" onClick={look.reload}>
            {say('再読込', 'Retry')}
          </Button>
        </p>
      )}
      {look.preview && (
        <Field id={id + 't'} label={say('リポジトリ', 'Repository')}>
          <select
            className={selectClass}
            id={id + 't'}
            disabled={busy}
            value={selected}
            onChange={(e) => {
              setTarget(e.target.value);
              clear();
            }}
          >
            {targets.length !== 1 && <option value="">{say('URL から特定', 'Match the URL')}</option>}
            {targets.map((name) => (
              <option key={name} value={name}>
                {name} · {look.preview?.definition.targets[name].repository}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!valid || (!!registered && !selected)}
          onClick={() => void request(true)}
        >
          {say('GitHub 接続を診断', 'Check GitHub access')}
        </Button>
        {health && (
          <div role="status" className="space-y-1 rounded-md bg-muted p-3 text-xs wrap-anywhere">
            <p>
              {health.url} {health.version}
            </p>
            <p>
              {health.read ? say('読取可', 'Readable') : say('読取未確認', 'Read access unknown')} ·{' '}
              {health.push ? say('書込権限あり', 'Push access reported') : say('パッチのみ', 'Patch only')} ·{' '}
              {health.review === true
                ? say('レビュー可能', 'Reviews available')
                : say('投稿権限は未確認', 'Posting permission unverified')}
            </p>
            {health.advice.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
      </div>
      <Field id={id + 'u'} label={say('PR の URL', 'Pull request URL')}>
        <Input
          id={id + 'u'}
          type="url"
          required
          disabled={busy}
          value={url}
          placeholder="https://github.com/owner/repository/pull/42"
          onChange={(e) => {
            setUrl(e.target.value);
            setFailure(undefined);
          }}
        />
      </Field>
      {failure && (
        <p role="alert" className="text-destructive">
          {read(failure)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!valid || !url.trim()}>
          {busy ? say('確認中…', 'Checking…') : say('レビューを依頼', 'Request review')}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
            {say('キャンセル', 'Cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
