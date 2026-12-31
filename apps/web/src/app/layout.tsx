import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Sacty v2 · ソフトウェアファクトリー',
  description: '開発の依頼から確認、判断までを一か所で進めるコンソール',
  referrer: 'no-referrer',
  icons: { icon: { url: '/brand.svg', type: 'image/svg+xml' } },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        {children}
        <noscript>画面を表示するには JavaScript を有効にしてください。</noscript>
      </body>
    </html>
  );
}
