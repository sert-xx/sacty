'use client';

import { ExternalLink } from 'lucide-react';
import { providerName } from '@/lib/recipients';
import { agentNotice, type AttemptRow, type CostOverview, costOverview, sourceLink } from './cost';
import { Callout, Code, Facts, Fold, Hint, linkStyle, Prose, Section, StatusText, Subheading } from './parts';
import type { DetailView } from './types';

function Attempt({ row }: { row: AttemptRow }) {
  return (
    <Fold
      summary={
        <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <span className="min-w-0 font-medium">
            {row.number}. {row.work}
          </span>
          <StatusText tone={row.outcome.tone}>{row.outcome.label}</StatusText>
          <span className="flex min-w-0 basis-full flex-wrap justify-between gap-x-4 text-muted-foreground">
            <span className="min-w-0">{row.agent}</span>
            <span>{row.amount}</span>
          </span>
        </span>
      }
    >
      <Facts rows={row.facts} />
      {row.models.map((facts, index) => (
        <div key={index}>
          <Subheading>使用量の明細{row.models.length > 1 ? ` ${index + 1}` : ''}</Subheading>
          <Facts rows={facts} />
        </div>
      ))}
    </Fold>
  );
}

function PriceSources({ editions }: { editions: CostOverview['editions'] }) {
  if (!editions.length) return null;
  return (
    <Fold summary={`単価の出典 · 料金版 ${editions.map(({ name }) => name).join('、')}`}>
      {editions.map(({ name, sources }) => (
        <div key={name}>
          <Subheading>料金版 {name}</Subheading>
          {!sources?.length && <Hint>この版の出典を読み取れません。計算済みの金額は変わりません。</Hint>}
          <ul className="space-y-3">
            {sources?.map(({ confirmed, provider, terms, url }) => {
              const href = sourceLink(url);
              return (
                <li key={url} className="text-sm leading-6">
                  <p>
                    {providerName(provider)} · {confirmed} に確認
                  </p>
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer" className={linkStyle}>
                      {url}
                      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="sr-only">（新しいタブで開きます）</span>
                    </a>
                  ) : (
                    <Code>{url}</Code>
                  )}
                  <p className="text-muted-foreground">{terms}</p>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </Fold>
  );
}

/** 相談や準備だけの依頼にも出せるよう、どの依頼にもある履歴に置く。 */
export function Costs({ view }: { view: DetailView }) {
  const { facts, notes, rows, editions } = costOverview(view);
  const notice = agentNotice(view);
  return (
    <Section title="担当と費用">
      {notice && (
        <Callout tone="attention" title={notice.title}>
          <Prose>{notice.body}</Prose>
        </Callout>
      )}
      {facts.length > 0 && <Facts rows={facts} />}
      {notes.map((note) => (
        <Hint key={note}>{note}</Hint>
      ))}
      {rows.length > 0 && (
        <div className="mt-3 border-t border-border">
          <Fold summary={`試行ごとの明細 · ${rows.length} 件`}>
            <Hint>新しい順です。検証コマンドの実行は、AI を使わないため含みません。</Hint>
            {rows.map((row) => (
              <Attempt key={row.id} row={row} />
            ))}
          </Fold>
          <PriceSources editions={editions} />
        </div>
      )}
    </Section>
  );
}
