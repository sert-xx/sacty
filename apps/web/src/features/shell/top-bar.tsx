import type { ReactNode } from 'react';
import { classes } from './model';
import type { Connection } from './store';

const marks: Record<Connection | 'locked', { label: string; dot: string }> = {
  connecting: { label: '接続中', dot: 'bg-muted-foreground' },
  online: { label: '接続済み', dot: 'bg-success' },
  offline: { label: '再接続中', dot: 'bg-warning' },
  locked: { label: '接続が必要', dot: 'bg-warning' },
};

function Brand() {
  return (
    <>
      <svg aria-hidden="true" viewBox="0 0 40 40" fill="none" className="size-7 shrink-0 text-primary">
        <rect x="1" y="1" width="38" height="38" rx="11" fill="currentColor" />
        <path
          d="M27.5 13.5C26 10.8 23.4 9.5 20 9.5c-4.2 0-7.2 2-7.2 5.2 0 7.2 14.6 3.4 14.6 10.8 0 3.2-3.1 5-7.4 5-3.5 0-6.2-1.4-7.7-4.2"
          className="stroke-primary-foreground"
          strokeWidth="4.5"
          strokeLinecap="round"
        />
      </svg>
      <span className="text-base font-semibold whitespace-nowrap">Sacty v2</span>
    </>
  );
}

type Props = {
  connection: Connection | 'locked';
  onHome?: () => void;
  /** 一覧の絞り込みと依頼の作成。狭い画面では 2 段目に置き、名前を省かない。依頼を書いている間は渡さない。 */
  work?: ReactNode;
  children?: ReactNode;
};

export function TopBar({ connection, onHome, work, children }: Props) {
  const { label, dot } = marks[connection];
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-2 sm:px-6 md:flex-nowrap md:gap-x-5">
      {onHome ? (
        <button
          id="home"
          type="button"
          aria-label="Sacty v2 依頼の一覧へ"
          onClick={onHome}
          className="flex min-h-9 items-center gap-2 rounded-md"
        >
          <Brand />
        </button>
      ) : (
        <span className="flex min-h-9 items-center gap-2">
          <Brand />
        </span>
      )}
      {work && (
        <div className="order-last flex min-w-0 basis-full items-center gap-2 md:order-none md:basis-auto">
          {work}
        </div>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
        <div
          id="connection"
          role="status"
          title={label}
          className="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground"
        >
          <span aria-hidden="true" className={classes('size-2 rounded-full', dot)} />
          <span className="max-sm:sr-only">{label}</span>
        </div>
        {children}
      </div>
    </header>
  );
}
