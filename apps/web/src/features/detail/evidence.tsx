'use client';

import { lookup } from '@/lib/lookup';
import { TestEdits } from './cautions';
import { JudgmentPanel, JudgmentSummary, PastDecisions } from './decision';
import { LENSES, nameOf, VERDICT_TONES, VERDICTS } from './labels';
import { checkStatus, type Fact, list, managed, short, testFiles } from './model';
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
import type { CheckView, ComparisonView, DetailView, TaskView } from './types';

function ExampleTable({ comparison, full }: { comparison: ComparisonView; full: boolean }) {
  const rows = list(comparison.rows);
  const caption = `検証 ${comparison.check} の動作比較`;
  if (!rows.length)
    return (
      <Callout tone="hold" title={`${caption}　比較できません`}>
        <Prose>同じ入力と環境で比較できません。基準版と候補の検証ログを確認してください。</Prose>
      </Callout>
    );
  const changed = rows.filter((row) => row.before !== row.after);
  if (!full && !changed.length)
    return (
      <ProofRow name="動作比較" tone="idle" label="変化なし">
        {caption} · {rows.length} 例 · 比較表は自動判定に使いません
      </ProofRow>
    );
  const cell = 'border-t border-border px-2 py-1.5 text-left align-top [overflow-wrap:anywhere]';
  const value = (text: string) =>
    text === '' ? <em className="text-muted-foreground">空文字</em> : <Code>{text}</Code>;
  return (
    <Fold
      summary={
        <>
          {caption}　{rows.length} 例中 {changed.length} 例に変化
          <span className="block text-xs text-muted-foreground">比較表は自動判定に使いません</span>
        </>
      }
    >
      <table className="w-full table-fixed border-collapse text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            {['入力', '変更前', '候補'].map((name) => (
              <th key={name} scope="col" className="px-2 py-1.5 text-left font-medium">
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
                {row.before === row.after ? <em className="text-muted-foreground">同じ</em> : value(row.after)}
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
            {check.exit === 0 ? '成功' : '失敗'}
          </StatusText>
          <span className="min-w-0 flex-1 basis-48">
            <Code>{command}</Code>
          </span>
          <span className="text-xs text-muted-foreground">
            終了 {check.exit} · {check.duration_ms.toLocaleString()} ms
          </span>
        </span>
      }
    >
      <Log label={`${command} の出力`}>
        {check.output || '（出力なし）'}
        {check.truncated && '\n（出力の一部を省略しました）'}
      </Log>
      {files && <p className="text-sm whitespace-pre-wrap text-muted-foreground">{files}</p>}
    </Fold>
  );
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
          label={nameOf(VERDICTS, verdict, '未判定')}
        >
          {opinion?.summary ?? '判定を待っています'}
        </ProofRow>
        {full &&
          list(opinion?.findings).map((finding, index) => (
            <div
              key={`${index}:${finding.file}:${finding.line}`}
              className="space-y-1.5 border-b border-border py-3 sm:pl-4"
            >
              <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
                <StatusText tone={finding.severity === 'must' ? 'attention' : 'idle'}>
                  {finding.severity === 'must' ? '要修正' : '助言'}
                </StatusText>
                <span>条件 {finding.criterion}</span>
                <Code>
                  {finding.file}:{finding.line}
                </Code>
              </p>
              <Prose>{finding.detail}</Prose>
              <Facts rows={[['根拠', finding.evidence]]} />
            </div>
          ))}
      </div>
    );
  });
}

function reviewTitle(t: TaskView): string {
  if (managed(t)) return t.demo ? 'デモの総合判断' : 'AI の総合判断';
  return t.demo ? 'デモのレビュー' : 'AI レビュー';
}

function CheckNotes({ task }: { task: TaskView }) {
  return list(task.check_notes).map((note, index) => (
    <Callout key={`${index}:${note}`} tone="attention" title="検証時の注意">
      <Prose>{note}</Prose>
    </Callout>
  ));
}

export function EvidenceSummary({ view }: { view: DetailView }) {
  const { openTab } = useNavigation();
  const { task: t } = view;
  const status = checkStatus(t);
  return (
    <Section
      title={`検証と${reviewTitle(t)}`}
      aside={<TextButton onClick={() => openTab('evidence')}>詳細を見る</TextButton>}
    >
      <CheckNotes task={t} />
      {list(view.comparisons).map((comparison) => (
        <ExampleTable key={comparison.check} comparison={comparison} full={false} />
      ))}
      <ProofRow name="検証" tone={status.tone} label={status.label}>
        {status.text}
      </ProofRow>
      {managed(t) ? <JudgmentSummary view={view} /> : <Reviews task={t} full={false} />}
    </Section>
  );
}

function runFacts(t: TaskView): Fact[] {
  const rows: Fact[] = [
    ['基準コミット', short(t.base)],
    ['差分の版', short(t.candidate?.digest) || '未作成'],
    ['実装担当', t.agent_names?.implement ?? ''],
  ];
  if (managed(t))
    rows.push(['観測担当', t.agent_names?.observe ?? ''], ['総合判断', t.agent_names?.decide ?? '']);
  else rows.push(['レビュー担当', t.agent_names?.review ?? '']);
  rows.push(['試行', `${t.runs} 回`], ['自動修正', `${t.reworks} / ${t.max_reworks} 回`]);
  const traffic = t.traffic;
  if (traffic?.loads)
    rows.push(
      [
        'ソース取得',
        `${t.remote_source ? 'GitHub から直接' : '統括から転送'} · ${(traffic.files ?? 0).toLocaleString()} ファイル · ${traffic.loads} 回`,
      ],
      [
        '統括の送信 / 受信',
        `${(traffic.sent_bytes ?? 0).toLocaleString()} / ${(traffic.received_bytes ?? 0).toLocaleString()} B（認証を除く依頼・結果の JSON）`,
      ],
    );
  rows.push(
    [t.remote_source ? '取得対象' : '送信対象', list(t.source_paths).join('、')],
    ['変更範囲', list(t.input.allowed_paths).join('、')],
    ['除外ファイル', `${t.excluded} 件`],
    ['規約の版', short(t.context_digest)],
  );
  const usage = t.usage;
  if (usage?.input_tokens || usage?.output_tokens)
    rows.push([
      '入出力トークン',
      `${usage.input_tokens.toLocaleString()} / ${usage.output_tokens.toLocaleString()}`,
    ]);
  if (usage?.reported_usd) rows.push(['CLI 報告額', `$${usage.reported_usd.toFixed(4)}`]);
  return rows.filter(([, value]) => value !== '');
}

export function EvidencePanel({ view }: { view: DetailView }) {
  const { task: t } = view;
  const checks = list(t.checks);
  const status = checkStatus(t);
  return (
    <>
      <Section title="検証コマンド" aside={<StatusText tone={status.tone}>{status.label}</StatusText>}>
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
      <Section title="実行情報">
        <Facts rows={runFacts(t)} />
      </Section>
    </>
  );
}
