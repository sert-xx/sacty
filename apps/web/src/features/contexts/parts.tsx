'use client';

import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { say } from '@/lib/locale';
import { diffLines } from './model';

export const selectClass =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-50';

export function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 content-start gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs leading-relaxed text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function ErrorText({ children }: { children: string }) {
  if (!children) return null;
  return (
    <p role="alert" className="text-sm leading-relaxed wrap-anywhere text-destructive">
      {children}
    </p>
  );
}

export function Prose({ children }: { children: string }) {
  return <pre className="font-sans text-sm leading-7 wrap-anywhere whitespace-pre-wrap">{children}</pre>;
}

const lineClass = {
  add: 'bg-success-subtle',
  remove: 'bg-destructive-subtle',
  hunk: 'text-muted-foreground',
  plain: '',
};

export function Diff({ children }: { children: string }) {
  let offset = 0;
  const lines = diffLines(children).map((line) => {
    const key = offset;
    offset += line.text.length + 1;
    return { ...line, key };
  });
  return (
    <section
      aria-label={say('変更の差分', 'Diff of the changes')}
      // 長い差分をキーボードでもスクロールできるようにする。
      tabIndex={0}
      className="max-h-[50dvh] overflow-auto rounded-lg border border-border py-2"
    >
      <pre className="font-mono text-xs leading-6 wrap-anywhere whitespace-pre-wrap">
        {lines.map((line) => (
          <span key={line.key} className={`block min-h-6 px-3 ${lineClass[line.kind]}`}>
            {line.text}
          </span>
        ))}
      </pre>
    </section>
  );
}
