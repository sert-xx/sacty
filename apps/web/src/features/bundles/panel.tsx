'use client';
import { useId, useState } from 'react';
import { ArrowRight, ArrowUp, Layers, FileText, CheckCircle2 } from 'lucide-react';
import type { BundleApproval, BundleView, CombinationView, TargetProgress } from '@sacty/contracts/bundles';
import type { Brief } from '@sacty/contracts/policy';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { say, read, type Text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { TaskDetailProps } from '../detail';
import { GitHubLink } from '../detail/parts';
import { STATES } from '../detail/labels';
import { BriefBody } from '../detail/artifact';
import { Field } from '../create/fields';
import { card, note, failure } from '../automation/shared';

export function BundleLink({ detail: { task }, select }: TaskDetailProps) {
  const parent = task.member?.parent;
  if (!parent) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-3 text-sm">
      <Button variant="outline" size="sm" onClick={() => select(parent)}>
        <Layers aria-hidden="true" />
        {say('全体の依頼を開く', 'Open parent task')}
      </Button>
      {task.member?.role === 'reference'
        ? say('参照のみ。変更や PR 作成は行いません。', 'Read only. No changes or PRs.')
        : say(
            '提案の承認、組み合わせ検証、適用順は全体の依頼で確認してください。',
            'Review the plan, combined checks and rollout order on the parent task.',
          )}
    </div>
  );
}

