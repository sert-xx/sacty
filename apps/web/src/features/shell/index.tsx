'use client';

import { useEffect, useReducer, useSyncExternalStore } from 'react';
import { fetchLogin, userChangedText } from '@/lib/api';
import { language, read, say, startLanguage, subscribeLanguage, text, type Text } from '@/lib/locale';
import { LockedScreen } from './locked';
import { pageTitle } from './model';
import { resetAddress } from './route';
import {
  clearToken,
  findAccess,
  keyFromHash,
  loadToken,
  nextSession,
  removeHash,
  saveToken,
  type Session,
  type SessionEvent,
} from './session';
import { TopBar } from './top-bar';
import { Workspace } from './workspace';

const loggedOut = text('ログアウトしました。', 'You have signed out.');

/** reason は接続を終えた理由。閉じた後に言語を替えても読めるよう、対訳のまま持つ。 */
type Shown = { session: Session; reason: Text | string };
type ShownEvent = SessionEvent | { type: 'lock'; message: Text | string; epoch?: number };

export function nextShown(shown: Shown, event: ShownEvent): Shown {
  const session = nextSession(
    shown.session,
    event.type === 'lock' ? { ...event, message: read(event.message) } : event,
  );
  // 前の接続から遅れて届いた通知では、理由も変えない。
  if (session === shown.session) return shown;
  return { session, reason: event.type === 'lock' ? event.message : '' };
}

export function ConsoleShell() {
  // 言語の変更はここだけで受け取り、下の画面を作り直さずに描き直す。入力と接続はそのまま残る。
  const { locale } = useSyncExternalStore(subscribeLanguage, language, language);
  const [{ session, reason }, dispatch] = useReducer(nextShown, {
    session: { phase: 'starting', epoch: 0 },
    reason: '',
  });
  const open = session.phase === 'open';

  useEffect(() => startLanguage(), []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // 接続中の題名は、開いた依頼に合わせて Workspace が決める。
  useEffect(() => {
    if (!open) document.title = pageTitle();
  }, [open, locale]);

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
    const lock = (why: Text | string) => dispatch({ type: 'lock', epoch, message: why });
    return (
      <Workspace
        key={epoch}
        access={access}
        onDenied={lock}
        onIdentityChange={() => {
          if (access.kind === 'login') {
            lock(userChangedText);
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
          lock(loggedOut);
        }}
      />
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar connection={session.phase === 'locked' ? 'locked' : 'connecting'} />
      <main id="main" className="mx-auto w-full max-w-md px-4 py-12 sm:py-20">
        {session.phase === 'locked' ? (
          <LockedScreen login={session.login} message={reason} onConnect={connect} />
        ) : (
          <p role="status" className="text-muted-foreground">
            {say('接続を確認しています…', 'Checking the connection…')}
          </p>
        )}
      </main>
    </div>
  );
}
