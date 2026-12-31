import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

// 書き出す HTML は 1 つで、利用者の言語を選べない。題名は製品名だけにし、説明と案内は両方の言語で書く。
// 画面が動き始めたら、html の lang と題名を選んだ言語に合わせる。
export const metadata: Metadata = {
  title: 'Sacty',
  description:
    '開発の依頼から確認、判断までを一か所で進めるコンソール / A console for requesting, reviewing, and deciding on development work',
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
        <noscript>
          <p>画面を表示するには JavaScript を有効にしてください。</p>
          <p lang="en">Enable JavaScript to use this page.</p>
        </noscript>
      </body>
    </html>
  );
}
