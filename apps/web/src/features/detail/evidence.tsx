'use client';

import { amount } from '@/features/actions/labels';
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { TestEdits } from './cautions';
import { usageFacts } from './cost';
import { JudgmentPanel, JudgmentSummary, PastDecisions } from './decision';
import { LENSES, nameOf, VERDICT_TONES, VERDICTS } from './labels';
import { checkStatus, type Fact, joined, list, managed, short, testFiles } from './model';
import {
  Callout,
  Code,
  Facts,
  Fold,
  Log,
  ProofRow,
  Prose,
  Section,
  StatusText,
  TextButton,
  useNavigation,
} from './parts';
import type { CheckView, ComparisonView, DetailView, FindingView, List, TaskView } from './types';

function ExampleTable({ comparison, full }: { comparison: ComparisonView; full: boolean }) {
  const rows = list(comparison.rows);
  const caption = say(
    `検証 ${comparison.check} の動作比較`,
    `Behavior comparison for check ${comparison.check}`,
  );
  if (!rows.length)
    return (
      <Callout tone="hold" title={say(`${caption}　比較できません`, `${caption}: could not compare`)}>
        <Prose>
          {say(
            '同じ入力と環境で比較できません。基準版と候補の検証ログを確認してください。',
            'A comparison with the same input and environment is not possible. Check the verification logs of the base version and the candidate.',
          )}
        </Prose>
      </Callout>
    );
  const changed = rows.filter((row) => row.before !== row.after);
  const unused = say('比較表は自動判定に使いません', 'This table is not used for automatic decisions');
  if (!full && !changed.length)
    return (
      <ProofRow name={say('動作比較', 'Behavior comparison')} tone="idle" label={say('変化なし', 'No change')}>
        {caption} · {say(`${rows.length} 例`, amount(rows.length, 'example'))} · {unused}
      </ProofRow>
    );
  const cell = 'border-t border-border px-2 py-1.5 text-left align-top [overflow-wrap:anywhere]';
  const value = (text: string) =>
    text === '' ? (
      <em className="text-muted-foreground">{say('空文字', 'Empty string')}</em>
    ) : (
      <Code>{text}</Code>
    );
  const columns = [
    ['input', say('入力', 'Input')],
    ['before', say('変更前', 'Before')],
    ['after', say('候補', 'Candidate')],
  ] as const;
  return (
    <Fold
      summary={
        <>
          {say(
            `${caption}　${rows.length} 例中 ${changed.length} 例に変化`,
            `${caption}: ${changed.length} of ${amount(rows.length, 'example')} changed`,
          )}
          <span className="block text-xs text-muted-foreground">{unused}</span>
        </>
      }
    >
      <table className="w-full table-fixed border-collapse text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            {columns.map(([id, name]) => (
              <th key={id} scope="col" className="px-2 py-1.5 text-left font-medium">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(full ? rows : changed).map((row, index) => (
            <tr key={`${index}:${row.input}`}>
              <th scope="row" className={`${cell} font-normal`}>
                {value(row.input)}
              </th>
              <td className={cell}>{value(row.before)}</td>
              <td className={cell}>
                {row.before === row.after ? (
                  <em className="text-muted-foreground">{say('同じ', 'Same')}</em>
                ) : (
                  value(row.after)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Fold>
  );
}

export function CheckLog({ check }: { check: CheckView }) {
  const command = list(check.command).join(' ');
  const files = testFiles(check);
  return (
    <Fold
      open={check.exit !== 0}
      summary={
        <span className="flex flex-wrap items-start gap-x-3 gap-y-0.5">
          <StatusText tone={check.exit === 0 ? 'good' : 'attention'}>
            {check.exit === 0 ? say('成功', 'Passed') : say('失敗', 'Failed')}
          </StatusText>
          <span className="min-w-0 flex-1 basis-48">
            <Code>{command}</Code>
          </span>
          <span className="text-xs text-muted-foreground">
            {say(`終了 ${check.exit}`, `Exit ${check.exit}`)} · {check.duration_ms.toLocaleString()} ms
          </span>
        </span>
      }
    >
      <Log label={say(`${command} の出力`, `Output of ${command}`)}>
        {check.output || say('（出力なし）', '(no output)')}
        {check.truncated && say('\n（出力の一部を省略しました）', '\n(part of the output was omitted)')}
      </Log>
      {files && <p className="text-sm whitespace-pre-wrap text-muted-foreground">{files}</p>}
    </Fold>
  );
}

export function Findings({ items }: { items: List<FindingView> }) {
  return list(items).map((finding, index) => (
    <div
      key={`${index}:${finding.file}:${finding.line}`}
      className="space-y-1.5 border-b border-border py-3 sm:pl-4"
    >
      <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
        <StatusText tone={finding.severity === 'must' ? 'attention' : 'idle'}>
          {finding.severity === 'must' ? say('要修正', 'Fix required') : say('助言', 'Advice')}
        </StatusText>
        <span>{say(`条件 ${finding.criterion}`, `Criterion ${finding.criterion}`)}</span>
        <Code>
          {finding.file}:{finding.line}
        </Code>
      </p>
      <Prose>{finding.detail}</Prose>
      <Facts rows={[[say('根拠', 'Evidence'), finding.evidence]]} />
    </div>
  ));
}

function Reviews({ task, full }: { task: TaskView; full: boolean }) {
  return list(task.input.lenses).map((lens) => {
    const opinion = task.reviews?.[lens]?.opinion;
    const verdict = opinion?.verdict ?? 'pending';
    return (
      <div key={lens}>
        <ProofRow
          name={nameOf(LENSES, lens, lens)}
          tone={lookup(VERDICT_TONES, verdict) ?? 'idle'}
          label={nameOf(VERDICTS, verdict, say('未判定', 'Not decided yet'))}
        >
          {opinion?.summary ?? say('判定を待っています', 'Waiting for the review result')}
        </ProofRow>
        {full && <Findings items={opinion?.findings} />}
      </div>
    );
  });
}

function reviewTitle(t: TaskView): string {
  if (managed(t))
    return t.demo
      ? say('デモの総合判断', 'Overall decision (demo)')
      : say('AI の総合判断', 'Overall AI decision');
  return t.demo ? say('デモのレビュー', 'Review (demo)') : say('AI レビュー', 'AI review');
}

function CheckNotes({ task }: { task: TaskView }) {
  return list(task.check_notes).map((note, index) => (
    <Callout key={`${index}:${note}`} tone="attention" title={say('検証時の注意', 'Verification note')}>
      <Prose>{note}</Prose>
    </Callout>
  ));
}

export function EvidenceSummary({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const { task: t } = view;
  const status = checkStatus(t);
  const review = reviewTitle(t);
  return (
    <Section
      title={say(`検証と${review}`, `Verification · ${review}`)}
      aside={<TextButton onClick={() => openTab('evidence')}>{say('詳細を見る', 'View details')}</TextButton>}
    >
      <CheckNotes task={t} />
      {list(view.comparisons).map((comparison) => (
        <ExampleTable key={comparison.check} comparison={comparison} full={false} />
      ))}
      <ProofRow name={say('検証', 'Verification')} tone={status.tone} label={status.label}>
        {status.text}
      </ProofRow>
      {managed(t) ? <JudgmentSummary view={view} /> : <Reviews task={t} full={false} />}
    </Section>
  );
}

function runFacts(view: DetailView): Fact[] {
  const { task: t } = view;
  const rows: Fact[] = [
    [say('基準コミット', 'Base commit'), short(t.base)],
    [say('差分の版', 'Diff version'), short(t.candidate?.digest) || say('未作成', 'Not created')],
    [say('実装担当', 'Implementing agent'), t.agent_names?.implement ?? ''],
  ];
  if (managed(t))
    rows.push(
      [say('観測担当', 'Observing agent'), t.agent_names?.observe ?? ''],
      [say('総合判断', 'Overall decision'), t.agent_names?.decide ?? ''],
    );
  else rows.push([say('レビュー担当', 'Reviewing agent'), t.agent_names?.review ?? '']);
  rows.push(
    [say('試行', 'Attempts'), say(`${t.runs} 回`, `${t.runs}`)],
    [
      say('自動修正', 'Automatic fixes'),
      say(`${t.reworks} / ${t.max_reworks} 回`, `${t.reworks} / ${t.max_reworks}`),
    ],
  );
  const traffic = t.traffic;
  if (traffic?.loads) {
    const files = traffic.files ?? 0;
    const route = t.remote_source
      ? say('GitHub から直接', 'Directly from GitHub')
      : say('統括から転送', 'Transferred from the control service');
    const bytes = `${(traffic.sent_bytes ?? 0).toLocaleString()} / ${(traffic.received_bytes ?? 0).toLocaleString()} B`;
    rows.push(
      [
        say('ソース取得', 'Source retrieval'),
        say(
          `${route} · ${files.toLocaleString()} ファイル · ${traffic.loads} 回`,
          `${route} · ${files.toLocaleString()} ${files === 1 ? 'file' : 'files'} · ${amount(traffic.loads, 'time')}`,
        ),
      ],
      [
        say('統括の送信 / 受信', 'Sent / received by the control service'),
        say(
          `${bytes}（認証を除く依頼・結果の JSON）`,
          `${bytes} (request and result JSON, excluding authentication)`,
        ),
      ],
    );
  }
  rows.push(
    [
      t.remote_source ? say('取得対象', 'Retrieved paths') : say('送信対象', 'Sent paths'),
      joined(list(t.source_paths)),
    ],
    [say('変更範囲', 'Scope of changes'), joined(list(t.input.allowed_paths))],
    [say('除外ファイル', 'Excluded files'), say(`${t.excluded} 件`, `${t.excluded}`)],
    [say('規約の版', 'Rules version'), short(t.context_digest)],
  );
  rows.push(...usageFacts(view));
  return rows.filter(([, value]) => value !== '');
}

export function EvidencePanel({ view }: { view: DetailView }) {
  const { task: t } = view;
  const checks = list(t.checks);
  const status = checkStatus(t);
  return (
    <>
      <Section
        title={say('検証コマンド', 'Verification commands')}
        aside={<StatusText tone={status.tone}>{status.label}</StatusText>}
      >
        <TestEdits view={view} />
        <CheckNotes task={t} />
        {list(view.comparisons).map((comparison) => (
          <ExampleTable key={comparison.check} comparison={comparison} full />
        ))}
        {/* 成功以外は、一覧の成否だけでは分からない理由を添える。 */}
        {(checks.length === 0 || status.tone === 'hold') && <Prose>{status.text}</Prose>}
        {checks.map((check, index) => (
          <CheckLog key={`${index}:${list(check.command).join(' ')}`} check={check} />
        ))}
      </Section>
      {managed(t) ? (
        <>
          <JudgmentPanel view={view} title={reviewTitle(t)} />
          <PastDecisions view={view} />
        </>
      ) : (
        <Section title={reviewTitle(t)}>
          <Reviews task={t} full />
        </Section>
      )}
      <Section title={say('実行情報', 'Run information')}>
        <Facts rows={runFacts(view)} />
      </Section>
    </>
  );
}
