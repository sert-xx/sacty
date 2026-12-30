'use client';

import { type RefObject, useEffect, useRef } from 'react';

/**
 * 送信中は入力欄とボタンを止めるため、ブラウザーがフォーカスを外す。終わったら、同じ段階なら
 * 操作していた位置へ、次の段階なら見出しへ移す。見出しから始めると、内容を先頭から確認でき、
 * Enter を続けて押しても次の段階の送信にならない。
 */
export function useFormFocus(busy: boolean, step: string): RefObject<HTMLDivElement | null> {
  const heading = useRef<HTMLDivElement>(null);
  const last = useRef<{ step: string; from: Element | null }>({ step, from: null });
  useEffect(() => {
    if (busy) {
      last.current.from ??= document.activeElement;
      return;
    }
    const { step: before, from } = last.current;
    last.current = { step, from: null };
    const lost = () => document.activeElement === document.body;
    if (before === step) {
      // 待つ間に利用者が移した位置は変えない。
      if (!from || !lost()) return;
      if (from instanceof HTMLElement) from.focus();
      if (!lost()) return;
    }
    heading.current?.focus();
  }, [busy, step]);
  return heading;
}
