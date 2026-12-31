'use client';

import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { amount } from '@/features/actions/labels';
import type { Api } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { InspectionItem } from '@/lib/types';
import { nameOf, type Tone, TRIALS } from './labels';
import { useLoad } from './load';
import { citedRef, editionOf, joined, list, refLabel, short } from './model';
import {
  ArtifactButton,
  Bullets,
  Code,
  Facts,
  Fold,
  Hint,
  LoadStatus,
  Prose,
  Section,
  StatusText,
  Subheading,
} from './parts';
import type { ArtifactView, BriefView, CitationView, List, PageView } from './types';

type CitationSource = Pick<ArtifactView, 'cited' | 'from'>;

export function Origins({ from }: { from: List<string> }) {
  const refs = list(from);
  if (!refs.length) return null;
  return (
    <div className="my-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
      <span className="text-muted-foreground">{say('参照元', 'Sources')}</span>
      {refs.map((ref, index) => (
        <ArtifactButton key={ref} target={ref} label={`@${index + 1}${say('　', ' · ')}${refLabel(ref)}`} />
      ))}
    </div>
  );
}

function Citation({
  source,
  citation,
  label,
}: {
  source: CitationSource;
  citation: CitationView;
  label?: string;
}) {
  const ref = citedRef(source, citation);
  const place = citation.source === '@request' ? say('依頼と補足', 'Request and added input') : citation.source;
  const line = citation.line ? say(`　${citation.line} 行目`, ` · line ${citation.line}`) : '';
  const heading =
    label ?? (citation.criterion ? say(`条件 ${citation.criterion}`, `Criterion ${citation.criterion}`) : '');
  return (
    <li className="border-b border-border py-3 last:border-b-0">
      {heading && <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{heading}</p>}
      <Prose>{citation.fact}</Prose>
      <Fold
        summary={
          <Code>
            {place}
            {line}
          </Code>
        }
      >
        {ref && <ArtifactButton target={ref} label={`${citation.source}${say('　', ' · ')}${refLabel(ref)}`} />}
        <blockquote className="border-l-2 border-border pl-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {citation.quote}
        </blockquote>
      </Fold>
    </li>
  );
}

export function Citations({
  source,
  items,
  labelOf,
}: {
  source: CitationSource;
  items: List<CitationView>;
  labelOf?: (citation: CitationView) => string;
}) {
  const rows = list(items).map((citation, index) => (
    <Citation
      key={`${index}:${citation.source}:${citation.line ?? 0}`}
      source={source}
      citation={citation}
      label={labelOf?.(citation)}
    />
  ));
  const rest = rows.length - 4;
  return (
    <>
      <ul>{rows.slice(0, 4)}</ul>
      {rest > 0 && (
        <Fold summary={say(`残りの根拠 ${rest} 件を表示`, `Show ${amount(rest, 'more item')} of evidence`)}>
          <ul>{rows.slice(4)}</ul>
        </Fold>
      )}
    </>
  );
}

export function BriefBody({ brief }: { brief: BriefView }) {
  return (
    <>
      <Prose>{brief.goal}</Prose>
      <Subheading>{say('受け入れ条件', 'Acceptance criteria')}</Subheading>
      <Bullets items={brief.criteria} ordered />
      <Subheading>
        {brief.parallel ? say('分担する作業', 'Work assignments') : say('方針', 'Approach')}
      </Subheading>
      <Bullets items={brief.approach} />
      {list(brief.excludes).length > 0 && (
        <>
          <Subheading>{say('対象外', 'Out of scope')}</Subheading>
          <Bullets items={brief.excludes} />
        </>
      )}
      {brief.question && (
        <>
          <Subheading>{say('確認事項', 'Question')}</Subheading>
          <Prose>{brief.question}</Prose>
        </>
      )}
    </>
  );
}

function PageDraft({ page }: { page: PageView }) {
  return (
    <article className="border-l-2 border-border pl-4">
      <h3 className="text-lg font-semibold text-foreground [overflow-wrap:anywhere]">{page.title}</h3>
      <Prose>{page.intro}</Prose>
      {list(page.sections).map((section, index) => (
        <section key={`${index}:${section.heading}`}>
          <h4 className="mt-4 mb-1 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
            {section.heading}
          </h4>
          {list(section.paragraphs).map((paragraph, position) => (
            <Prose key={`${position}:${paragraph}`}>{paragraph}</Prose>
          ))}
        </section>
      ))}
    </article>
  );
}

