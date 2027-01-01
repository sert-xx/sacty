'use client';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Inbox } from '@sacty/contracts/automation';
import { Button } from '@/components/ui/button';
import { say, read, type Text } from '@/lib/locale';
import { projectNames, projectLabel, registration } from '@/lib/projects';
import type { NewTaskProps } from '../create';
import { useProject } from '../create/use-project';
import { card, columns, PickOne, failure } from './shared';
import { JiraForm, ChooseTarget } from './jira';
import { RulesForm } from './form';
import { RuleList } from './rules';

export function Automation({
  api,
  catalog,
  initialProject,
  onCreated: select,
  notify,
  onCancel,
  mode,
}: NewTaskProps & { mode: 'jira' | 'rules' }) {
  const names = projectNames(catalog);
  const [project, setProject] = useState(
    initialProject && names.includes(initialProject) ? initialProject : names.length === 1 ? names[0] : '',
  );
  const [target, setTarget] = useState('');
  const [inbox, setInbox] = useState<Inbox>();
  const [problem, setProblem] = useState<Text | string>();
  const [busy, setBusy] = useState(false);
  const stamp = useRef(0);
  const running = useRef(false);
  const registered = registration(catalog, project);
  const lookup = useProject(api, registered ? project : '', { project: '' });
  const targets = Object.keys(lookup.preview?.definition.targets ?? {});
  const chosen = target && targets.includes(target) ? target : undefined;
  const sites = inbox?.sites.filter((s) => s.projects.includes(project)) ?? [];
  const where = { project, target: chosen, sites };
  const active = useRef(false);
  const common = {
    api,
    busy,
    run,
    select: (id: string) => {
      if (active.current) select(id);
    },
    onCancel,
    where,
    choices: inbox?.choices ?? [],
  };
  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    const id = ++stamp.current;
    void api
      .get<Inbox>('/api/inbox', { signal: controller.signal })
      .then((data) => {
        if (stamp.current === id) setInbox(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted && id === stamp.current) setProblem(failure(error));
      });
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [api]);
  function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(undefined);
    const id = ++stamp.current;
    void action()
      .catch((error) => {
        if (id === stamp.current) setProblem(failure(error));
      })
      .then(async () => {
        if (!active.current || stamp.current !== id) return;
        const latest = await api.get<Inbox>('/api/inbox');
        if (id === stamp.current) setInbox(latest);
      })
      .catch((error) => {
        if (id === stamp.current) setProblem(failure(error));
      })
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  }
  return (
    <div className="@container min-w-0 space-y-4">
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">
            {mode === 'jira'
              ? say('Jira から依頼', 'Import from Jira')
              : say('自動受付と定期実行', 'Intake and schedules')}
          </h2>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run(async () => {})}>
            <RefreshCw />
            {say('状態を更新', 'Refresh status')}
          </Button>
        </div>
        <fieldset disabled={busy} className={columns}>
          <PickOne
            label={say('プロジェクト', 'Project')}
            value={project}
            onChange={(v) => {
              setProject(v);
              setTarget('');
              setProblem(undefined);
            }}
          >
            <option value="">{say('選択してください', 'Select a project')}</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {projectLabel(catalog, n)}
              </option>
            ))}
          </PickOne>
          {targets.length > 0 && (
            <PickOne label={say('リポジトリ', 'Repository')} value={chosen ?? ''} onChange={setTarget}>
              <option value="">{say('自動選択（複数なら確認）', 'Automatic (ask if ambiguous)')}</option>
              {targets.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </PickOne>
          )}
        </fieldset>
        {lookup.loading && <p role="status">{say('対象を確認中…', 'Reading repositories…')}</p>}
        {lookup.error && (
          <p role="alert">
            {lookup.error}{' '}
            <Button variant="outline" size="sm" onClick={lookup.reload}>
              {say('再読込', 'Retry')}
            </Button>
          </p>
        )}
        {busy && <p role="status">{say('処理中…', 'Working…')}</p>}
        {problem && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {read(problem)}
          </p>
        )}
        {inbox?.errors?.map((e) => (
          <p key={e} role="alert">
            {e}
          </p>
        ))}
      </div>
      {inbox && project && (!registered || lookup.preview) && (
        <>
          <ChooseTarget {...common} preview={lookup.preview} />
          {mode === 'jira' ? (
            <JiraForm key={project + ':' + chosen} {...common} />
          ) : (
            <div className="grid min-w-0 items-start gap-5 @3xl:grid-cols-2">
              <RulesForm key={project + ':' + chosen} {...common} notify={notify} />
              <RuleList {...common} rules={inbox.rules.filter((r) => r.subscription.project === project)} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
