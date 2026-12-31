'use client';

import { lookup } from '@/lib/lookup';
import { BASES, nameOf, REPAIR_FROM, TRENDS, USES, VERDICT_TONES, VERDICTS } from './labels';
import {
  behaviorStatus,
  conclusive,
  currentOperation,
  findingSummary,
  judgmentWait,
  list,
  observations,
  pastDecisions,
  type ReportGroup,
  reportGroups,
  sampleText,
  short,
} from './model';
import {
  Code,
  Facts,
  Fold,
  Hint,
  ProofRow,
  Prose,
  Section,
  StatusText,
  Subheading,
  TextButton,
  useNavigation,
} from './parts';
import type { BehaviorView, DetailView, JudgmentView, ReportsView } from './types';

function VerdictRow({ judgment, wait }: { judgment?: JudgmentView; wait: string }) {
  const verdict = judgment?.verdict ?? 'pending';
  return (
    <ProofRow
      name="総合判断"
      tone={lookup(VERDICT_TONES, verdict) ?? 'idle'}
      label={nameOf(VERDICTS, verdict, '未判定')}
    >
      {judgment?.action ?? wait}
    </ProofRow>
  );
}

// 概要に置く短い表示。指摘ごとの採否と根拠は「検証・判断」で確認する。
export function JudgmentSummary({ view }: { view: DetailView }) {
  const { task: t, judgment: j } = view;
  const observed = observations(t);
  const operation = currentOperation(view);
  return (
    <>
      <ProofRow
        name="観測"
        tone={observed.received === observed.total ? 'active' : 'idle'}
        label={`${observed.received} / ${observed.total} 受領`}
      >
        {findingSummary(j, judgmentWait(t))}
      </ProofRow>
      {operation && (
        <ProofRow name="操作の比較" tone={operation.tone} label={operation.label}>
          {operation.text}
        </ProofRow>
      )}
      <VerdictRow judgment={j} wait={judgmentWait(t)} />
    </>
  );
}

export function Corrections({ judgment, title = '採用した修正' }: { judgment: JudgmentView; title?: string }) {
  const corrections = list(judgment.corrections);
  if (!corrections.length) return null;
  return (
    <>
      <Subheading>{title}</Subheading>
      {corrections.map((correction, index) => (
        <Fold
          key={`${index}:${correction.expected}`}
          open
          summary={
            <>
              <span className="mr-2 font-medium">修正 {index + 1}</span>
              {correction.expected}
            </>
          }
        >
          <Facts
            rows={[
              ['問題例', correction.example],
              ['必要な結果', correction.expected],
              ['根拠', [nameOf(BASES, correction.basis), correction.source].filter(Boolean).join('　')],
              ['元の指摘', list(correction.refs).join('、') || '統括の発見'],
            ]}
          />
        </Fold>
      ))}
    </>
  );
}

export function ReportGroups({ groups }: { groups: readonly ReportGroup[] }) {
  return groups.map((group) => (
    <div key={group.lens} className="border-b border-border last:border-b-0">
      <ProofRow
        name={group.label}
        tone={group.received ? 'active' : 'idle'}
        label={group.received ? '受領' : '未着'}
      >
        {group.summary}
      </ProofRow>
      {group.rows.length > 0 && (
        <div className="pb-2 sm:pl-4">
          {group.rows.map((row) => (
            <Fold
              key={row.ref}
              open={!row.settled}
              summary={
                <span className="flex flex-wrap items-start gap-x-3 gap-y-0.5">
                  <StatusText tone={row.tone}>{row.label}</StatusText>
                  <span className="min-w-0 flex-1 basis-48">{row.fact}</span>
                </span>
              }
            >
              <Facts rows={row.details} />
              <p className="text-muted-foreground">
                <Code>{[row.place, row.ref].filter(Boolean).join(' · ')}</Code>
              </p>
            </Fold>
          ))}
        </div>
      )}
    </div>
  ));
}

function Dispositions({
  reports,
  judgment,
  current,
}: {
  reports: ReportsView | null | undefined;
  judgment: JudgmentView | undefined;
  current: boolean;
}) {
  return (
    <>
      {judgment?.verdict === 'change' && judgment.repair_from && (
        <ProofRow
          name="修正の起点"
          tone="active"
          label={nameOf(REPAIR_FROM, judgment.repair_from, '確認できず')}
        >
          この版から修正します
        </ProofRow>
      )}
      {judgment?.reconsider && (
        <ProofRow name="再検討" tone="active" label="引用">
          {judgment.reconsider}
        </ProofRow>
      )}
      {judgment && <Corrections judgment={judgment} />}
      <Subheading>観点ごとの報告と採否</Subheading>
      <ReportGroups groups={reportGroups(reports, judgment, current)} />
    </>
  );
}