const INSPECTIONS: Readonly<Record<InspectionItem['status'], { label: Text; tone: Tone }>> = {
  pass: { label: text('適合', 'Pass'), tone: 'good' },
  difference: { label: text('違いあり', 'Difference found'), tone: 'attention' },
  unknown: { label: text('検査不能', 'Could not be inspected'), tone: 'hold' },
};
const UNJUDGED: { label: Text; tone: Tone } = { label: text('判定なし', 'No result'), tone: 'idle' };

function Inspection({ artifact }: { artifact: ArtifactView }) {
  const report = artifact.inspection;
  if (!report) return null;
  return (
    <Section title={say('点検結果', 'Inspection result')}>
      <Prose>{report.summary}</Prose>
      <ul className="mt-3">
        {list(report.items).map((item) => {
          const status = lookup(INSPECTIONS, item.status) ?? UNJUDGED;
          return (
            <li key={`${item.check}:${item.title}`} className="border-t border-border py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <StatusText tone={status.tone}>{read(status.label)}</StatusText>
                <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{item.title}</h3>
              </div>
              <Prose>{item.scope}</Prose>
              {item.status !== 'pass' && (
                <Prose>
                  {say('条件を外れた場合　', 'If the condition is not met: ')}
                  {item.impact}
                </Prose>
              )}
              <Hint>
                {say(`検証 ${item.check}`, `Check ${item.check}`)} ·{' '}
                {item.exit === undefined
                  ? say('未実施・判定なし', 'Not run, no result')
                  : say(`終了コード ${item.exit}`, `Exit code ${item.exit}`)}
              </Hint>
            </li>
          );
        })}
      </ul>
      <Hint>
        {say('対象版　', 'Inspected version ')}
        <Code>{artifact.base.slice(0, 12)}</Code>
        {say('　', ' · ')}
        {report.limit}
      </Hint>
    </Section>
  );
}

function Trial({ artifact }: { artifact: ArtifactView }) {
  const trial = artifact.trial;
  if (!trial) return null;
  const exits = list(trial.exits);
  const left = trial.required - exits.length;
  const status = nameOf(TRIALS, trial.status, say('状態を確認できません', 'Status could not be confirmed'));
  return (
    <>
      <Section title={`${say('試作結果', 'Prototype result')} · ${status}`}>
        <Prose>{artifact.title}</Prose>
        <Facts
          rows={[
            [say('実装担当の最終報告', 'Final report from the implementing agent'), trial.summary],
            [say('判断', 'Decision'), trial.decision],
            [
              say('必須検証', 'Required checks'),
              say(
                `${trial.required} 件中 ${exits.length} 件を実行`,
                `${exits.length} of ${trial.required} run`,
              ) + (left > 0 ? say(`、${left} 件は未実施`, `, ${left} not run`) : ''),
            ],
            [say('終了コード', 'Exit codes'), exits.length ? joined(exits.map(String)) : say('なし', 'None')],
            [say('差分', 'Diff'), trial.digest.slice(0, 12)],
          ]}
        />
        {list(trial.notes).length > 0 && (
          <>
            <Subheading>{say('検証時の注意', 'Verification notes')}</Subheading>
            <Bullets items={trial.notes} />
          </>
        )}
        <Hint>
          {say(
            '記録時点の候補です。マージや提供開始は未確認です。次の依頼にコードは適用しません。',
            'This is the candidate at the time of recording. Whether it was merged or released is not confirmed. Its code is not applied to the next task.',
          )}
        </Hint>
      </Section>
      <Section title={say('試作時の条件', 'Criteria for the prototype')}>
        <Bullets items={trial.criteria} ordered />
      </Section>
    </>
  );
}

