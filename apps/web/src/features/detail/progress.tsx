'use client';

import { Check, Copy, Layers } from 'lucide-react';
import { say } from '@/lib/locale';
import { approvesOnPull, publishUnconfirmed, reviewsPull } from '@/lib/publication';
import { nameOf, WORKING } from './labels';
import {
  consulting,
  environmentOf,
  type Fact,
  fixedFacts,
  joined,
  list,
  pipeline,
  preparing,
  provisionalRules,
  provisionalRulesNote,
  running,
  sentences,
  short,
  taskStatus,
  written,
} from './model';
import { Callout, Facts, Fold, Hint, linkStyle, Prose, Subheading } from './parts';
import type { TaskView } from './types';

const hasSteps = (t: TaskView): boolean => !consulting(t) && !preparing(t);

/** 自動で進んでいる間だけ、今の作業を短く示す。工程の全体は「進み方と実行条件」にある。 */
export function Working({ task: t }: { task: TaskView }) {
  // PR への反映と、公開の結果が不明な間は、専用の案内が今の状況を示す。
  const told = t.state === 'publishing' && (approvesOnPull(t) || publishUnconfirmed(t));
  if (!running(t) || told || reviewsPull(t)) return null;
  const steps = hasSteps(t) ? pipeline(t) : [];
  const at = steps.findIndex(({ status }) => status === 'current');
  const title =
    t.state === 'queued'
      ? say('実行待ちです', 'Waiting to run')
      : t.state === 'running'
        ? nameOf(WORKING, t.stage, say('処理を進めています', 'Working on it'))
        : taskStatus(t).label;
  const step =
    at < 0
      ? ''
      : say(
          `工程 ${at + 1} / ${steps.length}（${steps[at].label}）。`,
          `Step ${at + 1} of ${steps.length} (${steps[at].label}).`,
        );
  return (
    <Callout tone="active" title={title}>
      <Prose>
        {sentences(step, say('画面を閉じても処理は続きます。', 'Work continues even if you close this page.'))}
      </Prose>
    </Callout>
  );
}

function Steps({ task: t }: { task: TaskView }) {
  return (
    <ol aria-label={say('進行状況', 'Progress')} className="flex flex-wrap gap-x-6 gap-y-2 py-1 text-sm">
      {pipeline(t).map((step, index) => (
        <li
          key={step.id}
          aria-current={step.status === 'current' ? 'step' : undefined}
          className={`inline-flex items-center gap-2 ${step.status === 'current' ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
        >
          <span
            aria-hidden="true"
            className={`inline-flex size-5 items-center justify-center rounded-full border text-xs ${
              step.status === 'current'
                ? 'border-primary bg-primary text-primary-foreground'
                : step.status === 'done'
                  ? 'border-success text-success'
                  : 'border-border'
            }`}
          >
            {step.status === 'done' ? <Check className="size-3" /> : index + 1}
          </span>
          {step.label}
          {/* 英語では、工程の名前と状態が 1 語につながって読まれないように区切る。 */}
          <span className="sr-only">{say(step.state, `: ${step.state}`)}</span>
        </li>
      ))}
    </ol>
  );
}

function place(t: TaskView): string {
  if (t.definition && !t.input.target) return say('作業先なし', 'No repository');
  const parts = [t.input.target, t.notes_only ? say('資料のみ', 'Documents only') : t.branch, short(t.base)];
  return parts.filter(Boolean).join(' · ');
}

/** 候補から選ぶ段階では、記録に仮に入っている先頭の候補を、決まった環境として示さない。 */
function environmentName(t: TaskView): string {
  const environment = environmentOf(t);
  if (!environment || environment.name) return environment?.name ?? '';
  const candidates = joined(list(environment.survey?.candidates));
  return candidates
    ? say(`未選択（候補: ${candidates}）`, `Not selected (candidates: ${candidates})`)
    : say('未選択', 'Not selected');
}

function conditionFacts(t: TaskView, backend: string): Fact[] {
  const reading = say(
    '資料を確認し、読み取り専用で回答や提案を作成します。',
    'Looks through the material with read-only access and prepares an answer or a plan.',
  );
  return written([
    [say('作業対象と基準版', 'Repository and base version'), place(t)],
    [say('実行先', 'Backend'), backend],
    [say('作業環境', 'Environment'), environmentName(t)],
    [
      say('自動修正', 'Automatic fixes'),
      t.reworks > 0 ? say(`${t.reworks} / ${t.max_reworks} 回`, `${t.reworks} of ${t.max_reworks}`) : '',
    ],
    [say('進め方', 'Approach'), consulting(t) ? t.route_reason || reading : ''],
  ]);
}

/** 判断や成果を読むだけなら要らない、工程と実行の条件。どのタブからも開けるよう、本文の後に置く。 */
export function Conditions({
  task: t,
  backend,
  copyId,
  openContext,
}: {
  task: TaskView;
  backend: string;
  copyId: () => void;
  openContext: () => void;
}) {
  const fixed = fixedFacts(t);
  // 登録したプロジェクトの規約は 1 つで、名前はプロジェクトと同じになる。
  const rules = t.definition ? '' : t.input.context;
  const provisional = provisionalRules(t);
  const view = provisional
    ? say('仮の規約を見る', 'View the provisional rules')
    : say('固定した規約を見る', 'View the pinned rules');
  const id = short(t.id);
  return (
    <div className="border-t border-border">
      <Fold summary={say('進み方と実行条件', 'Progress and run conditions')}>
        {hasSteps(t) && <Steps task={t} />}
        <Facts rows={conditionFacts(t, backend)} />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <button type="button" onClick={openContext} className={linkStyle}>
            <Layers aria-hidden="true" className="size-3.5 shrink-0" />
            {rules ? say(`${view}（${rules}）`, `${view} (${rules})`) : view}
          </button>
          <button type="button" onClick={copyId} className={linkStyle}>
            <Copy aria-hidden="true" className="size-3.5 shrink-0" />
            {say(`依頼の ID をコピー（${id}）`, `Copy the task ID (${id})`)}
          </button>
        </div>
        {provisional && <Hint>{provisionalRulesNote()}</Hint>}
        {fixed.length > 0 && (
          <>
            <Subheading>{say('受付時に固定した内容', 'Pinned when the task was accepted')}</Subheading>
            <Facts rows={fixed} />
            <Hint>
              {say(
                '受付の後に Git が更新されても、この依頼は上に示した版を使い続けます。',
                'Even if Git is updated after the task was accepted, this task keeps using the versions shown above.',
              )}
            </Hint>
          </>
        )}
      </Fold>
    </div>
  );
}
