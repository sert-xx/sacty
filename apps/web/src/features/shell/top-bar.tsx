import type { ReactNode } from 'react';
import { classes } from './model';
import type { Connection } from './store';

const marks: Record<Connection | 'locked', { label: string; dot: string }> = {
  connecting: { label: '接続中', dot: 'bg-muted-foreground/50' },
  online: { label: '接続済み', dot: 'bg-emerald-600' },
  offline: { label: '再接続中', dot: 'bg-amber-500' },
  locked: { label: '接続が必要', dot: 'bg-amber-500' },
};

export function BrandSymbol() {
  return (
    <svg aria-hidden="true" viewBox="0 0 40 40" fill="none" className="size-7 shrink-0 text-primary">
      <rect x="1" y="1" width="38" height="38" rx="11" fill="currentColor" />
      <path
        d="M27.5 13.5C26 10.8 23.4 9.5 20 9.5c-4.2 0-7.2 2-7.2 5.2 0 7.2 14.6 3.4 14.6 10.8 0 3.2-3.1 5-7.4 5-3.5 0-6.2-1.4-7.7-4.2"
        stroke="white"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function TopBar({ connection, children }: { connection: Connection | 'locked'; children?: ReactNode }) {
  const { label, dot } = marks[connection];
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 sm:gap-3 sm:px-5">
      <BrandSymbol />
      <span className="text-base font-semibold whitespace-nowrap">Sacty v2</span>
      <div
        id="connection"
        role="status"
        title={label}
        className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground sm:ml-1"
      >
        <span aria-hidden="true" className={classes('size-2 rounded-full', dot)} />
        <span className="max-sm:sr-only">{label}</span>
      </div>
      <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">{children}</div>
    </header>
  );
}