export function ArtifactBody({ artifact }: { artifact: ArtifactView }) {
  const { content } = artifact;
  const { epic, proposal, page } = content;
  return (
    <div>
      <Trial artifact={artifact} />
      <Inspection artifact={artifact} />
      {proposal && (
        <Section title={say('提案時の原文', 'Original plan')}>
          <BriefBody brief={proposal} />
          <Hint>
            {say(
              '承認前の提案です。編集した条件や後の判断は含まれません。',
              'This is the plan before approval. Edited criteria and later decisions are not included.',
            )}
          </Hint>
        </Section>
      )}
      {page && (
        <Section title={say('利用者向けの下書き', 'User-facing draft')}>
          <PageDraft page={page} />
          <Hint>
            {say(
              'ここまでが案内の本文です。以下の根拠や補足は公開されません。',
              'The text for users ends here. The evidence and notes below are not published.',
            )}
          </Hint>
        </Section>
      )}
      {content.answer && (
        <Section title={say('調査結果', 'Research findings')}>
          <Prose>{content.answer}</Prose>
        </Section>
      )}
      {epic && (
        <>
          <Section title={say('エピック案', 'Epic draft')}>
            <h3 className="mb-3 text-base font-semibold [overflow-wrap:anywhere]">{epic.title}</h3>
            <Facts
              rows={[
                [say('対象者', 'Audience'), epic.audience],
                [say('課題', 'Problem'), epic.problem],
                [say('目指す変化', 'Desired outcome'), epic.outcome],
                [say('測り方', 'How to measure'), epic.measure],
              ]}
            />
          </Section>
          <Section title={say('受け入れ条件', 'Acceptance criteria')}>
            <Bullets items={epic.acceptance} ordered />
          </Section>
          {list(epic.excludes).length > 0 && (
            <Section title={say('対象外', 'Out of scope')}>
              <Bullets items={epic.excludes} />
            </Section>
          )}
        </>
      )}
      {list(content.unknowns).length > 0 && (
        <Section title={say('未確認・未決事項', 'Unverified or undecided')}>
          <Bullets items={content.unknowns} />
        </Section>
      )}
      {list(content.assumptions).length > 0 && (
        <Section title={say('仮説', 'Assumptions')}>
          <Bullets items={content.assumptions} />
        </Section>
      )}
      {list(content.evidence).length > 0 && (
        <Section title={say('根拠', 'Evidence')} count={list(content.evidence).length}>
          <Citations source={artifact} items={content.evidence} />
        </Section>
      )}
      <Fold
        summary={
          artifact.trial
            ? say('依頼原文と基準版', 'Original request and base version')
            : say('依頼原文と選択理由', 'Original request and reason for selection')
        }
      >
        <Subheading>{artifact.title}</Subheading>
        {artifact.request && <Prose>{artifact.request}</Prose>}
        {list(artifact.criteria).length > 0 && <Bullets items={artifact.criteria} ordered />}
        {list(artifact.corrections).map((correction, index) => (
          <div key={`${index}:${correction.revision ?? 0}`}>
            <Subheading>
              {say('人の補足', 'Input from a person')}
              {correction.revision ? ` · r${correction.revision}` : ''}
            </Subheading>
            {correction.question && <Hint>{correction.question}</Hint>}
            <Prose>{correction.answer}</Prose>
          </div>
        ))}
        {content.reason && (
          <>
            <Subheading>{say('選択理由', 'Reason for selection')}</Subheading>
            <Prose>{content.reason}</Prose>
          </>
        )}
        <Hint>
          {say('成果の版　', 'Result version ')}
          <Code>{artifact.ref}</Code>
          {say('　基準版　', ' · Base version ')}
          <Code>{artifact.base}</Code>
        </Hint>
      </Fold>
    </div>
  );
}

// 参照元をたどれるように、開いた順を trail に持つ。
export function ArtifactDialog({
  api,
  trail,
  onBack,
  onClose,
}: {
  api: Api;
  trail: readonly string[];
  onBack: () => void;
  onClose: () => void;
}) {
  const ref = trail.at(-1);
  const { data, error, loading, retry } = useLoad(ref ?? null, (signal) =>
    api.get<ArtifactView>(`/api/artifacts/${encodeURIComponent(ref ?? '')}`, { signal }),
  );
  return (
    <Dialog
      open={ref !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-6">
            {say('参照した成果', 'Referenced result')} · {short(ref)} · r{ref ? editionOf(ref) : ''}
          </DialogTitle>
          {trail.length > 1 && (
            <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
              <ArrowLeft aria-hidden="true" />
              {say('前の成果に戻る', 'Back to previous result')}
            </Button>
          )}
        </DialogHeader>
        <div key={ref} className="min-w-0 overflow-y-auto pr-1">
          <LoadStatus loading={loading} error={error} retry={retry} label={say('成果', 'result')} />
          {data && (
            <>
              <Origins from={data.from} />
              <ArtifactBody artifact={data} />
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
