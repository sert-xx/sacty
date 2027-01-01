'use client';

import {
  ArrowRight,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePause,
  Clock,
  ExternalLink,
  FileText,
  type LucideIcon,
  Undo2,
} from 'lucide-react';
import { createContext, type ReactNode, useContext } from 'react';
import { say } from '@/lib/locale';
import type { Tone } from './labels';
import { type Fact, githubLink, list, refLabel, type TabId } from './model';
import type { List } from './types';

export interface Navigation {
  openTab: (tab: TabId) => void;
  openArtifact: (ref: string) => void;
  openRecord: (ref: string) => void;
}

const NavigationContext = createContext<Navigation | null>(null);
export const NavigationProvider = NavigationContext.Provider;

export function useNavigation(): Navigation {
  const value = useContext(NavigationContext);
  if (!value) throw new Error('詳細表示の外では使えません');
  return value;
}

// 同じ色を使う状態があるので、色だけに頼らず、形の違うアイコンと文字を必ず添える。
const TONES: Readonly<Record<Tone, { icon: LucideIcon; text: string; box: string }>> = {
  good: { icon: CircleCheck, text: 'text-success', box: 'border-success' },
  active: { icon: Clock, text: 'text-info', box: 'border-info' },
  attention: { icon: CircleAlert, text: 'text-warning', box: 'border-warning' },
  hold: { icon: CirclePause, text: 'text-warning', box: 'border-warning' },
  withdrawn: { icon: Undo2, text: 'text-warning', box: 'border-warning' },
  idle: { icon: CircleDashed, text: 'text-muted-foreground', box: 'border-border' },
};

export function StatusText({ tone, children }: { tone: Tone; children: ReactNode }) {
  const { icon: Icon, text } = TONES[tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-medium ${text}`}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </span>
  );
}

export function Section({
  title,
  count,
  aside,
  children,
}: {
  title: string;
  count?: number;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-border py-6 first:border-t-0 first:pt-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-foreground">
          {title}
          {count !== undefined && (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {say(`${count} 件`, String(count))}
            </span>
          )}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Subheading({ children }: { children: ReactNode }) {
  return <h3 className="mt-4 mb-1.5 text-sm font-semibold text-foreground">{children}</h3>;
}

export function Prose({ children }: { children: ReactNode }) {
  return (
    <p className="text-sm leading-7 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{children}</p>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">{children}</p>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-xs [overflow-wrap:anywhere]">{children}</code>;
}

export function Log({ label, children }: { label: string; children: ReactNode }) {
  return (
    <pre
      // キーボードだけでも領域内をスクロールできるようにする。
      tabIndex={0}
      aria-label={label}
      className="max-h-96 overflow-auto rounded-md border border-border bg-muted/50 p-3 font-mono text-xs leading-5 whitespace-pre-wrap outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </pre>
  );
}

export function Bullets({ items, ordered }: { items: List<string>; ordered?: boolean }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag
      className={`space-y-1.5 pl-5 text-sm leading-6 marker:text-muted-foreground ${ordered ? 'list-decimal' : 'list-disc'}`}
    >
      {list(items).map((item, index) => (
        <li key={`${index}:${item}`} className="pl-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {item}
        </li>
      ))}
    </Tag>
  );
}

export function Facts({ rows }: { rows: readonly Fact[] }) {
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm leading-6 sm:grid-cols-[9rem_minmax(0,1fr)]">
      {/* 名前は言語で変わるので、行の識別に使わない。 */}
      {rows.map(([name, value], index) => (
        <div key={index} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="mb-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] sm:mb-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Fold({ summary, open, children }: { summary: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="border-b border-border last:border-b-0">
      <summary className="flex cursor-pointer list-none items-start gap-2 rounded-sm py-2.5 text-sm leading-6 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform [details[open]>summary>&]:rotate-90"
        />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{summary}</span>
      </summary>
      <div className="space-y-2 pt-1 pb-4 pl-6">{children}</div>
    </details>
  );
}

export function Callout({ tone, title, children }: { tone: Tone; title: string; children?: ReactNode }) {
  const { icon: Icon, text, box } = TONES[tone];
  return (
    <div className={`my-4 flex gap-3 border-l-2 bg-muted/40 py-3 pr-4 pl-3 ${box}`}>
      <Icon aria-hidden="true" className={`mt-1 size-4 shrink-0 ${text}`} />
      <div className="min-w-0 flex-1 space-y-2 text-sm leading-6">
        <p className="font-semibold text-foreground [overflow-wrap:anywhere]">{title}</p>
        {children}
      </div>
    </div>
  );
}

export function ProofRow({
  name,
  tone,
  label,
  children,
}: {
  name: string;
  tone: Tone;
  label: string;
  children?: ReactNode;
}) {
  return (
    <div className="grid gap-x-4 gap-y-1 border-b border-border py-2.5 text-sm leading-6 last:border-b-0 @2xl:grid-cols-[9rem_11rem_minmax(0,1fr)]">
      <span className="font-medium text-foreground">{name}</span>
      <StatusText tone={tone}>{label}</StatusText>
      <span className="min-w-0 text-foreground [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}

export const linkStyle =
  'inline-flex items-center gap-1 rounded-sm text-left text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]';

export function TextButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={linkStyle}>
      {children}
      <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
    </button>
  );
}

export function ArtifactButton({ target, label }: { target: string; label?: string }) {
  const { openArtifact } = useNavigation();
  return (
    <button type="button" onClick={() => openArtifact(target)} className={linkStyle}>
      <FileText aria-hidden="true" className="size-3.5 shrink-0" />
      {label ?? refLabel(target)}
    </button>
  );
}

// 許可した形でない URL は、開けないことが分かる文字のまま残す。
export function GitHubLink({ url, label }: { url: string | undefined; label: string }) {
  const href = githubLink(url);
  if (!href)
    return (
      <span className="text-sm text-muted-foreground">
        {label}
        {url ? say('（リンク先を確認できません）', ' (the link could not be verified)') : ''}
      </span>
    );
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkStyle}>
      {label}
      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="sr-only">{say('（新しいタブで開きます）', ' (opens in a new tab)')}</span>
    </a>
  );
}

/** label は読み込むものの名前。英語では文の途中に入るので、小文字で始める。 */
export function LoadStatus({
  loading,
  error,
  retry,
  label,
}: {
  loading: boolean;
  error?: string;
  retry: () => void;
  label: string;
}) {
  if (loading)
    return (
      <p role="status" className="py-6 text-sm text-muted-foreground">
        {say(`${label}を読み込んでいます…`, `Loading ${label}…`)}
      </p>
    );
  if (!error) return null;
  return (
    <div role="alert" className="space-y-2 py-4 text-sm">
      <p className="text-destructive [overflow-wrap:anywhere]">{error}</p>
      <TextButton onClick={retry}>{say('もう一度読み込む', 'Load again')}</TextButton>
    </div>
  );
}
