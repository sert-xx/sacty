'use client';

import { useEffect, useReducer } from 'react';
import { fetchLogin, userChanged } from '@/lib/api';
import { LockedScreen } from './locked';
import { resetAddress } from './route';
import { clearToken, findAccess, keyFromHash, loadToken, nextSession, removeHash, saveToken } from './session';
import { TopBar } from './top-bar';
import { Workspace } from './workspace';

export function ConsoleShell() {
  const [session, dispatch] = useReducer(nextSession, { phase: 'starting', epoch: 0 });

  useEffect(() => {
    let request: AbortController | null = null;
    const start = async (token: string) => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const secure = window.location.protocol === 'https:';
      const event = await findAccess(token, secure, () => fetchLogin(controller.signal));
      if (controller.signal.aborted) return;
      // ログインした接続ではトークンを使わない。残しておかない。
      if (event.type === 'open' && event.access.kind === 'login') clearToken();
      dispatch(event);
    };
    // 起動時の URL を同じタブで開き直したときも、新しいトークンに切り替える。
    const adopt = () => {
      const { found, key } = keyFromHash(window.location.hash);
      if (found) removeHash();
      if (!key) return false;
      saveToken(key);
      void start(key);
      return true;
    };
    if (!adopt()) void start(loadToken());
    window.addEventListener('hashchange', adopt);
    return () => {
      request?.abort();
      window.removeEventListener('hashchange', adopt);
    };
  }, []);

  useEffect(() => {
    if (session.phase !== 'locked') return;
    clearToken();
    // 次にログインするのが同じ人とは限らないので、開いていた依頼を引き継がない。
    if (session.login) resetAddress();
  }, [session]);

  const connect = (token: string) => {
    saveToken(token);
    dispatch({ type: 'open', access: { kind: 'token', token } });
  };

  if (session.phase === 'open') {
    const { epoch, access } = session;
    const lock = (message: string) => dispatch({ type: 'lock', epoch, message });
    return (
      <Workspace
        key={epoch}
        access={access}
        onDenied={lock}
        onIdentityChange={() => {
          if (access.kind === 'login') {
            lock(userChanged);
            return;
          }
          resetAddress();
          dispatch({ type: 'renew', epoch });
        }}
        onSwitch={(next) => {
          if (access.kind !== 'token' || next !== access.token) resetAddress();
          connect(next);
        }}
        onLogout={() => {
          resetAddress();
          dispatch({ type: 'lock', epoch, message: 'ログアウトしました。' });
        }}
      />
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar connection={session.phase === 'locked' ? 'locked' : 'connecting'} />
      <main id="main" className="mx-auto w-full max-w-md px-4 py-12 sm:py-20">
        {session.phase === 'locked' ? (
          <LockedScreen login={session.login} message={session.message} onConnect={connect} />
        ) : (
          <p role="status" className="text-muted-foreground">
            接続を確認しています…
          </p>
        )}
      </main>
    </div>
  );
}
