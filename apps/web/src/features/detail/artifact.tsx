'use client';

import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Api } from '@/lib/api';
import { lookup } from '@/lib/lookup';
import type { InspectionItem } from '@/lib/types';
import { nameOf, type Tone, TRIALS } from './labels';
import { useLoad } from './load';
import { citedRef, editionOf, list, refLabel, short } from './model';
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
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
      <span className="text-muted-foreground">参照元</span>
      {refs.map((ref, index) => (
        <ArtifactButton key={ref} target={ref} label={`@${index + 1}　${refLabel(ref)}`} />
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
  const place = citation.source === '@request' ? '依頼と補足' : citation.source;
  const line = citation.line ? `　${citation.line} 行目` : '';
  const heading = label ?? (citation.criterion ? `条件 ${citation.criterion}` : '');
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
        {ref && <ArtifactButton target={ref} label={`${citation.source}　${refLabel(ref)}`} />}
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
  return (
    <>
      <ul>{rows.slice(0, 4)}</ul>
      {rows.length > 4 && (
        <Fold summary={`残りの根拠 ${rows.length - 4} 件を表示`}>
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
      <Subheading>受け入れ条件</Subheading>
      <Bullets items={brief.criteria} ordered />
      <Subheading>{brief.parallel ? '分担する作業' : '方針'}</Subheading>
      <Bullets items={brief.approach} />
      {list(brief.excludes).length > 0 && (
        <>
          <Subheading>対象外</Subheading>
          <Bullets items={brief.excludes} />
        </>
      )}
      {brief.question && (
        <>
          <Subheading>確認事項</Subheading>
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

const INSPECTIONS: Readonly<Record<InspectionItem['status'], { label: string; tone: Tone }>> = {
  pass: { label: '適合', tone: 'good' },
  difference: { label: '違いあり', tone: 'attention' },
  unknown: { label: '検査不能', tone: 'hold' },
};

function Inspection({ artifact }: { artifact: ArtifactView }) {
  const report = artifact.inspection;
  if (!report) return null;
  return (
    <Section title="点検結果">
      <Prose>{report.summary}</Prose>
      <ul className="mt-3">
        {list(report.items).map((item) => {
          const status = lookup(INSPECTIONS, item.status) ?? { label: '判定なし', tone: 'idle' as const };
          return (
            <li key={`${item.check}:${item.title}`} className="border-t border-border py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <StatusText tone={status.tone}>{status.label}</StatusText>
                <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{item.title}</h3>
              </div>
              <Prose>{item.scope}</Prose>
              {item.status !== 'pass' && <Prose>条件を外れた場合　{item.impact}</Prose>}
              <Hint>
                検証 {item.check} · {item.exit === undefined ? '未実施・判定なし' : `終了コード ${item.exit}`}
              </Hint>
            </li>
          );
        })}
      </ul>
      <Hint>
        対象版　<Code>{artifact.base.slice(0, 12)}</Code>　{report.limit}
      </Hint>
    </Section>
  );
}

function Trial({ artifact }: { artifact: ArtifactView }) {
  const trial = artifact.trial;
  if (!trial) return null;
  const exits = list(trial.exits);
  return (
    <>
      <Section title={`試作結果 · ${nameOf(TRIALS, trial.status, '状態を確認できません')}`}>
        <Prose>{artifact.title}</Prose>
        <Facts
          rows={[
            ['実装担当の最終報告', trial.summary],
            ['判断', trial.decision],
            [
              '必須検証',
              `${trial.required} 件中 ${exits.length} 件を実行` +
                (exits.length < trial.required ? `、${trial.required - exits.length} 件は未実施` : ''),
            ],
            ['終了コード', exits.length ? exits.join('、') : 'なし'],
            ['差分', trial.digest.slice(0, 12)],
          ]}
        />
        {list(trial.notes).length > 0 && (
          <>
            <Subheading>検証時の注意</Subheading>
            <Bullets items={trial.notes} />
          </>
        )}
        <Hint>記録時点の候補です。マージや提供開始は未確認です。次の依頼にコードは適用しません。</Hint>
      </Section>
      <Section title="試作時の条件">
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
        <Section title="提案時の原文">
          <BriefBody brief={proposal} />
          <Hint>承認前の提案です。編集した条件や後の判断は含まれません。</Hint>
        </Section>
      )}
      {page && (
        <Section title="利用者向けの下書き">
          <PageDraft page={page} />
          <Hint>ここまでが案内の本文です。以下の根拠や補足は公開されません。</Hint>
        </Section>
      )}
      {content.answer && (
        <Section title="調査結果">
          <Prose>{content.answer}</Prose>
        </Section>
      )}
      {epic && (
        <>
          <Section title="エピック案">
            <h3 className="mb-3 text-base font-semibold [overflow-wrap:anywhere]">{epic.title}</h3>
            <Facts
              rows={[
                ['対象者', epic.audience],
                ['課題', epic.problem],
                ['目指す変化', epic.outcome],
                ['測り方', epic.measure],
              ]}
            />
          </Section>
          <Section title="受け入れ条件">
            <Bullets items={epic.acceptance} ordered />
          </Section>
          {list(epic.excludes).length > 0 && (
            <Section title="対象外">
              <Bullets items={epic.excludes} />
            </Section>
          )}
        </>
      )}
      {list(content.assumptions).length > 0 && (
        <Section title="仮説">
          <Bullets items={content.assumptions} />
        </Section>
      )}
      {list(content.unknowns).length > 0 && (
        <Section title="未確認・未決事項">
          <Bullets items={content.unknowns} />
        </Section>
      )}
      {list(content.evidence).length > 0 && (
        <Section title="根拠" count={list(content.evidence).length}>
          <Citations source={artifact} items={content.evidence} />
        </Section>
      )}
      <Fold summary={artifact.trial ? '依頼原文と基準版' : '依頼原文と選択理由'}>
        <Subheading>{artifact.title}</Subheading>
        {artifact.request && <Prose>{artifact.request}</Prose>}
        {list(artifact.criteria).length > 0 && <Bullets items={artifact.criteria} ordered />}
        {list(artifact.corrections).map((correction, index) => (
          <div key={`${index}:${correction.revision ?? 0}`}>
            <Subheading>人の補足{correction.revision ? ` · r${correction.revision}` : ''}</Subheading>
            {correction.question && <Hint>{correction.question}</Hint>}
            <Prose>{correction.answer}</Prose>
          </div>
        ))}
        {content.reason && (
          <>
            <Subheading>選択理由</Subheading>
            <Prose>{content.reason}</Prose>
          </>
        )}
        <Hint>
          成果の版　<Code>{artifact.ref}</Code>　基準版　<Code>{artifact.base}</Code>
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
            参照した成果 · {short(ref)} · r{ref ? editionOf(ref) : ''}
          </DialogTitle>
          {trail.length > 1 && (
            <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
              <ArrowLeft aria-hidden="true" />
              前の成果に戻る
            </Button>
          )}
        </DialogHeader>
        <div key={ref} className="min-w-0 overflow-y-auto pr-1">
          <LoadStatus loading={loading} error={error} retry={retry} label="成果" />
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
