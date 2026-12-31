import type { ReactNode } from 'react';
import { BrandMark } from '@/components/brand-mark';
import { LanguageSelect } from '@/components/language-select';
import { read, say, text, type Text } from '@/lib/locale';
import { classes } from './model';
import type { Connection } from './store';

const marks: Record<Connection | 'locked', { name: Text; dot: string }> = {
  connecting: { name: text('接続中', 'Connecting'), dot: 'bg-muted-foreground' },
  online: { name: text('接続済み', 'Connected'), dot: 'bg-success' },
  offline: { name: text('再接続中', 'Reconnecting'), dot: 'bg-warning' },
  locked: { name: text('接続が必要', 'Not connected'), dot: 'bg-warning' },
};

function Brand() {
  return (
    <>
      <BrandMark className="size-7 shrink-0" />
      <span className="text-base font-semibold whitespace-nowrap">Sacty</span>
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
  const { name, dot } = marks[connection];
  const label = read(name);
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-2 sm:px-6 md:flex-nowrap md:gap-x-5">
      {onHome ? (
        <button
          id="home"
          type="button"
          aria-label={say('Sacty 依頼の一覧へ', 'Sacty, go to tasks')}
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
        <LanguageSelect compact={Boolean(onHome)} />
        {children}
      </div>
    </header>
  );
}