function Progress({ data: t, select }: { data: TargetProgress; select: (id: string) => void }) {
  const state = lookup(STATES, t.state)?.label ?? t.state;
  const status = t.status
    ? lookup(
        {
          open: say('未マージ', 'Open'),
          closed: say('クローズ', 'Closed'),
          merged: say('マージ済み', 'Merged'),
          changed: say('版が変わりました', 'Revision changed'),
        },
        t.status,
      )
    : undefined;
  return (
    <section className="min-w-0 space-y-2 rounded-lg border p-3 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="font-semibold">{t.target}</h4>
          <Badge variant="secondary">
            {t.role === 'change' ? say('変更', 'Change') : say('参照のみ', 'Reference')}
          </Badge>
          <span className={note}>{status ?? state}</span>
          {t.verified && (
            <CheckCircle2
              className="size-4 text-primary"
              aria-label={
                t.role === 'reference'
                  ? say('調査済み', 'Research complete')
                  : say('単体検証済み', 'Verified individually')
              }
            />
          )}
        </div>
        <div className="flex items-center gap-3">
          {t.url && <GitHubLink label={say('PR を見る', 'View PR')} url={t.url} />}
          <Button size="sm" variant="outline" onClick={() => select(t.id)}>
            {t.target} · {say('詳細', 'Details')}
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {say('基準版', 'Base')} <code title={t.base}>{t.base.slice(0, 10)}</code>
        </span>
        {t.head && (
          <span>
            {say('PR の版', 'PR head')} <code title={t.head}>{t.head.slice(0, 10)}</code>
          </span>
        )}
        {t.agent && <span>{t.agent}</span>}
        {t.environment && <span title={t.image}>{t.environment}</span>}
        {t.checks > 0 && (
          <span>
            {say('検証', 'Checks')} {t.checks}
          </span>
        )}
        {!!t.after?.length && (
          <span>
            {say('先行', 'Depends on')} {t.after.join(', ')}
          </span>
        )}
      </div>
      {t.problem && (
        <p role="alert" className="text-destructive">
          {say(t.problem, 'Check the repository status and required checks.')}
        </p>
      )}
      {t.summary && <p>{t.summary}</p>}
      {t.proposal && (
        <details>
          <summary className="cursor-pointer text-sm">{t.proposal.goal}</summary>
          <BriefBody brief={t.proposal} />
        </details>
      )}
    </section>
  );
}
function Proposal({
  brief,
  group,
  busy,
  onApprove,
}: {
  brief: Brief;
  group: BundleView;
  busy: boolean;
  onApprove: (input: Omit<BundleApproval, 'revision'>) => void;
}) {
  const id = useId();
  const [order, setOrder] = useState(group.order);
  const drafts = group.targets.flatMap(({ target, role, proposal }) =>
    role === 'change' && proposal ? [{ target, proposal }] : [],
  );
  const questions = [brief.question, ...group.targets.map((t) => t.proposal?.question)].filter(Boolean);
  const headings = [
    say('契約の変更', 'Contract changes'),
    say('互換性と途中状態', 'Compatibility during rollout'),
    say('適用手順と切り戻し', 'Rollout and rollback'),
  ];
  return (
    <form
      className={card}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const field = (key: string) => String(data.get(key) ?? '').trim();
        const lines = (name: string) =>
          field(name)
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean);
        onApprove({
          order,
          answer: field('answer') || undefined,
          revisions: Object.fromEntries(
            drafts.flatMap(({ target, proposal }) => {
              const prefix = target + '/';
              const edited = {
                ...proposal,
                goal: field(prefix + 'goal'),
                criteria: lines(prefix + 'criteria'),
                approach: lines(prefix + 'approach'),
                excludes: lines(prefix + 'excludes'),
              };
              return JSON.stringify(edited) === JSON.stringify(proposal)
                ? []
                : [[target, { ...edited, parallel: false }]];
            }),
          ),
          brief: {
            ...brief,
            parallel: false,
            goal: field('goal'),
            criteria: lines('criteria'),
            excludes: lines('excludes'),
            approach: headings.map((_, i) => field('step' + i)),
          },
        });
      }}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <h3 className="text-base font-semibold">{say('全体の提案を確認', 'Review the combined plan')}</h3>
        <Field id={id + 'goal'} label={say('目的', 'Goal')}>
          <Input name="goal" id={id + 'goal'} defaultValue={brief.goal} required maxLength={160} />
        </Field>
        <Field
          id={id + 'criteria'}
          label={say('受け入れ条件（1行に1件）', 'Acceptance criteria (one per line)')}
        >
          <Textarea id={id + 'criteria'} name="criteria" defaultValue={brief.criteria.join('\n')} required />
        </Field>
        {headings.map((label, i) => (
          <Field key={i} id={id + i} label={label}>
            <Input
              id={id + i}
              name={'step' + i}
              defaultValue={brief.approach[i] ?? ''}
              required
              maxLength={140}
            />
          </Field>
        ))}
        <Field id={id + 'excludes'} label={say('今回の対象外（1行に1件）', 'Out of scope (one per line)')}>
          <Textarea id={id + 'excludes'} name="excludes" defaultValue={brief.excludes.join('\n')} />
        </Field>
        {drafts.map(({ target, proposal }) => {
          const prefix = target + '/';
          return (
            <details key={target} className="space-y-3 rounded-md border p-3">
              <summary className="cursor-pointer font-medium">
                {target} · {say('個別の提案を編集', 'Edit repository plan')}
              </summary>
              <Field id={id + prefix + 'goal'} label={target + ' · ' + say('目的', 'Goal')}>
                <Input
                  id={id + prefix + 'goal'}
                  name={prefix + 'goal'}
                  defaultValue={proposal.goal}
                  maxLength={160}
                />
              </Field>
              {(
                [
                  ['criteria', say('受け入れ条件（1行に1件）', 'Acceptance criteria (one per line)')],
                  ['approach', say('作業手順（1行に1件）', 'Steps (one per line)')],
                  ['excludes', say('今回の対象外（1行に1件）', 'Out of scope (one per line)')],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} id={id + prefix + key} label={target + ' · ' + label}>
                  <Textarea
                    id={id + prefix + key}
                    name={prefix + key}
                    defaultValue={proposal[key].join('\n')}
                  />
                </Field>
              ))}
            </details>
          );
        })}
        <fieldset className="flex min-w-0 flex-wrap gap-2">
          <legend className="mb-2 font-medium">{say('PR を適用する順番', 'PR merge order')}</legend>
          {order.map((name, i) => (
            <Button
              key={name}
              type="button"
              size="sm"
              variant="outline"
              disabled={!i}
              aria-label={name + ' · ' + say('一つ前に移動', 'Move up')}
              onClick={() => {
                const updated = order.slice();
                updated.splice(i, 1);
                updated.splice(i - 1, 0, name);
                setOrder(updated);
              }}
            >
              {i + 1} · {name}
              {!!i && <ArrowUp aria-hidden="true" />}
            </Button>
          ))}
        </fieldset>
        {questions.length > 0 && (
          <Field id={id + 'answer'} label={say('確認事項への回答', 'Answer the open questions')}>
            <ul className="mb-2 list-inside list-disc">
              {questions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ul>
            <Input name="answer" id={id + 'answer'} required maxLength={800} />
          </Field>
        )}
        <p className={note}>
          {say(
            '承認すると、変更対象ごとに実装と検証を始めます。下書き PR ができても、組み合わせの確認が終わるまでマージを待ってください。',
            'Approval starts implementation and checks per repository. Wait for combined checks before merging any draft PR.',
          )}
        </p>
        <Button type="submit">{say('全体の提案を承認して着手', 'Approve plan and start work')}</Button>
      </fieldset>
    </form>
  );
}

