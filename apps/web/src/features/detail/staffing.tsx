'use client';

import { useState } from 'react';
import { ArrowRightLeft, X } from 'lucide-react';
import type { StageOptions, AgentOption } from '@sacty/contracts/staffing';
import { Button } from '@/components/ui/button';
import { say, read, text, type Text } from '@/lib/locale';
import { providerName, recipientNames } from '@/lib/recipients';
import { failure, card, note, PickOne } from '../automation/shared';
import { STAGES, nameOf } from './labels';
import type { TaskDetailProps } from './index';

type Selection = { revision: number; stage: string; provider: string; restart: boolean };

function Price({ agent }: { agent: AgentOption }) {
  const unknown = say('不明', 'Unknown');
  return (
    <div className="space-y-1">
      <span className="font-medium">{agent.model ?? providerName(agent.provider)}</span>
      <div className={note}>
        {recipientNames([agent])}
        {agent.destination && ' · ' + agent.destination}
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">
        {say('入力', 'Input')} {agent.rates?.input ?? unknown} / {say('出力', 'Output')}{' '}
        {agent.rates?.output ?? unknown}
      </div>
    </div>
  );
}

function proposal(revision: number, item: StageOptions): Selection {
  const other = item.choices.find(
    (c) => c.provider !== (item.current ?? item.preferred ?? item.choices[0]?.provider),
  );
  return { revision, stage: item.stage, provider: other?.provider ?? 'auto', restart: false };
}

/** A live poll may replace the evidence behind a selection. Never submit it with a newer revision. */
export function StaffingPanel({ api, detail: { task, staffing }, refresh, notify }: TaskDetailProps) {
  const [plan, setPlan] = useState<Selection>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<Text | string>();
  const first = staffing?.find((r) => r.stage === task.stage) ?? staffing?.[0];
  if (!staffing || !first) return null;
  const open = () => {
    setPlan(proposal(task.revision, first));
    setIssue(undefined);
  };
  const label = say('担当を変更', 'Change agent');
  const assigned = staffing.filter((item) => item.preferred);
  if (!plan)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={open}>
          <ArrowRightLeft aria-hidden="true" className="size-4" />
          {label}
        </Button>
        {assigned.map((a) => (
          <span key={a.stage} className="text-xs text-muted-foreground">
            {nameOf(STAGES, a.stage)} · {providerName(a.preferred!)}
          </span>
        ))}
      </div>
    );
  const item = staffing.find((r) => r.stage === plan.stage);
  const changed = task.revision !== plan.revision || !item;
  const current = item?.current;
  const mayRestart = !!item?.restart && current !== plan.provider && plan.provider !== 'auto';
  const restart = mayRestart && plan.restart;
  const valid =
    !!item &&
    !changed &&
    (restart || plan.provider !== (item.preferred ?? 'auto')) &&
    (plan.provider === 'auto' || item.choices.some((c) => c.provider === plan.provider));
  function apply() {
    if (!plan || !valid || busy) return;
    setBusy(true);
    setIssue(undefined);
    void api
      .post('/api/tasks/' + task.id + '/reassign', {
        stage: plan.stage,
        revision: plan.revision,
        provider: plan.provider,
        when: restart ? 'restart' : 'next',
      })
      .then(() => {
        notify(
          restart
            ? text('旧担当の停止後にやり直します', 'Will restart after the previous workers stop')
            : text('次回の担当を設定しました', 'Agent choice saved for the next run'),
        );
        setPlan(undefined);
        refresh();
      })
      .catch((e) => {
        const message = failure(e);
        setIssue(message);
        notify(message);
        refresh();
      })
      .finally(() => setBusy(false));
  }
  return (
    <section className={card + ' wrap-anywhere'} aria-label={label}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{label}</h3>
        <Button
          variant="ghost"
          size="sm"
          aria-label={say('担当の変更を閉じる', 'Close agent settings')}
          disabled={busy}
          onClick={() => setPlan(undefined)}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
      {changed ? (
        <div role="status" className="space-y-2">
          <p>
            {say(
              '処理が進みました。最新の担当とやり直す範囲を確認してください。',
              'Work has progressed. Check the latest assignments and restart scope.',
            )}
          </p>
          <Button size="sm" variant="outline" onClick={open}>
            {say('現在の状態で選び直す', 'Review latest options')}
          </Button>
        </div>
      ) : (
        <>
          <PickOne
            label={say('担当を替える工程', 'Stage to change')}
            name="stage"
            value={plan.stage}
            onChange={(stage) => {
              const chosen = staffing.find((o) => o.stage === stage);
              if (chosen) setPlan(proposal(task.revision, chosen));
            }}
          >
            {staffing.map((row) => (
              <option key={row.stage} value={row.stage}>
                {nameOf(STAGES, row.stage)}
              </option>
            ))}
          </PickOne>
          <p className={note}>
            {current && (
              <>
                {say('実行中', 'Running')} · {providerName(current)} ·
              </>
            )}
            {say('次回の設定', 'Next run')} ·{' '}
            {item.preferred ? providerName(item.preferred) : say('自動選択', 'Automatic')}
          </p>
          <fieldset disabled={busy} className="space-y-2">
            <legend className="mb-2 font-medium">{say('担当と送信先', 'Agent and destination')}</legend>
            {item.choices.map((c) => (
              <label
                key={c.provider}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-checked:border-primary has-checked:bg-primary/5"
              >
                <input
                  type="radio"
                  className="mt-1 accent-primary"
                  name="new-assignee"
                  value={c.provider}
                  checked={c.provider === plan.provider}
                  onChange={() => setPlan({ ...plan, provider: c.provider, restart: false })}
                />
                <Price agent={c} />
              </label>
            ))}
            {item.preferred && (
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="new-assignee"
                  checked={plan.provider === 'auto'}
                  onChange={() => setPlan({ ...plan, provider: 'auto', restart: false })}
                />
                {say('自動選択に戻す', 'Restore automatic selection')}
              </label>
            )}
          </fieldset>
          <p className={note}>
            {say(
              '単価は100万トークン当たりの米ドルです。選んだ工程だけに適用し、利用できない場合は許可済みの別の担当に切り替えます。',
              'Base rates are in USD per million tokens. This choice applies only to this stage. An allowed alternative can take over if needed.',
            )}
          </p>
          {mayRestart && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={restart}
                disabled={busy}
                onChange={(e) => setPlan({ ...plan, restart: e.target.checked })}
              />
              {say('進行中の処理を止めてやり直す', 'Stop and restart work in progress')} ({item.restart})
            </label>
          )}
          <p className={note}>
            {restart
              ? say(
                  'この工程の未確定の作業を破棄します。確定した成果、指摘、承認と費用は残ります。中断分の料金は不明になることがあります。',
                  'Unfinished work in this stage will be discarded. Saved results, feedback, approvals and costs remain. Interrupted usage may be unknown.',
                )
              : say(
                  '今動いている処理は続けます。選んだ工程が次に始まるときから適用します。',
                  'Active work will continue. The choice takes effect the next time this stage starts.',
                )}
          </p>
          <Button type="button" disabled={!valid || busy} onClick={apply}>
            {restart ? say('停止して交代', 'Stop and reassign') : say('次回から適用', 'Apply to next run')}
          </Button>
        </>
      )}
      {issue && (
        <p role="alert" className="text-destructive">
          {read(issue)}
        </p>
      )}
    </section>
  );
}
