import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createApi } from '@/lib/api';
import { read, say, text, type Text } from '@/lib/locale';
import type { Catalog } from '@/lib/types';
import { reasonOf } from './session';

type Props = { onConnect: (token: string) => void; autoFocus?: boolean };

// 使えると確認できたトークンだけを渡す。誤入力で今の接続を失わない。
export function ConnectForm({ onConnect, autoFocus = false }: Props) {
  const id = useId();
  const [token, setToken] = useState('');
  const [error, setError] = useState<Text | string>('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const value = token.trim();
    if (!value) {
      setError(text('接続トークンを入力してください。', 'Enter the connection token.'));
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await createApi(value).get<Catalog>('/api/catalog', { signal: controller.signal });
      if (!controller.signal.aborted) onConnect(value);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reasonOf(reason));
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return (
    <form id="connect" onSubmit={submit} className="grid gap-3">
      <Label htmlFor={`${id}-token`}>{say('接続トークン', 'Connection token')}</Label>
      <Input
        id={`${id}-token`}
        name="token"
        type="password"
        autoComplete="off"
        autoFocus={autoFocus}
        required
        value={token}
        onChange={(event) => setToken(event.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {read(error)}
        </p>
      )}
      <Button type="submit" size="lg" disabled={busy} className="justify-self-start">
        {busy ? say('確認しています…', 'Checking…') : say('接続する', 'Connect')}
      </Button>
    </form>
  );
}
