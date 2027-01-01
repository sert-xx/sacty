import { useCallback, useEffect, useState } from 'react';
import { read, type Text } from '@/lib/locale';

/** 対訳で知らせた文は、表示中に言語を切り替えても今の言語になる。文字列はそのまま示す。 */
export function useToast(): { message: string; notify: (message: Text | string) => void } {
  const [toast, setToast] = useState<{ message: Text | string } | null>(null);
  // 同じ文が続いても表示時間を数え直せるように、毎回新しい値にする。
  const notify = useCallback((message: Text | string) => setToast(message ? { message } : null), []);

  // 時間は知らせたときに一度だけ決め、言語を切り替えても数え直さない。
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), readingTime(read(toast.message)));
    return () => window.clearTimeout(timer);
  }, [toast]);

  return { message: toast ? read(toast.message) : '', notify };
}

/** 読むのに十分な表示時間（ミリ秒）。 */
const readingTime = (message: string): number => Math.min(10_000, Math.max(4_000, message.length * 120));

// 下部の操作を隠さないよう、上のバーのすぐ下に出す。
export function Toast({ message }: { message: string }) {
  return (
    <div
      id="toast"
      role="status"
      className="pointer-events-none fixed inset-x-4 top-28 z-[60] md:top-17 flex justify-center"
    >
      {message && (
        <p className="max-w-lg rounded-lg bg-foreground px-4 py-2.5 text-sm text-background shadow-lg">
          {message}
        </p>
      )}
    </div>
  );
}
