'use client';

import { Check, Copy, Layers } from 'lucide-react';
import { approvesOnPull, publishUnconfirmed, reviewsPull } from '@/lib/publication';
import { nameOf, WORKING } from './labels';
import { consulting, type Fact, fixedFacts, pipeline, preparing, running, short, taskStatus } from './model';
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
      ? '実行待ちです'
      : t.state === 'running'
        ? nameOf(WORKING, t.stage, '処理を進めています')
        : taskStatus(t).label;
  return (
    <Callout tone="active" title={title}>
      <Prose>
        {at < 0 ? '' : `工程 ${at + 1} / ${steps.length}（${steps[at].label}）。`}
        画面を閉じても処理は続きます。
      </Prose>
    </Callout>
  );
}

function Steps({ task: t }: { task: TaskView }) {
  return (
    <ol aria-label="進行状況" className="flex flex-wrap gap-x-6 gap-y-2 py-1 text-sm">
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
          <span className="sr-only">{step.state}</span>
        </li>
      ))}
    </ol>
  );
}

function place(t: TaskView): string {
  if (t.definition && !t.input.target) return '作業先なし';
  const parts = [t.input.target, t.notes_only ? '資料のみ' : t.branch, short(t.base)];
  return parts.filter(Boolean).join(' · ');
}

function conditionFacts(t: TaskView, backend: string): Fact[] {
  const rows: Fact[] = [
    ['作業対象と基準版', place(t)],
    ['実行先', [backend, t.environment?.name].filter(Boolean).join(' · ')],
    ['自動修正', t.reworks > 0 ? `${t.reworks} / ${t.max_reworks} 回` : ''],
    ['進め方', consulting(t) ? t.route_reason || '資料を確認し、読み取り専用で回答や提案を作成します。' : ''],
  ];
  return rows.filter(([, value]) => value !== '');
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
  return (
    <div className="border-t border-border">
      <Fold summary="進み方と実行条件">
        {hasSteps(t) && <Steps task={t} />}
        <Facts rows={conditionFacts(t, backend)} />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <button type="button" onClick={openContext} className={linkStyle}>
            <Layers aria-hidden="true" className="size-3.5 shrink-0" />
            {/* 登録したプロジェクトの規約は 1 つで、名前はプロジェクトと同じになる。 */}
            固定した規約を見る{t.definition ? '' : `（${t.input.context}）`}
          </button>
          <button type="button" onClick={copyId} className={linkStyle}>
            <Copy aria-hidden="true" className="size-3.5 shrink-0" />
            依頼の ID をコピー（{short(t.id)}）
          </button>
        </div>
        {fixed.length > 0 && (
          <>
            <Subheading>受付時に固定した内容</Subheading>
            <Facts rows={fixed} />
            <Hint>受付の後に Git が更新されても、この依頼は上に示した版を使い続けます。</Hint>
          </>
        )}
      </Fold>
    </div>
  );
}
