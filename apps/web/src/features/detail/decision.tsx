'use client';

import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { BASES, nameOf, REPAIR_FROM, TRENDS, USES, VERDICT_TONES, VERDICTS } from './labels';
import {
  behaviorStatus,
  conclusive,
  currentOperation,
  findingSummary,
  joined,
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

const verdictName = (verdict: string): string => nameOf(VERDICTS, verdict, say('未判定', 'Not decided yet'));

function VerdictRow({ judgment, wait }: { judgment?: JudgmentView; wait: string }) {
  const verdict = judgment?.verdict ?? 'pending';
  return (
    <ProofRow
      name={say('総合判断', 'Overall decision')}
      tone={lookup(VERDICT_TONES, verdict) ?? 'idle'}
      label={verdictName(verdict)}
    >
      {judgment?.action ?? wait}
    </ProofRow>
  );
}

// 概要に置く短い表示。指摘ごとの採否と根拠は「検証・判断」で確認する。
export function JudgmentSummary({ view }: { view: DetailView }) {
  const { task: t, judgment: j } = view;
  const { received, total } = observations(t);
  const operation = currentOperation(view);
  return (
    <>
      <ProofRow
        name={say('観測', 'Observation')}
        tone={received === total ? 'active' : 'idle'}
        label={say(`${received} / ${total} 受領`, `${received} / ${total} received`)}
      >
        {findingSummary(j, judgmentWait(t))}
      </ProofRow>
      {operation && (
        <ProofRow
          name={say('操作の比較', 'Operation comparison')}
          tone={operation.tone}
          label={operation.label}
        >
          {operation.text}
        </ProofRow>
      )}
      <VerdictRow judgment={j} wait={judgmentWait(t)} />
    </>
  );
}

export function Corrections({
  judgment,
  title = say('採用した修正', 'Accepted fixes'),
}: {
  judgment: JudgmentView;
  title?: string;
}) {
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
              <span className="mr-2 font-medium">{say(`修正 ${index + 1}`, `Fix ${index + 1}`)}</span>
              {correction.expected}
            </>
          }
        >
          <Facts
            rows={[
              [say('問題例', 'Example of the issue'), correction.example],
              [say('必要な結果', 'Required result'), correction.expected],
              [
                say('根拠', 'Basis'),
                [nameOf(BASES, correction.basis), correction.source].filter(Boolean).join(say('　', ': ')),
              ],
              [
                say('元の指摘', 'Original findings'),
                joined(list(correction.refs)) || say('統括の発見', 'Found in the overall decision'),
              ],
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
        label={group.received ? say('受領', 'Received') : say('未着', 'Not received')}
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
          name={say('修正の起点', 'Starting point for the fix')}
          tone="active"
          label={nameOf(REPAIR_FROM, judgment.repair_from, say('確認できず', 'Could not confirm'))}
        >
          {say('この版から修正します', 'The fix starts from this version')}
        </ProofRow>
      )}
      {judgment?.reconsider && (
        <ProofRow name={say('再検討', 'Reconsidered')} tone="active" label={say('引用', 'Quote')}>
          {judgment.reconsider}
        </ProofRow>
      )}
      {judgment && <Corrections judgment={judgment} />}
      <Subheading>{say('観点ごとの報告と採否', 'Reports and responses by perspective')}</Subheading>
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
          <span className="min-w-0 flex-1 basis-48">
            {repeated ? trend || say('同じ操作の記録', 'Record of the same operation') : run.summary}
          </span>
        </span>
      }
    >
      {!live && !repeated && trend && <Prose>{trend}</Prose>}
      {trace.length > 0 && (
        <>
          <Subheading>
            {say('修正した値の推移（初回から順に）', 'History of the value being fixed (from the first run)')}
          </Subheading>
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
            [
              say('統括の判断', 'Overall decision'),
              ruling.use === 'dismiss'
                ? say('追加修正なし', 'No further changes')
                : nameOf(USES, ruling.use, say('未判断', 'Not decided')),
            ],
            [say('判断の理由', 'Reason for the decision'), ruling.reason],
          ]}
        />
      )}
      {run.input && (
        <Fold
          summary={say(
            '入力と、変更前後の出力を表示',
            'Show the input and the output before and after the change',
          )}
        >
          <dl className="space-y-2 text-sm">
            {(
              [
                ['input', say('入力', 'Input'), run.input],
                ['before', say('原版の出力', 'Output of the original version'), sampleText(run.before)],
                ['after', say('候補の出力', 'Output of the candidate'), sampleText(run.after)],
              ] as const
            ).map(([id, name, value]) => (
              <div key={id}>
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="whitespace-pre-wrap">
                  <Code>{value === '' ? say('（空文字）', '(empty string)') : value}</Code>
                </dd>
              </div>
            ))}
          </dl>
        </Fold>
      )}
      <Hint>
        {conclusive(run)
          ? say(
              'この入力では原版と候補で各2回の結果が安定しました。他の操作はこの比較では未測定です。',
              'With this input, the original version and the candidate each gave stable results in two runs. Other operations were not measured in this comparison.',
            )
          : say(
              'この比較では動作を確認できていません。',
              'This comparison could not confirm the behavior.',
            )}{' '}
        {say('差分', 'Diff')} {short(run.digest)}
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
    <Section title={say('変更前後の動作の比較', 'Behavior before and after the change')}>
      {summary && (
        <ProofRow name={say('今の候補', 'Current candidate')} tone={summary.tone} label={summary.label}>
          {summary.text}
        </ProofRow>
      )}
      {history
        .map((run, index) => (
          <Operation
            key={run.id ?? index}
            view={view}
            run={run}
            label={
              run === current ? say('現在', 'Current') : say(`過去 ${index + 1} 回目`, `Past run ${index + 1}`)
            }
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
        <ProofRow
          name={say('指摘の扱い', 'Handling of findings')}
          tone={j ? 'active' : 'idle'}
          label={j ? say('照合済み', 'Cross-checked') : say('判断前', 'Awaiting decision')}
        >
          {findingSummary(j, judgmentWait(t))}
        </ProofRow>
        <Hint>
          {say(
            '各観点の報告は判断の参考です。実行を記録した検証は、上の検証コマンドで確認できます。',
            'Reports from each perspective are input for the decision. Recorded check runs are listed under “Verification commands” above.',
          )}
        </Hint>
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
    <Section title={say('これまでの判断', 'Past decisions')} count={past.length}>
      {past.map(({ number, record }) => (
        <Fold
          key={record.id}
          summary={
            <span className="flex flex-wrap items-start gap-x-3 gap-y-0.5">
              <span className="font-medium">{say(`判断 ${number}`, `Decision ${number}`)}</span>
              <StatusText tone={lookup(VERDICT_TONES, record.judgment.verdict) ?? 'idle'}>
                {verdictName(record.judgment.verdict)}
              </StatusText>
              <span className="text-muted-foreground">
                {say('差分', 'Diff')} {short(record.digest)} ·{' '}
                {record.conditions_revision
                  ? say(`条件 r${record.conditions_revision}`, `Criteria r${record.conditions_revision}`)
                  : say('当初の条件', 'Original criteria')}
              </span>
            </span>
          }
        >
          <Prose>{record.judgment.action}</Prose>
          <TextButton onClick={() => openRecord(`decision-${number}`)}>
            {say('当時の条件・原文・差分を見る', 'View the criteria, original text, and diff from that time')}
          </TextButton>
          <Dispositions reports={record.reports} judgment={record.judgment} current={false} />
        </Fold>
      ))}
    </Section>
  );
}