function Operation({
  view,
  run,
  label,
  current,
}: {
  view: DetailView;
  run: BehaviorView;
  label: string;
  current: BehaviorView | undefined;
}) {
  const live = run === current;
  const status = behaviorStatus(run);
  const trend = nameOf(TRENDS, run.trend);
  const repeated = Boolean(current && !live && run.input && run.probe_id && run.probe_id === current.probe_id);
  const trace = live ? list(view.watched_values) : [];
  const changes = list(run.id ? view.behavior_differences?.[run.id] : undefined);
  const ruling = live ? list(view.judgment?.responses).find((r) => r.ref === 'comparison-1') : undefined;
  return (
    <Fold
      open={live}
      summary={
        <span className="flex flex-wrap items-start gap-x-3 gap-y-0.5">
          <span className="font-medium">{label}</span>
          <StatusText tone={status.tone}>{status.label}</StatusText>
          <span className="min-w-0 flex-1 basis-48">{repeated ? trend || '同じ操作の記録' : run.summary}</span>
        </span>
      }
    >
      {!live && !repeated && trend && <Prose>{trend}</Prose>}
      {trace.length > 0 && (
        <>
          <Subheading>修正した値の推移（初回から順に）</Subheading>
          {trace.map((row, index) => (
            <p key={`${index}:${row}`}>
              <Code>{row}</Code>
            </p>
          ))}
        </>
      )}
      {changes.map((row, index) => (
        <p key={`${index}:${row}`}>
          <Code>{row}</Code>
        </p>
      ))}
      {ruling && (
        <Facts
          rows={[
            ['統括の判断', ruling.use === 'dismiss' ? '追加修正なし' : nameOf(USES, ruling.use, '未判断')],
            ['判断の理由', ruling.reason],
          ]}
        />
      )}
      {run.input && (
        <Fold summary="入力と、変更前後の出力を表示">
          <dl className="space-y-2 text-sm">
            {(
              [
                ['入力', run.input],
                ['原版の出力', sampleText(run.before)],
                ['候補の出力', sampleText(run.after)],
              ] as const
            ).map(([name, value]) => (
              <div key={name}>
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="whitespace-pre-wrap">
                  <Code>{value === '' ? '（空文字）' : value}</Code>
                </dd>
              </div>
            ))}
          </dl>
        </Fold>
      )}
      <Hint>
        {conclusive(run)
          ? 'この入力では原版と候補で各2回の結果が安定しました。他の操作はこの比較では未測定です。'
          : 'この比較では動作を確認できていません。'}{' '}
        差分 {short(run.digest)}
      </Hint>
    </Fold>
  );
}

function Operations({ view }: { view: DetailView }) {
  const history = list(view.task.behavior);
  const summary = currentOperation(view);
  if (!history.length && !summary) return null;
  const current = history.find((run) => run.id === view.current_behavior_id);
  return (
    <Section title="変更前後の動作の比較">
      {summary && (
        <ProofRow name="今の候補" tone={summary.tone} label={summary.label}>
          {summary.text}
        </ProofRow>
      )}
      {history
        .map((run, index) => (
          <Operation
            key={run.id ?? index}
            view={view}
            run={run}
            label={run === current ? '現在' : `過去 ${index + 1} 回目`}
            current={current}
          />
        ))
        .reverse()}
    </Section>
  );
}

export function JudgmentPanel({ view, title }: { view: DetailView; title: string }) {
  const { task: t, judgment: j } = view;
  return (
    <>
      <Section title={title}>
        <VerdictRow judgment={j} wait={judgmentWait(t)} />
        <ProofRow name="指摘の扱い" tone={j ? 'active' : 'idle'} label={j ? '照合済み' : '判断前'}>
          {findingSummary(j, judgmentWait(t))}
        </ProofRow>
        <Hint>各観点の報告は判断の参考です。実行を記録した検証は、上の検証コマンドで確認できます。</Hint>
        <Dispositions
          // 判断に使った報告を示す。判断の後に届いた報告と混ぜない。
          reports={j ? (list(t.decisions).at(-1)?.reports ?? t.reports) : t.reports}
          judgment={j}
          current
        />
      </Section>
      <Operations view={view} />
    </>
  );
}

export function PastDecisions({ view }: { view: DetailView }) {
  const { openRecord } = useNavigation();
  const past = pastDecisions(view);
  if (!past.length) return null;
  return (
    <Section title="これまでの判断" count={past.length}>
      {past.map(({ number, record }) => (
        <Fold
          key={record.id}
          summary={
            <span className="flex flex-wrap items-start gap-x-3 gap-y-0.5">
              <span className="font-medium">判断 {number}</span>
              <StatusText tone={lookup(VERDICT_TONES, record.judgment.verdict) ?? 'idle'}>
                {nameOf(VERDICTS, record.judgment.verdict, '未判定')}
              </StatusText>
              <span className="text-muted-foreground">
                差分 {short(record.digest)} ·{' '}
                {record.conditions_revision ? `条件 r${record.conditions_revision}` : '当初の条件'}
              </span>
            </span>
          }
        >
          <Prose>{record.judgment.action}</Prose>
          <TextButton onClick={() => openRecord(`decision-${number}`)}>当時の条件・原文・差分を見る</TextButton>
          <Dispositions reports={record.reports} judgment={record.judgment} current={false} />
        </Fold>
      ))}
    </Section>
  );
}