function Combined({
  item: t,
  retry,
  busy,
  cleanup,
}: {
  item: CombinationView;
  retry: () => void;
  busy: boolean;
  cleanup: boolean;
}) {
  const labels = {
    pass: say('合格', 'Passed'),
    fail: say('不合格', 'Failed'),
    waiting: say('版の確定待ち', 'Waiting for revisions'),
    checking: say('検証中', 'Checking'),
    unavailable: say('未確認', 'Unverified'),
    stale: say('版が変わったため無効', 'Outdated'),
  };
  return (
    <div className="space-y-2 rounded-lg border p-3 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{t.name}</strong>
        <span>{t.targets.join(' + ')}</span>
        <span className={note}>
          {t.required ? say('必須', 'Required') : say('任意', 'Optional')} · {t.environment}
        </span>
        <Badge variant={t.status === 'pass' ? 'default' : 'secondary'}>
          {lookup(labels, t.status) ?? t.status}
        </Badge>
        {(cleanup || t.status === 'fail' || t.status === 'unavailable') && (
          <Button disabled={busy} variant="outline" size="sm" onClick={retry}>
            {cleanup ? say('環境の回収を再試行', 'Retry cleanup') : say('この検証を再試行', 'Retry check')}
          </Button>
        )}
      </div>
      <details>
        <summary className="cursor-pointer text-muted-foreground">
          {say('実行内容と対象の版', 'Commands and revisions')}
        </summary>
        {t.checks.map((argv, i) => (
          <pre key={i} className="mt-1 whitespace-pre-wrap">
            {argv.join(' ')}
          </pre>
        ))}
        {t.last && (
          <>
            <p className="mt-1">{t.last.image}</p>
            {t.last.versions.map((v) => (
              <p key={v.target}>
                {v.target} · <code>{v.base}</code>
                {v.digest && (
                  <>
                    {' '}
                    + <code>{v.digest}</code>
                  </>
                )}
              </p>
            ))}
            {t.last.checks.map((check, i) => (
              <pre className="mt-2 whitespace-pre-wrap" key={i}>
                {check.exit} · {check.output}
              </pre>
            ))}
            {t.last.message && <p>{t.last.message}</p>}
          </>
        )}
      </details>
    </div>
  );
}

export function BundlePanel({ api, detail: { task, coordination: group }, select, refresh }: TaskDetailProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Text | string>();
  const bundle = task.bundle;
  if (!bundle || !group) return null;
  function send(path: string, data: object) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    void api
      .post('/api/tasks/' + task.id + '/' + path, { ...data, revision: task.revision })
      .then(() => refresh())
      .catch((e) => setError(failure(e)))
      .finally(() => setBusy(false));
  }
  return (
    <div className="space-y-4 wrap-anywhere">
      <div className={card}>
        <p className="whitespace-pre-wrap">{task.input.request}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <FileText aria-hidden="true" className="size-4" />
            {say('対象別の状況', 'Progress by repository')}
          </h3>
          <span>
            {say('マージ済み', 'Merged')} {group.merged} / {group.order.length}
          </span>
        </div>
        {group.targets.map((t) => (
          <Progress key={t.id} data={t} select={select} />
        ))}
        {bundle.approval && (
          <p>
            {say('適用順', 'Rollout order')} · {group.order.join(' → ')}
          </p>
        )}
        {group.blockers.map((reason, i) => (
          <p key={i} className="text-destructive">
            {reason}
          </p>
        ))}
        {group.next ? (
          <p>
            {say('次に内容と CI を確認する PR', 'Next PR to review with CI')} · {group.next}
          </p>
        ) : (
          bundle.issue && !group.blockers.includes(bundle.issue) && <p>{bundle.issue}</p>
        )}
        {task.problem && (
          <p role="alert">
            {say(
              task.problem.message,
              'The combined request stopped. Check each repository and the combined checks.',
            )}
          </p>
        )}
      </div>
      {task.state === 'proposal' && task.brief && (
        // Reset the editable draft for a new revision, not the progress people are reading.
        <Proposal
          key={task.revision}
          brief={task.brief}
          group={group}
          busy={busy}
          onApprove={(data) => send('bundle-approve', data)}
        />
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {read(error)}
        </p>
      )}
      {bundle.approval && (
        <details className={card}>
          <summary className="cursor-pointer font-medium">
            {say('承認した提案', 'Approved plan')} · {bundle.approval.by.name}
          </summary>
          <BriefBody brief={bundle.approval.brief} />
          {bundle.approval.answer && <p>{bundle.approval.answer}</p>}
        </details>
      )}
      <section className={card}>
        <h3 className="font-semibold">{say('組み合わせ検証', 'Combined checks')}</h3>
        {group.tests.map((t) => (
          <Combined
            key={t.name}
            item={t}
            busy={busy}
            cleanup={task.state === 'blocked' && bundle.pending?.name === t.name}
            retry={() => send('combination-retry', { name: t.name })}
          />
        ))}
      </section>
    </div>
  );
}
