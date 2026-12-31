import { useCallback, useEffect, useState } from 'react';

export function useToast(): { message: string; notify: (message: string) => void } {
  const [toast, setToast] = useState<{ message: string } | null>(null);
  // 同じ文が続いても表示時間を数え直せるように、毎回新しい値にする。
  const notify = useCallback((message: string) => setToast(message ? { message } : null), []);

  useEffect(() => {
    if (!toast) return;
    const duration = Math.min(10_000, Math.max(4_000, toast.message.length * 120));
    const timer = window.setTimeout(() => setToast(null), duration);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return { message: toast?.message ?? '', notify };
}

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
